import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import QRCode from "qrcode";
import { ACCEPT, api, ApiError, checkFile, download, upload, uploadResumable, view } from "../api";
import { useApp } from "../ctx";
import { cachedGet, submitOrQueue } from "../offline";
import WarrantySpares from "./WarrantySpares";
import ComplianceExtras from "./ComplianceExtras";
import Modal from "../components/Modal";
import { Badge, Card, Empty, Expiry, Field, Stale, fmtDate, fmtMoney, label, localISO } from "../ui";

const LIC_TABS: Record<string, string> = { overview: "Overview", custody: "Holder and responsibility", compliance: "Conditions and evidence", activity: "Renewals", status: "Status" };
type Tab = "overview" | "custody" | "compliance" | "activity" | "status";

export default function AssetDetail() {
  const { id } = useParams(); const { me, can, toast, online } = useApp();
  const [a, setA] = useState<any>(null); const [stale, setStale] = useState<string>(); const [tab, setTab] = useState<Tab>("overview"); const [err, setErr] = useState("");
  const load = useCallback(() => cachedGet<any>(`/assets/${id}`, me!.id).then((r) => { setA(r.data); setStale(r.stale); }).catch((e) => setErr(e.message)), [id, me]);
  useEffect(() => { void load(); }, [load]);
  if (err) return <div className="banner bad">{err} <Link to="/assets">Back to assets</Link></div>; if (!a) return <p>Loading…</p>;

  const act = async (action: string, ask?: string) => {
    let reason: string | undefined; if (ask) { reason = prompt(ask) ?? undefined; if (!reason) return; }
    try { await api(`/assets/${id}/transition`, { method: "POST", body: { action, reason } }); toast("Done."); await load(); } catch (e: any) { toast(e.message, "err"); }
  };
  const closed = ["retired", "archived"].includes(a.lifecycle); const isLic = ["licence", "rent", "drivers_licence"].includes(a.category);
  const L = a.lifecycle;
  return (
    <>
      <div className="head"><div>{["licence", "rent", "drivers_licence"].includes(a.category) ? <Link to="/licences" className="back">← Licences</Link> : <Link to="/assets" className="back">← Assets</Link>}<h2>{a.name}</h2><div className="row"><code>{a.assetNo}</code><Badge v={a.lifecycle} /><Badge v={a.compliance} /><Badge v={a.risk} /></div></div>
        <div className="row wrap">
          {can("asset.edit") && !closed && <Link className="btn" to={`/assets/${id}/edit`}>Edit</Link>}
          {L === "draft" && can("asset.submit") && <button className="btn primary" onClick={() => act("submit")}>Submit for review</button>}
          {L === "pending_review" && can("asset.approve") && a.submittedBy !== me!.id && <><button className="btn primary" onClick={() => act("approve")}>Approve</button><button className="btn" onClick={() => act("reject", "Reason for rejection?")}>Reject</button></>}
          {L === "pending_review" && a.submittedBy === me!.id && <span className="muted">Awaiting a different approver</span>}
          {L === "approved" && can("asset.transition") && <button className="btn primary" onClick={() => act("activate")}>Activate</button>}
          {L === "active" && can("asset.transition") && <button className="btn" onClick={() => act("suspend", "Reason for suspension?")}>Suspend</button>}
          {L === "suspended" && can("asset.transition") && <button className="btn" onClick={() => act("reinstate")}>Reinstate</button>}
          {["active", "suspended"].includes(L) && can("asset.transition") && <button className="btn danger" onClick={async () => { const r = prompt("Reason for retirement? A second person must approve."); if (!r) return; try { await api(`/assets/${id}/retire`, { method: "POST", body: { reason: r } }); toast("Retirement request sent for approval."); } catch (e: any) { toast(e.message, "err"); } }}>Request retirement</button>}
          {L === "retired" && can("config.manage") && <button className="btn" onClick={() => act("archive")}>Archive</button>}
        </div></div>
      <Stale at={stale} />
      {a.compliance === "non_compliant" && <div className="banner bad">This asset is non-compliant. Check the Compliance tab for missing or expired evidence.</div>}
      <div className="tabs" role="tablist">{(["overview", "custody", "compliance", "activity", "status"] as Tab[]).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{isLic ? LIC_TABS[t] : label(t)}</button>)}</div>
      {tab === "overview" && <><Overview a={a} /><WarrantySpares a={a} reload={load} /></>}
      {tab === "custody" && <>{isLic && <Holder a={a} />}<Custody a={a} reload={load} /></>}
      {tab === "compliance" && <Compliance a={a} reload={load} />}
      {tab === "activity" && (isLic ? <Renewals a={a} /> : <Activity a={a} reload={load} />)}
      {tab === "status" && <StatusTab a={a} />}
      {!online && <p className="muted">Offline: some tabs need a connection and will show saved data only.</p>}
    </>
  );
}

function Overview({ a }: { a: any }) {
  const [qr, setQr] = useState("");
  useEffect(() => { QRCode.toDataURL(`${location.origin}/assets/${a.id}`, { width: 220, margin: 1 }).then(setQr); }, [a.id]);
  const row = (k: string, v: any) => <tr key={k}><th>{k}</th><td>{v ?? "—"}</td></tr>;
  return (
    <div className="detailgrid">
      <div className="leftcol" style={{ display: "grid", gap: 16, minWidth: 0 }}><Readings id={a.id} />
      <Card title="Details"><table className="kv"><tbody>
        {row("Category", label(a.category))}{row("Organisational unit", a.orgUnitName)}{row("Owner", a.ownerName)}{row("Custodian", a.custodianName ?? <span className="txt-warn">Unassigned</span>)}
        {row("Location", a.location)}{row("Condition", <Badge v={a.condition} />)}{row("Expiry", <Expiry d={a.expiryDate} />)}{row("Evidence", <Badge v={a.evidenceState} />)}
        {Object.entries(a.attrs ?? {}).filter(([k]) => k !== "riskRationale").map(([k, v]) => row(label(k.replace(/([A-Z])/g, " $1").toLowerCase()), label(String(v))))}
        {a.attrs?.riskRationale && row("Risk rationale", a.attrs.riskRationale)}{row("Last updated", fmtDate(a.updatedAt))}</tbody></table></Card></div>
      <div className="rightcol">
        <Card title="QR label" actions={<><button className="btn" onClick={() => download(`/assets/${a.id}/label.png`).catch(() => {})}>QR image (PNG)</button><button className="btn" onClick={() => window.print()}>Print label</button></>}>
          <div className="qr"><img src={qr} alt={`QR code for ${a.assetNo}`} width={180} height={180} /><div><b>{a.name}</b><br /><code>{a.assetNo}</code><br /><small>{a.orgUnitName}</small></div></div>
          <p className="muted">Scanning opens this record. The code carries only a link, never asset data, and access still depends on your role and unit.</p></Card>
        <Finance a={a} />
        <FilesCard a={a} />
      </div>
    </div>
  );
}

function FilesCard({ a }: { a: any }) {
  const { me, can, toast } = useApp(); const [files, setFiles] = useState<any[]>([]); const [pct, setPct] = useState<number | null>(null); const input = useState<HTMLInputElement | null>(null)[0]; void input;
  const load = useCallback(() => cachedGet<any[]>(`/assets/${a.id}/files`, me!.id).then((r) => setFiles(r.data)).catch(() => {}), [a.id, me]);
  useEffect(() => { void load(); }, [load]);
  const pick = async (file?: File) => { if (!file) return; const e = checkFile(file); if (e) return toast(e, "err");
    try { if (me?.flags?.chunked_uploads !== false && file.size > 1048576) { setPct(0); await uploadResumable(a.id, file, "asset", setPct); } else await upload(`/assets/${a.id}/upload?purpose=asset`, file); setPct(null); toast("File uploaded."); await load(); } catch (x: any) { setPct(null); toast(x.message, "err"); } };
  return <Card title="Photos and documents">
    {can("asset.edit") && !["retired", "archived"].includes(a.lifecycle) && <label className="btn" style={{ cursor: "pointer" }}>Upload file<input type="file" hidden accept={ACCEPT} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} /></label>}
    {pct !== null && <div className="meter" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${pct}%` }} /></div>}
    {pct !== null && <small>{pct}% uploaded. If the connection drops, choose the same file again to resume.</small>}
    {files.length === 0 ? <Empty>No files attached.</Empty> : <table><tbody>{files.map((f) => <tr key={f.id}><td><button className="link" title="Open the file" onClick={() => view(`/files/${f.id}`).catch((e) => toast(e.message, "err"))}>{f.name}</button><small>{f.purpose === "evidence" ? "Evidence · " : ""}{(f.size / 1024).toFixed(0)} KB · {f.by}</small></td><td><button className="link" onClick={() => view(`/files/${f.id}`).catch((e) => toast(e.message, "err"))}>View</button> <button className="link" onClick={() => download(`/files/${f.id}`).catch((e) => toast(e.message, "err"))}>Download</button></td></tr>)}</tbody></table>}
    <p className="muted">PDF, PNG, JPG, GIF, WEBP, XLSX or CSV, up to 10 MB.</p></Card>;
}

function Custody({ a, reload }: { a: any; reload: () => void }) {
  const { me, can, toast } = useApp(); const [hist, setHist] = useState<any[]>([]); const [tr, setTr] = useState<any[]>([]); const [org, setOrg] = useState<any[]>([]);
  const [form, setForm] = useState({ toUnitId: "", toLocation: "", reason: "" }); const [open, setOpen] = useState(false);
  const load = useCallback(async () => { try { setHist((await cachedGet<any[]>(`/assets/${a.id}/custody`, me!.id)).data); setTr((await cachedGet<any[]>(`/transfers?assetId=${a.id}`, me!.id)).data); } catch { /* offline */ } }, [a.id, me]);
  useEffect(() => { void load(); cachedGet<any[]>("/org", me!.id).then((r) => setOrg(r.data)).catch(() => {}); }, [load, me]);
  const step = async (t: any, path: string, body?: any, ask?: string) => {
    if (ask) { const c = prompt(ask); if (!c) return; body = { ...body, comment: c }; }
    try { await api(`/transfers/${t.id}/${path}`, { method: "POST", body: body ?? {} }); toast("Transfer updated."); await load(); reload(); } catch (e: any) { toast(e.message, "err"); }
  };
  return (
    <>
      <Card title="Transfers" actions={a.lifecycle === "active" && can("transfer.initiate") && <button className="btn" onClick={() => setOpen(!open)}>Request transfer</button>}>
        {open && <form className="form inline" onSubmit={async (e) => { e.preventDefault(); try { await api(`/assets/${a.id}/transfers`, { method: "POST", body: { toUnitId: form.toUnitId, toLocation: form.toLocation || null, reason: form.reason } }); toast("Transfer requested."); setOpen(false); await load(); } catch (x: any) { toast(x.message, "err"); } }}>
          <Field label="Destination unit *"><select required value={form.toUnitId} onChange={(e) => setForm({ ...form, toUnitId: e.target.value })}><option value="">Select…</option>{org.filter((u) => u.id !== a.orgUnitId && ["department", "unit", "facility", "site", "business_unit"].includes(u.type)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
          <Field label="New location"><input value={form.toLocation} onChange={(e) => setForm({ ...form, toLocation: e.target.value })} /></Field>
          <Field label="Reason *"><input required minLength={3} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field><button className="btn primary">Send request</button></form>}
        {tr.length === 0 ? <Empty>No transfers.</Empty> : <table><thead><tr><th>From → To</th><th>Reason</th><th>Status</th><th /></tr></thead><tbody>{tr.map((t) => <tr key={t.id}><td>{t.fromUnit} → {t.toUnit}</td><td>{t.reason}</td><td><Badge v={t.state} /></td>
          <td className="row">
            {t.state === "requested" && can("transfer.approve") && t.requestedBy !== me!.id && <><button className="btn" onClick={() => step(t, "decision", { decision: "approve" })}>Approve</button><button className="btn" onClick={() => step(t, "decision", { decision: "reject" }, "Reason for rejecting?")}>Reject</button></>}
            {t.state === "approved" && can("transfer.initiate") && <button className="btn" onClick={() => step(t, "dispatch")}>Dispatch</button>}
            {t.state === "dispatched" && can("transfer.receive") && <button className="btn primary" onClick={() => step(t, "receive", { condition: "operational" })}>Confirm receipt</button>}</td></tr>)}</tbody></table>}
      </Card>
      <Card title="Custody history">{hist.length === 0 ? <Empty>No custody records available.</Empty> : <table><thead><tr><th>From</th><th>To</th><th>Unit</th><th>Custodian</th><th>Location</th><th>Reason</th></tr></thead><tbody>{hist.map((h) => <tr key={h.id}><td>{fmtDate(h.from)}</td><td>{h.to ? fmtDate(h.to) : <b>Current</b>}</td><td>{h.orgUnitName}</td><td>{h.custodianName ?? "—"}</td><td>{h.location ?? "—"}</td><td>{h.reason}</td></tr>)}</tbody></table>}</Card>
    </>
  );
}

function Compliance({ a, reload }: { a: any; reload: () => void }) {
  const { me, can, toast } = useApp(); const [d, setD] = useState<any>(null); const [stale, setStale] = useState<string>();
  const [up, setUp] = useState({ obligationId: "", type: "certificate", reference: "", issueDate: "", expiryDate: "", externalUrl: "", classification: "internal", file: null as File | null }); const [showUp, setShowUp] = useState(false);
  const load = useCallback(() => cachedGet<any>(`/assets/${a.id}/evidence`, me!.id).then((r) => { setD(r.data); setStale(r.stale); }).catch(() => {}), [a.id, me]);
  useEffect(() => { void load(); }, [load]);
  if (!d) return <p>Loading…</p>;
  const review = async (e: any, decision: string) => { const reason = decision === "reject" ? prompt("Reason for rejection?") : undefined; if (decision === "reject" && !reason) return; try { await api(`/evidence/${e.id}/review`, { method: "POST", body: { decision, reason } }); toast("Evidence reviewed."); await load(); reload(); } catch (x: any) { toast(x.message, "err"); } };
  return (
    <>
      <Stale at={stale} />
      <Card title="Obligations"><table><thead><tr><th>Obligation</th><th>Mandatory</th><th>Status</th></tr></thead><tbody>{d.obligations.map((o: any) => {
        const ev = d.evidence.filter((e: any) => e.obligationId === o.id && !e.superseded); const best = ev.find((e: any) => e.verificationState === "verified") ?? ev[0];
        return <tr key={o.id}><td>{o.name}{o.drivesExpiry && <small>Evidence expiry sets the asset expiry</small>}</td><td>{o.mandatory ? "Yes" : "No"}</td><td>{best ? <Badge v={best.verificationState} /> : <Badge v="missing" />}</td></tr>; })}</tbody></table></Card>
      <Card title="Evidence" actions={can("evidence.upload") && <button className="btn" onClick={() => setShowUp(!showUp)}>Add evidence</button>}>
        {showUp && <form className="form inline" onSubmit={async (e) => { e.preventDefault(); try { let fileId: string | null = null; if (up.file) { const bad = checkFile(up.file); if (bad) return toast(bad, "err"); fileId = (await upload<any>(`/assets/${a.id}/upload?purpose=evidence`, up.file)).fileId; }
          const { file: _f, ...rest } = up; await api(`/assets/${a.id}/evidence`, { method: "POST", body: { ...rest, obligationId: up.obligationId || null, issueDate: up.issueDate || null, expiryDate: up.expiryDate || null, externalUrl: up.externalUrl || null, classification: up.classification, fileId } }); setUp({ ...up, file: null }); toast("Evidence added; awaiting verification."); setShowUp(false); await load(); reload(); } catch (x: any) { toast(x.message, "err"); } }}>
          <Field label="Obligation"><select value={up.obligationId} onChange={(e) => setUp({ ...up, obligationId: e.target.value })}><option value="">General</option>{d.obligations.map((o: any) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
          <Field label="Type"><input value={up.type} onChange={(e) => setUp({ ...up, type: e.target.value })} required /></Field><Field label="Reference"><input value={up.reference} onChange={(e) => setUp({ ...up, reference: e.target.value })} /></Field>
          <Field label="Issue date"><input type="date" value={up.issueDate} onChange={(e) => setUp({ ...up, issueDate: e.target.value })} /></Field><Field label="Expiry date"><input type="date" value={up.expiryDate} onChange={(e) => setUp({ ...up, expiryDate: e.target.value })} /></Field>
          <Field label="Document" hint="PDF, image, XLSX or CSV, up to 10 MB"><input type="file" accept={ACCEPT} onChange={(e) => { const f = e.target.files?.[0] ?? null; const bad = f && checkFile(f); if (bad) { toast(bad, "err"); e.target.value = ""; setUp({ ...up, file: null }); } else setUp({ ...up, file: f }); }} /></Field><Field label="Or link (https)" hint="For documents held in an approved system"><input type="url" value={up.externalUrl} onChange={(e) => setUp({ ...up, externalUrl: e.target.value })} /></Field><Field label="Classification"><select value={up.classification} onChange={(e) => setUp({ ...up, classification: e.target.value })}><option value="internal">Internal</option><option value="restricted">Restricted (verifiers only)</option></select></Field><button className="btn primary">Save</button></form>}
        {d.evidence.length === 0 ? <Empty>No evidence yet.</Empty> : <table><thead><tr><th>Type</th><th>Ref</th><th>Ver.</th><th>Expiry</th><th>State</th><th>By</th><th /></tr></thead><tbody>{d.evidence.map((e: any) => <tr key={e.id} className={e.superseded ? "dim" : ""}><td>{e.type}{e.superseded && <small>superseded</small>}{e.classification === "restricted" && <small>Restricted</small>}{e.restricted && <small>Restricted: ask a verifier for access</small>}{e.fileId && <span className="filelinks"><button className="link" title="Open the file" onClick={() => view(`/files/${e.fileId}`).catch((x) => toast(x.message, "err"))}>{e.fileName || "View file"}</button> <button className="link" onClick={() => download(`/files/${e.fileId}`).catch((x) => toast(x.message, "err"))}>Download</button></span>}{e.externalUrl && <a className="link" href={e.externalUrl} target="_blank" rel="noopener noreferrer">Open link</a>}</td><td>{e.reference ?? "—"}</td><td>v{e.version}</td><td><Expiry d={e.expiryDate} /></td><td><Badge v={e.verificationState} />{e.rejectReason && <small>{e.rejectReason}</small>}</td><td>{e.uploadedBy}</td>
          <td className="row">{e.verificationState === "pending_verification" && can("evidence.verify") && <><button className="btn" onClick={() => review(e, "verify")}>Verify</button><button className="btn" onClick={() => review(e, "reject")}>Reject</button></>}</td></tr>)}</tbody></table>}
      </Card>
      <Card title="Exceptions" actions={can("exception.manage") && <button className="btn" onClick={async () => { const rationale = prompt("Why is an exception needed?"); if (!rationale) return; const severity = prompt("Severity: low, medium, high or critical", "medium") ?? "medium"; let ownerId: string | null = null, dueDate: string | null = null; if (["high", "critical"].includes(severity)) { ownerId = a.ownerId; dueDate = prompt("Due date (YYYY-MM-DD)"); }
        try { await api(`/assets/${a.id}/exceptions`, { method: "POST", body: { severity, rationale, ownerId, dueDate } }); toast("Exception recorded."); await load(); reload(); } catch (x: any) { toast(x.message, "err"); } }}>Raise exception</button>}>
        {d.exceptions.length === 0 ? <Empty>No exceptions.</Empty> : <table><tbody>{d.exceptions.map((x: any) => <tr key={x.id}><td><Badge v={x.severity} /></td><td>{x.rationale}</td><td>{x.dueDate ? fmtDate(x.dueDate) : ""}</td><td><Badge v={x.status} /></td><td>{["open", "in_progress"].includes(x.status) && can("exception.manage") && <button className="btn" onClick={async () => { const note = prompt("Describe the corrective action taken (at least 10 characters)"); if (!note) return; try { await api(`/exceptions/${x.id}/submit`, { method: "POST", body: { note } }); toast("Submitted for review."); await load(); reload(); } catch (e: any) { toast(e.message, "err"); } }}>Submit fix</button>}{x.status === "submitted" && can("exception.manage") && <><button className="btn" onClick={async () => { try { await api(`/exceptions/${x.id}/review`, { method: "POST", body: { decision: "close" } }); toast("Closed."); await load(); reload(); } catch (e: any) { toast(e.message, "err"); } }}>Accept and close</button><button className="btn" onClick={async () => { const note = prompt("What is still wrong?"); if (!note) return; try { await api(`/exceptions/${x.id}/review`, { method: "POST", body: { decision: "reopen", note } }); await load(); reload(); } catch (e: any) { toast(e.message, "err"); } }}>Send back</button></>}</td></tr>)}</tbody></table>}</Card>
    </>
  );
}

function Activity({ a, reload }: { a: any; reload: () => void }) {
  const { me, can, toast } = useApp(); const [d, setD] = useState<any>({ work: [], ledger: [] }); const [stale, setStale] = useState<string>();
  const [w, setW] = useState({ kind: "inspection", outcome: "pass", condition: "operational", notes: "", nextDue: "" }); const [c, setC] = useState({ type: "usage", quantity: "", reason: "" });
  const load = useCallback(() => cachedGet<any>(`/assets/${a.id}/work`, me!.id).then((r) => { setD(r.data); setStale(r.stale); }).catch(() => {}), [a.id, me]);
  useEffect(() => { void load(); }, [load]);
  const send = async (action: "work.record" | "chem.transaction", payload: any, lbl: string) => {
    try {
      const r = await submitOrQueue(me!.id, async () => (await api<any>("/sync/batch", { method: "POST", body: { transactions: [{ clientTxId: crypto.randomUUID(), action, payload, createdAt: new Date().toISOString() }] } })).results[0],
        { action, entityId: a.id, payload, label: lbl });
      if (r.queued) toast("Saved on this device. It will sync when you are back online.");
      else if (r.result.state !== "synced") toast(r.result.error ?? "Could not record this.", "err"); else { toast("Recorded."); await load(); reload(); }
    } catch (e: any) { toast(e.message, "err"); }
  };
  const bal = d.balance ?? d.ledger.reduce((s: number, x: any) => s + x.quantity, 0); const baseUnit = d.baseUnit ?? a.attrs?.unit ?? "L"; const [entUnit, setEntUnit] = useState("");
  const [unitList, setUnitList] = useState<string[]>([]); useEffect(() => { if (a.category === "chemical") api<any>("/units").then((u) => { const all = [...u.volume, ...u.mass].map((x: any) => x.unit); const kind = u.volume.some((x: any) => x.unit === baseUnit) ? u.volume : u.mass.some((x: any) => x.unit === baseUnit) ? u.mass : []; setUnitList(kind.length ? kind.map((x: any) => x.unit) : all.includes(baseUnit) ? [baseUnit] : [baseUnit]); }).catch(() => setUnitList([baseUnit])); }, [a.category, baseUnit]);
  return (
    <>
      <Stale at={stale} />
      {can("work.record") && !["retired", "archived"].includes(a.lifecycle) && <Card title="Record inspection / maintenance"><form className="form inline" onSubmit={(e) => { e.preventDefault(); void send("work.record", { assetId: a.id, ...w, nextDue: w.nextDue || null }, `${w.kind} on ${a.assetNo}`); }}>
        <Field label="Type"><select value={w.kind} onChange={(e) => setW({ ...w, kind: e.target.value })}><option>inspection</option><option>maintenance</option></select></Field>
        <Field label="Outcome"><select value={w.outcome} onChange={(e) => setW({ ...w, outcome: e.target.value })}><option>pass</option><option>fail</option><option>needs_action</option></select></Field>
        <Field label="Condition"><select value={w.condition} onChange={(e) => setW({ ...w, condition: e.target.value })}>{["operational", "restricted", "under_maintenance", "out_of_service", "damaged"].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
        <Field label="Next due"><input type="date" value={w.nextDue} onChange={(e) => setW({ ...w, nextDue: e.target.value })} /></Field>
        <Field label="Notes"><input value={w.notes} onChange={(e) => setW({ ...w, notes: e.target.value })} /></Field><button className="btn primary">Record</button></form></Card>}
      {["retired", "archived"].includes(a.lifecycle) && <DecommissionCard a={a} />}
      <Planning a={a} />
      {a.category === "chemical" && <DisposalCard a={a} />}
      <Card title="History">{d.work.length === 0 ? <Empty>No inspections or maintenance recorded.</Empty> : <table><tbody>{d.work.map((x: any) => <tr key={x.id}><td>{fmtDate(x.performedAt)}</td><td>{label(x.kind)}</td><td><Badge v={x.outcome === "pass" ? "operational" : "damaged"} /> {x.outcome}</td><td>{x.notes}</td><td>{x.performedBy}</td><td>{x.nextDue ? `Next: ${fmtDate(x.nextDue)}` : ""}</td></tr>)}</tbody></table>}</Card>
      {a.category === "chemical" && <Card title={`Quantity ledger — balance ${bal} ${baseUnit}`}>
        {can("chem.record") && <form className="form inline" onSubmit={(e) => { e.preventDefault(); void send("chem.transaction", { assetId: a.id, type: c.type, quantity: Number(c.quantity), unit: entUnit || baseUnit, reason: c.reason || undefined }, `${c.type} ${c.quantity} on ${a.assetNo}`); setC({ ...c, quantity: "", reason: "" }); }}>
          <Field label="Type"><select value={c.type} onChange={(e) => setC({ ...c, type: e.target.value })}>{["receipt", "usage", "disposal", "transfer", "adjustment"].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
          <Field label="Quantity" hint={c.type === "adjustment" ? "Use a negative number to reduce" : undefined}><input type="number" step="any" required value={c.quantity} onChange={(e) => setC({ ...c, quantity: e.target.value })} /></Field>
          {unitList.length > 1 && <Field label="Unit" hint={`Balance is kept in ${baseUnit}`}><select value={entUnit || baseUnit} onChange={(e) => setEntUnit(e.target.value)}>{unitList.map((x) => <option key={x} value={x}>{x}</option>)}</select></Field>}
          <Field label={c.type === "adjustment" ? "Reason *" : "Reason"}><input value={c.reason} required={c.type === "adjustment"} onChange={(e) => setC({ ...c, reason: e.target.value })} /></Field><button className="btn primary">Add entry</button></form>}
        <table><tbody>{d.ledger.map((x: any) => <tr key={x.id}><td>{fmtDate(x.at)}</td><td>{label(x.type)}</td><td className={x.quantity < 0 ? "txt-bad" : ""}>{x.quantity > 0 ? "+" : ""}{x.quantity} {x.unit}</td><td>{x.reason}</td><td>{x.user}</td></tr>)}</tbody></table>
        <p className="muted">The ledger is append-only; corrections are made with an adjustment entry.</p></Card>}
    </>
  );
}

function StatusTab({ a }: { a: any }) {
  const [rows, setRows] = useState<any[] | null>(null); const [err, setErr] = useState("");
  useEffect(() => { api<any[]>(`/assets/${a.id}/audit`).then(setRows).catch((e) => setErr(e instanceof ApiError ? e.message : "Status history needs a connection.")); }, [a.id]);
  const detail = (r: any) => { const b = r.before ?? {}, f = r.after ?? {}; const keys = Object.keys(f).filter((k) => b[k] !== undefined && JSON.stringify(b[k]) !== JSON.stringify(f[k])).slice(0, 4); if (keys.length) return keys.map((k) => `${label(k)}: ${String(b[k])} → ${String(f[k])}`).join("; "); return r.reason ?? ""; };
  return <>
    <Card title="Current status"><table className="kv"><tbody>
      <tr><th>Lifecycle</th><td><Badge v={a.lifecycle} /></td></tr><tr><th>Compliance</th><td><Badge v={a.compliance} /></td></tr>
      <tr><th>Condition</th><td>{label(a.condition)}</td></tr>{a.expiryDate && <tr><th>Expires</th><td>{fmtDate(a.expiryDate)}</td></tr>}</tbody></table></Card>
    {err ? <div className="banner warn">{err}</div> : !rows ? <p>Loading…</p> :
      <Card title="Status history">{rows.length === 0 ? <Empty>No changes recorded yet.</Empty> : <table><thead><tr><th>When</th><th>Who</th><th>What happened</th><th>Detail</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{new Date(r.at).toLocaleString()}</td><td>{r.actorEmail}{r.source !== "web" && <small>{r.source}</small>}</td><td>{label(String(r.action).replace(/\./g, " "))}</td><td><small>{detail(r)}</small></td></tr>)}</tbody></table>}</Card>}
  </>;
}

function Planning({ a }: { a: any }) {
  const { can, toast } = useApp(); const [plans, setPlans] = useState<any[]>([]); const [wos, setWos] = useState<any[]>([]); 
  const [p, setP] = useState({ title: "", kind: "inspection", intervalDays: "90", nextDue: "" }); const [w, setW] = useState({ title: "", kind: "maintenance", priority: "medium", dueDate: "" });
  const closed = ["retired", "archived"].includes(a.lifecycle);
  const load = useCallback(() => { api<any[]>(`/maintenance/plans?assetId=${a.id}`).then(setPlans).catch(() => {}); api<any[]>(`/work-orders?assetId=${a.id}`).then(setWos).catch(() => {}); }, [a.id]);
  useEffect(() => { void load(); }, [load]); // eslint-disable-line
  if (!can("maintenance.manage") && plans.length === 0 && wos.length === 0) return null;
  const go = async (path: string, body: any, ok: string, reset: () => void) => { try { await api(path, { method: "POST", body }); toast(ok); reset(); load(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <Card title="Recurring plans and work orders">
      {can("maintenance.manage") && !closed && <div className="grid2">
        <form className="form inline" onSubmit={(e) => { e.preventDefault(); void go(`/assets/${a.id}/plans`, { title: p.title, kind: p.kind, intervalDays: Number(p.intervalDays), nextDue: p.nextDue }, "Plan added.", () => setP({ ...p, title: "" })); }}>
          <Field label="New plan"><input required minLength={3} value={p.title} onChange={(e) => setP({ ...p, title: e.target.value })} placeholder="e.g. Quarterly pressure test" /></Field>
          <Field label="Type"><select value={p.kind} onChange={(e) => setP({ ...p, kind: e.target.value })}><option>inspection</option><option>maintenance</option><option>calibration</option></select></Field>
          <Field label="Every (days)"><input type="number" min={1} required value={p.intervalDays} onChange={(e) => setP({ ...p, intervalDays: e.target.value })} /></Field>
          <Field label="First due"><input type="date" required value={p.nextDue} onChange={(e) => setP({ ...p, nextDue: e.target.value })} /></Field><button className="btn primary">Add plan</button></form>
        <form className="form inline" onSubmit={(e) => { e.preventDefault(); void go(`/assets/${a.id}/work-orders`, { title: w.title, kind: w.kind, priority: w.priority, dueDate: w.dueDate || null }, "Work order created.", () => setW({ ...w, title: "" })); }}>
          <Field label="Ad-hoc work order"><input required minLength={3} value={w.title} onChange={(e) => setW({ ...w, title: e.target.value })} /></Field>
          <Field label="Priority"><select value={w.priority} onChange={(e) => setW({ ...w, priority: e.target.value })}>{["low", "medium", "high", "critical"].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field>
          <Field label="Due"><input type="date" value={w.dueDate} onChange={(e) => setW({ ...w, dueDate: e.target.value })} /></Field><button className="btn">Create</button></form></div>}
      {plans.length > 0 && <table><tbody>{plans.map((x) => <tr key={x.id}><td><b>{x.title}</b></td><td>every {x.intervalDays} days</td><td>next {fmtDate(x.nextDue)}</td><td>{x.active ? "" : "paused"}</td></tr>)}</tbody></table>}
      {wos.length > 0 && <table><tbody>{wos.slice(0, 8).map((x) => <tr key={x.id}><td>{x.title}</td><td><Badge v={x.status} /></td><td>{fmtDate(x.dueDate)}</td></tr>)}</tbody></table>}
      <p className="muted">Manage and complete work orders from <Link to="/maintenance">Maintenance</Link>.</p>
    </Card>
  );
}

function DisposalCard({ a }: { a: any }) {
  const { can, toast } = useApp(); const [rows, setRows] = useState<any[]>([]); const [f, setF] = useState({ quantity: "", method: "licensed_contractor", contractor: "", reason: "" });
  const load = useCallback(() => { api<any[]>(`/chemicals/disposals?assetId=${a.id}`).then(setRows).catch(() => {}); }, [a.id]);
  useEffect(() => { void load(); }, [load]);
  if (!can("chem.record") && rows.length === 0) return null;
  const submit = async (e: React.FormEvent) => { e.preventDefault(); try { await api(`/assets/${a.id}/disposals`, { method: "POST", body: { quantity: Number(f.quantity), method: f.method, contractor: f.contractor || null, reason: f.reason } }); toast("Disposal requested. A different person must approve it."); setF({ ...f, quantity: "", reason: "" }); load(); } catch (x: any) { toast(x.message, "err"); } };
  return (
    <Card title="Disposal">
      {can("chem.record") && <form className="form inline" onSubmit={submit}>
        <Field label={`Quantity (${a.attrs?.unit ?? "L"})`}><input type="number" step="any" min="0" required value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></Field>
        <Field label="Method"><select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{["licensed_contractor", "incineration", "neutralisation", "return_to_supplier", "other"].map((m) => <option key={m} value={m}>{label(m)}</option>)}</select></Field>
        <Field label={f.method === "licensed_contractor" ? "Contractor *" : "Contractor"}><input required={f.method === "licensed_contractor"} value={f.contractor} onChange={(e) => setF({ ...f, contractor: e.target.value })} /></Field>
        <Field label="Reason *"><input required minLength={5} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field><button className="btn primary">Request disposal</button></form>}
      {rows.length > 0 && <table><tbody>{rows.map((r) => <tr key={r.id}><td>{fmtDate(r.createdAt)}</td><td>{r.quantity} {r.unit}</td><td>{label(r.method)}</td><td><Badge v={r.state} /></td><td>{r.manifestRef ?? ""}</td></tr>)}</tbody></table>}
      <p className="muted">Approval and completion happen in <Link to="/chemicals">Chemicals</Link>.</p>
    </Card>
  );
}

function DecommissionCard({ a }: { a: any }) {
  const { can, toast } = useApp(); const [rec, setRec] = useState<any>(undefined); const [methods, setMethods] = useState<string[]>([]);
  const [f, setF] = useState({ method: "scrapped", decommissionedOn: localISO(), reference: "", residualValue: "", notes: "" });
  const load = useCallback(() => { api<any>(`/assets/${a.id}/decommission`).then((r) => { setRec(r.record); setMethods(r.methods); }).catch(() => setRec(null)); }, [a.id]);
  useEffect(() => { load(); }, [load]);
  if (rec === undefined) return null;
  const submit = async (e: React.FormEvent) => { e.preventDefault(); try { await api(`/assets/${a.id}/decommission`, { method: "POST", body: { ...f, reference: f.reference || null, residualValue: f.residualValue || null, notes: f.notes || null } }); toast("Decommission recorded."); load(); } catch (x: any) { toast(x.message, "err"); } };
  return (
    <Card title="Decommission record">
      {rec ? <table><tbody><tr><td>Method</td><td>{label(rec.method)}</td></tr><tr><td>Date</td><td>{fmtDate(rec.decommissionedOn)}</td></tr><tr><td>Reference</td><td>{rec.reference ?? "—"}</td></tr><tr><td>Residual value</td><td>{fmtMoney(rec.residualValue)}</td></tr><tr><td>Notes</td><td>{rec.notes ?? "—"}</td></tr><tr><td>Recorded by</td><td>{rec.recordedBy}</td></tr></tbody></table>
        : can("asset.transition") ? <form className="form inline" onSubmit={submit}>
          <Field label="What happened to it"><select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{methods.map((m) => <option key={m} value={m}>{label(m)}</option>)}</select></Field>
          <Field label="Date"><input type="date" required value={f.decommissionedOn} onChange={(e) => setF({ ...f, decommissionedOn: e.target.value })} /></Field>
          <Field label="Certificate / reference"><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <Field label="Residual value"><input value={f.residualValue} onChange={(e) => setF({ ...f, residualValue: e.target.value })} /></Field>
          <Field label="Notes"><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field><button className="btn primary">Record</button></form>
        : <p className="muted">No decommission record yet.</p>}
    </Card>);
}

/** The latest value of each metric that a sensor or other system has sent for this asset. */
function Readings({ id }: { id: string }) {
  const [r, setR] = useState<any>(null);
  useEffect(() => { api<any>(`/assets/${id}/readings`).then(setR).catch(() => {}); }, [id]);
  if (!r?.latest?.length) return null;
  return <Card title="Live readings"><div className="statrow">{r.latest.map((x: any) => <div className="stat" key={x.metric}><b>{x.value}{x.unit ? ` ${x.unit}` : ""}</b><span>{label(x.metric)} · {new Date(x.at).toLocaleString()}{x.source ? ` · ${x.source}` : ""}</span></div>)}</div></Card>;
}

const FINE_STATUS = ["unpaid", "paid", "waived", "disputed"];
/** Cost, book value and optional fines. Nothing here is required. */
function Finance({ a }: { a: any }) {
  const { can, toast } = useApp(); const [fin, setFin] = useState<any>(null); const [fines, setFines] = useState<any[]>([]); const [add, setAdd] = useState(false);
  const [f, setF] = useState({ amount: "", authority: "", reason: "", issuedOn: "" });
  const load = useCallback(() => { api<any>(`/assets/${a.id}/finance`).then(setFin).catch(() => setFin(null)); api<any[]>(`/assets/${a.id}/fines`).then(setFines).catch(() => setFines([])); }, [a.id]);
  useEffect(() => { void load(); }, [load]);
  const lic = ["licence", "rent", "drivers_licence"].includes(a.category); const canEdit = can("asset.edit") && !["retired", "archived"].includes(a.lifecycle);
  const open = fines.filter((x) => ["unpaid", "disputed"].includes(x.status)).reduce((n, x) => n + x.amount, 0);
  const submit = async (e: React.FormEvent) => { e.preventDefault(); try { await api(`/assets/${a.id}/fines`, { method: "POST", body: { amount: Number(f.amount), reason: f.reason, authority: f.authority || null, issuedOn: f.issuedOn || undefined } }); toast("Fine recorded."); setAdd(false); setF({ amount: "", authority: "", reason: "", issuedOn: "" }); load(); } catch (x: any) { toast(x.message, "err"); } };
  const change = async (id: string, status: string) => { try { await api(`/assets/${a.id}/fines/${id}`, { method: "PATCH", body: { status } }); load(); } catch (x: any) { toast(x.message, "err"); } };
  const remove = async (id: string) => { if (!confirm("Remove this fine from the record?")) return; try { await api(`/assets/${a.id}/fines/${id}`, { method: "DELETE" }); load(); } catch (x: any) { toast(x.message, "err"); } };
  return <Card title="Value and fines" actions={canEdit ? <button className="btn" onClick={() => setAdd(true)}>Record a fine</button> : undefined}>
    <table className="kv"><tbody>
      <tr><th>{a.category === "chemical" ? "Cost per unit" : lic ? "Licence value" : "Cost"}</th><td>{fin?.cost === null || fin?.cost === undefined ? <span className="muted">Not entered</span> : fmtMoney(fin.cost, fin.currency)}</td></tr>
      {!lic && a.category !== "chemical" && <tr><th>Book value today</th><td>{fin?.bookValue === null || fin?.bookValue === undefined ? "—" : fmtMoney(fin.bookValue, fin.currency)}{fin?.annualRate ? <small> {label(fin.method)}, {fin.annualRate}% a year ({fin.source})</small> : fin?.cost != null ? <small> No depreciation set</small> : null}</td></tr>}
      <tr><th>Open fines</th><td>{open ? <span className="txt-bad">{fmtMoney(open, fin?.currency)}</span> : "None"}</td></tr></tbody></table>
    {fines.length > 0 && <div className="tablewrap"><table className="list"><thead><tr><th>Fine</th><th>Amount</th><th>Status</th>{canEdit && <th />}</tr></thead><tbody>{fines.map((x) => <tr key={x.id}>
      <td><b>{x.reason}</b><small>{x.authority ? `${x.authority} · ` : ""}{fmtDate(x.issuedOn)}</small></td><td>{fmtMoney(x.amount, fin?.currency)}</td><td><Badge v={x.status} /></td>
      {canEdit && <td><select aria-label="Change status" value={x.status} onChange={(e) => void change(x.id, e.target.value)}>{FINE_STATUS.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select> <button className="link" onClick={() => void remove(x.id)}>Remove</button></td>}</tr>)}</tbody></table></div>}
    {add && <Modal title="Record a fine" onClose={() => setAdd(false)}><form className="form" onSubmit={submit}>
      <Field label="Amount *"><input required type="number" min="0" step="any" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
      <Field label="Reason *"><input required minLength={3} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
      <div className="grid2"><Field label="Issued by"><input value={f.authority} onChange={(e) => setF({ ...f, authority: e.target.value })} /></Field><Field label="Date issued"><input type="date" value={f.issuedOn} onChange={(e) => setF({ ...f, issuedOn: e.target.value })} /></Field></div>
      <div className="row"><button type="button" className="btn" onClick={() => setAdd(false)}>Cancel</button><button className="btn primary">Save fine</button></div></form></Modal>}
  </Card>;
}

/** Who holds the licence. A licence can belong to the organisation or to one person, for example a driver's licence or a professional certification. */
function Holder({ a }: { a: any }) {
  const at = a.attrs ?? {}; const person = at.holderType === "individual";
  return <Card title={person ? "Held by an individual" : "Held by the organisation"}>
    <table className="kv"><tbody>
      <tr><th>Holder type</th><td>{person ? "Individual (a person's own licence or certification)" : "Organisation"}</td></tr>
      {person && <><tr><th>Holder</th><td>{at.holderName ?? "—"}</td></tr><tr><th>Staff or ID number</th><td>{at.holderStaffNo ?? "—"}</td></tr></>}
      <tr><th>Issued by</th><td>{at.authority ?? "—"}</td></tr><tr><th>Licence number</th><td>{at.licenceNumber ?? "—"}</td></tr>
      <tr><th>Issue date</th><td>{at.issueDate ? fmtDate(at.issueDate) : "—"}</td></tr><tr><th>Scope of authority</th><td>{at.scopeOfAuthority ?? "—"}</td></tr></tbody></table>
    <p className="muted">{person ? "The person named here is the holder. The responsible person below makes sure it is renewed before it expires." : "The responsible person below makes sure the licence is renewed before it expires."}</p></Card>;
}

function Renewals({ a }: { a: any }) {
  const { can } = useApp(); const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api<any[]>(`/licences?assetId=${a.id}`).then(setRows).catch(() => setRows([])); }, [a.id]);
  return <Card title="Requests and renewals" actions={can("licence.request") || can("asset.create") ? <Link className="btn primary" to={`/licences?view=requests&renew=${a.id}`}>Request renewal</Link> : undefined}>
    {rows === null ? <p>Loading…</p> : rows.length === 0 ? <Empty>No requests yet. Request a renewal about 60 days before expiry.</Empty> :
      <table><thead><tr><th>Request</th><th>Kind</th><th>Stage</th><th>Amount</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td><Link to={`/licences?view=requests&open=${r.id}`}>{r.title}</Link><small>{fmtDate(r.createdAt)}</small></td><td>{label(r.kind)}</td><td><Badge v={r.stage} /></td><td>{fmtMoney(r.amount, r.currency)}</td></tr>)}</tbody></table>}
    <p className="muted">Inspections and maintenance do not apply to licences. Use a renewal request to keep the licence valid.</p></Card>;
}
