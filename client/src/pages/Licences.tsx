import { useCallback, useEffect, useState } from "react";
import { api, checkFile, upload } from "../api";
import { useApp } from "../ctx";
import Modal from "../components/Modal";
import { Link, useSearchParams } from "react-router-dom";
import { Badge, Empty, Expiry, Field, StatStrip, fmtDate, fmtMoney, label, money } from "../ui";

const STAGES = ["", "requested", "approved", "uploaded", "completed", "rejected"];
const STAGE_TEXT: Record<string, string> = { "": "All", requested: "Awaiting approval", approved: "Approved: upload copy", uploaded: "Copy in review", completed: "Completed", rejected: "Rejected" };
const CLASSES = ["regulatory", "equipment_operation", "provider"];
const EVAL = ["not_scheduled", "scheduled", "passed", "failed"];
const dayLeft = (d?: string | null) => d ? Math.round((Date.parse(d + "T00:00:00") - Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00")) / 86400000) : null;

const CLASS_TEXT: Record<string, string> = { "": "All licences", regulatory: "Regulatory", equipment_operation: "Equipment operation", provider: "Provider", rent: "Rent and leases", drivers_licence: "Driver's licences" };
export default function Licences() {
  const { toast, can } = useApp(); const [sp, setSp] = useSearchParams(); const cls = sp.get("class") ?? ""; const view = sp.get("view") === "requests" ? "requests" : "register";
  const [rows, setRows] = useState<any[]>([]); const [reg, setReg] = useState<any>(null); const [sum, setSum] = useState<any>(null); const [stage, setStage] = useState(sp.get("stage") ?? ""); const expDays = sp.get("expiringDays"); const renewId = sp.get("renew"); const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(sp.get("open")); const [add, setAdd] = useState(!!sp.get("renew")); const [page, setPage] = useState(1);
  const setView = (v: string) => { const n = new URLSearchParams(sp); v === "requests" ? n.set("view", v) : n.delete("view"); setSp(n, { replace: true }); };
  const classParams = (): Record<string, string> => cls === "rent" || cls === "drivers_licence" ? { category: cls } : cls ? { category: "licence", licenceClass: cls } : {};
  const load = useCallback(() => {
    api<any[]>(`/licences?${new URLSearchParams({ ...(stage ? { stage } : {}), ...(q ? { q } : {}) })}`).then((r) => setRows(cls ? r.filter((x) => (cls === "rent" || cls === "drivers_licence" ? x.category === cls : x.category === "licence" && x.licenceClass === cls)) : r)).catch((e) => toast(e.message, "err"));
    api<any>(`/assets?${new URLSearchParams({ group: "licences", pageSize: "25", page: String(page), ...(q ? { q } : {}), ...(expDays ? { expiringDays: expDays, notExpired: "1" } : {}), ...classParams() })}`).then(setReg).catch((e) => toast(e.message, "err"));
    api<any>("/licences/summary").then(setSum).catch(() => {});
  }, [stage, q, cls, page, expDays, toast]); // eslint-disable-line
  useEffect(() => { setPage(1); }, [cls, q]);
  useEffect(() => { void load(); }, [load]);
  const cur = sum?.currency ?? rows[0]?.currency; const sumCur = cur; const pages = reg ? Math.max(1, Math.ceil(reg.total / reg.pageSize)) : 1;
  return (<>
    <div className="head"><h2>{CLASS_TEXT[cls] ?? "Licences"}</h2><div className="row">{can("asset.create") && <button className="btn primary" onClick={() => setAdd(true)}>Request a licence</button>}</div></div>
    {sum && <StatStrip items={[
      { label: "Licences", value: sum.licences, title: "All licences, permits, leases and certifications on the register", to: "/licences", hint: sum.individualLicences ? `${sum.individualLicences} held by individuals` : undefined },
      { label: "Live", value: sum.liveLicences, title: "Licences not in draft, retired or archived", to: "/licences" },
      { label: "Expiring in 30 days", value: sum.expiring30, tone: sum.expiring30 ? "warn" : undefined, to: "/licences?expiringDays=30" },
      { label: "Expired", value: sum.expired, tone: sum.expired ? "bad" : undefined, title: "Licences past their expiry date" },
      { label: "Awaiting approval", value: sum.requested, to: "/licences?view=requests&stage=requested" }, { label: "To upload", value: sum.toUpload, to: "/licences?view=requests&stage=approved" },
      { label: "In review", value: sum.inReview, to: "/licences?view=requests&stage=uploaded" }, { label: "Completed", value: sum.completed, to: "/licences?view=requests&stage=completed" },
      { label: "Total licence value", value: money(sum.totalValue, cur), title: `${fmtMoney(sum.totalValue, cur)}${sum.withoutCost ? `. ${sum.withoutCost} licence(s) have no cost entered.` : ""}`, to: "/analytics?view=value" }]} />}
    <div className="toolbar"><div className="seg" role="tablist" aria-label="View"><button role="tab" aria-selected={view === "register"} className={view === "register" ? "on" : ""} onClick={() => setView("register")}>Register</button><button role="tab" aria-selected={view === "requests"} className={view === "requests" ? "on" : ""} onClick={() => setView("requests")}>Requests</button></div>
      {view === "requests" && <div className="seg" role="tablist">{STAGES.map((s) => <button key={s} role="tab" aria-selected={stage === s} className={stage === s ? "on" : ""} onClick={() => setStage(s)}>{STAGE_TEXT[s]}</button>)}</div>}
      <input placeholder="Search licences" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search licences" /></div>
    {view === "register" ? (!reg ? <p>Loading…</p> : reg.rows.length === 0 ? <Empty>No licences here yet. Use Request a licence to add one.</Empty> : <>
      <div className="tablewrap"><table className="list"><thead><tr><th>Licence</th><th>Type</th><th>Unit</th><th>Cost</th><th>Lifecycle</th><th>Compliance</th><th>Expiry</th></tr></thead><tbody>
        {reg.rows.map((a: any) => <tr key={a.id}><td><Link to={`/assets/${a.id}`} state={{ from: "licences" }}><b>{a.name}</b></Link><small>{a.assetNo}</small></td>
          <td>{a.category === "licence" ? label(a.attrs?.licenceClass ?? a.licenceClass ?? "regulatory") : a.category === "rent" ? "Rent or lease" : "Driver's licence"}</td><td>{a.orgUnitName}</td>
          <td>{a.cost === null || a.cost === undefined ? "—" : fmtMoney(a.cost, sumCur)}</td><td><Badge v={a.lifecycle} /></td><td><Badge v={a.compliance} /></td><td><Expiry d={a.expiryDate} /></td></tr>)}</tbody></table></div>
      <div className="pager"><span>{reg.total} licence{reg.total === 1 ? "" : "s"}</span><div className="row"><button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><span>Page {page} of {pages}</span><button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div></div></>)
    : rows.length === 0 ? <Empty>No licence requests here yet.</Empty> : <div className="tablewrap"><table className="list"><thead><tr><th>Licence</th><th>Type</th><th>Unit</th><th>Cost</th><th>Stage</th><th>Evaluation</th><th>Review by</th><th /></tr></thead><tbody>
      {rows.map((r) => { const d = dayLeft(r.reviewDue); return <tr key={r.id}>
        <td><b>{r.title}</b><small>{r.assetNo ?? ""} · {r.kind === "renewal" ? "Renewal" : "New"}</small></td><td>{r.category === "licence" ? label(r.licenceClass) : label(r.category)}</td><td>{r.unitName}</td>
        <td>{fmtMoney(r.amount, r.currency)}</td><td><Badge v={r.stage} /></td>
        <td><Badge v={r.evaluationStatus} /> <small>{r.evaluationDate ? fmtDate(r.evaluationDate) : ""} · licence {r.licenceStatus}</small></td>
        <td>{r.stage === "uploaded" && r.reviewDue ? <span className={d! <= 5 ? "bad" : ""}>{fmtDate(r.reviewDue)} <small>({d}d)</small></span> : "—"}</td>
        <td><button className="btn" onClick={() => setOpen(r.id)}>Open</button></td></tr>; })}</tbody></table></div>}
    {add && <RequestDialog renewId={renewId} onClose={(d) => { setAdd(false); if (renewId) { const n = new URLSearchParams(sp); n.delete("renew"); setSp(n, { replace: true }); } if (d) void load(); }} />}
    {open && <Detail id={open} onClose={() => { setOpen(null); void load(); }} />}
  </>);
}

function RequestDialog({ onClose, renewId }: { onClose: (done: boolean) => void; renewId?: string | null }) {
  const { toast } = useApp(); const [units, setUnits] = useState<any[]>([]); const [cats, setCats] = useState<string[]>(["licence"]); const [existing, setExisting] = useState<any[]>([]);
  const [f, setF] = useState<any>({ orgUnitId: "", category: "licence", licenceClass: "regulatory", kind: renewId ? "renewal" : "new", title: "", authority: "", licenceNumber: "", amount: "", currency: "NGN", reason: "", assetId: renewId ?? "", evaluationDate: "", holderType: "organisation", holderName: "", holderStaffNo: "" });
  useEffect(() => { api<any[]>("/org").then((o) => setUnits(o.filter((u) => ["site", "facility", "unit", "department", "business_unit"].includes(u.type) || !["global", "country"].includes(u.type)))).catch(() => {});
    api<any[]>("/categories").then((c) => setCats(c.map((x) => x.id).filter((id) => ["licence", "rent", "drivers_licence"].includes(id)))).catch(() => {}); }, []);
  useEffect(() => { if (f.kind === "renewal") api<any>(`/assets?category=${f.category}&limit=300`).then((r) => setExisting(r.rows ?? [])).catch(() => {}); }, [f.kind, f.category]);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const submit = async (e: React.FormEvent) => { e.preventDefault();
    try { await api("/licences", { method: "POST", body: { ...f, amount: Number(f.amount), assetId: f.kind === "renewal" ? f.assetId : undefined, evaluationDate: f.evaluationDate || undefined, authority: f.authority || undefined, licenceNumber: f.licenceNumber || undefined, holderName: f.holderType === "individual" ? f.holderName : undefined, holderStaffNo: f.holderType === "individual" ? f.holderStaffNo || undefined : undefined } }); toast("Request sent for approval."); onClose(true); } catch (x: any) { toast(x.message, "err"); } };
  return <Modal title="Request a licence" onClose={() => onClose(false)}>
    <form className="form" onSubmit={submit}>
      <div className="grid2"><Field label="Kind *"><select value={f.category} onChange={(e) => set("category", e.target.value)}>{cats.map((c) => <option key={c} value={c}>{c === "licence" ? "Licence or permit" : c === "rent" ? "Rent or lease agreement" : "Driver's licence"}</option>)}</select></Field>
        <Field label="New or renewal *"><select value={f.kind} onChange={(e) => set("kind", e.target.value)}><option value="new">New</option><option value="renewal">Renewal</option></select></Field></div>
      {f.category === "licence" && <Field label="Licence type *"><select value={f.licenceClass} onChange={(e) => set("licenceClass", e.target.value)}>{CLASSES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>}
      {f.kind === "renewal" && <Field label="Licence being renewed *"><select required value={f.assetId} onChange={(e) => { const a = existing.find((x) => x.id === e.target.value); setF((p: any) => ({ ...p, assetId: e.target.value, orgUnitId: a?.orgUnitId ?? p.orgUnitId, title: p.title || (a ? `${a.name} renewal` : "") })); }}><option value="">Choose…</option>{existing.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.assetNo})</option>)}</select></Field>}
      {f.category !== "rent" && <Field label="Who holds it *" hint="Some licences and certifications are written for one person, such as a driver's licence or a professional certificate"><select value={f.holderType} onChange={(e) => set("holderType", e.target.value)}><option value="organisation">The organisation</option><option value="individual">An individual</option></select></Field>}
      {f.holderType === "individual" && f.category !== "rent" && <div className="grid2"><Field label="Holder's name *"><input required value={f.holderName} onChange={(e) => set("holderName", e.target.value)} /></Field><Field label="Staff or ID number"><input value={f.holderStaffNo} onChange={(e) => set("holderStaffNo", e.target.value)} /></Field></div>}
      <Field label="Title *"><input required minLength={3} value={f.title} onChange={(e) => set("title", e.target.value)} placeholder="For example: Crane operation licence" /></Field>
      <div className="grid2"><Field label="Where it applies *"><select required value={f.orgUnitId} onChange={(e) => set("orgUnitId", e.target.value)}><option value="">Choose…</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label={f.category === "rent" ? "Landlord or lessor" : f.category === "drivers_licence" ? "Holder" : "Issuing authority"}><input value={f.authority} onChange={(e) => set("authority", e.target.value)} /></Field></div>
      <div className="grid2"><Field label="Cost *" hint="Amount you expect to pay"><input required type="number" min="0" step="any" value={f.amount} onChange={(e) => set("amount", e.target.value)} /></Field>
        <Field label="Currency"><input maxLength={3} value={f.currency} onChange={(e) => set("currency", e.target.value.toUpperCase())} /></Field></div>
      <div className="grid2"><Field label="Licence number" hint="If you already have one"><input value={f.licenceNumber} onChange={(e) => set("licenceNumber", e.target.value)} /></Field>
        <Field label="Evaluation date"><input type="date" value={f.evaluationDate} onChange={(e) => set("evaluationDate", e.target.value)} /></Field></div>
      <Field label="Reason *"><textarea required minLength={3} rows={3} value={f.reason} onChange={(e) => set("reason", e.target.value)} /></Field>
      <p className="muted">Someone other than you must approve before you upload the licence copy.</p>
      <div className="row"><button type="button" className="btn" onClick={() => onClose(false)}>Cancel</button><button className="btn primary">Send for approval</button></div>
    </form></Modal>;
}

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const { toast } = useApp(); const [r, setR] = useState<any>(null); const [note, setNote] = useState(""); const [amount, setAmount] = useState(""); const [ev, setEv] = useState({ date: "", status: "not_scheduled" });
  const [up, setUp] = useState<any>({ file: null, number: "", issue: "", expiry: "" }); const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<any>(`/licences/${id}`).then((x) => { setR(x); setEv({ date: x.evaluationDate ?? "", status: x.evaluationStatus }); setAmount(String(x.amount)); setUp((p: any) => ({ ...p, number: p.number || (x.licenceNumber ?? "") })); }).catch((e) => toast(e.message, "err")), [id, toast]);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<any>, ok: string) => { setBusy(true); try { await fn(); toast(ok); setNote(""); await load(); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(false); } };
  if (!r) return <Modal title="Licence" onClose={onClose}><p className="muted">Loading…</p></Modal>;
  const post = (p: string, body?: any, method = "POST") => api(`/licences/${id}/${p}`, { method, body });
  const left = dayLeft(r.reviewDue);
  const steps = [["Requested", true], ["Approved", ["approved", "uploaded", "completed"].includes(r.stage) || r.reviewState === "reupload"], ["Uploaded", !!r.uploadedAt], ["Reviewed", r.stage === "completed"]] as [string, boolean][];
  return <Modal title={r.title} onClose={onClose}>
    <div className="steps" aria-label="Progress">{steps.map(([s, on], i) => <span key={s} className={on ? "on" : ""}><i>{i + 1}</i>{s}</span>)}</div>
    <div className="grid2 kv"><div><small>Asset</small><b>{r.assetNo ?? "—"}</b></div><div><small>Kind</small><b>{r.kind === "renewal" ? "Renewal" : "New"} · {r.category === "licence" ? label(r.licenceClass) : label(r.category)}</b></div>
      <div><small>Cost</small><b>{fmtMoney(r.amount, r.currency)}</b></div><div><small>Stage</small><Badge v={r.stage} />{r.reviewState && <> <Badge v={r.reviewState} /></>}</div>
      <div><small>Requested by</small><b>{r.requestedBy}</b></div><div><small>Where</small><b>{r.unitName}</b></div>
      <div><small>Evaluation</small><b><Badge v={r.evaluationStatus} /> {r.evaluationDate ? fmtDate(r.evaluationDate) : ""}</b></div><div><small>Licence status</small><Badge v={r.licenceStatus} /></div>
      {r.expiryDate && <div><small>Expires</small><b>{fmtDate(r.expiryDate)}</b></div>}{r.stage === "uploaded" && r.reviewDue && <div><small>Accepted automatically on</small><b>{fmtDate(r.reviewDue)} ({left} days)</b></div>}</div>
    <p className="muted">{r.reason}</p>{r.decisionComment && <p><b>Decision:</b> {r.decisionComment}</p>}{r.reviewNote && <p><b>Review note:</b> {r.reviewNote}</p>}

    {r.stage === "requested" && r.me.canDecide && <div className="panel"><h4>Decide</h4>
      <Field label="Approved cost" hint="Change it if the approved amount differs"><input type="number" min="0" step="any" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label="Comment" hint="Required when you reject"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="row"><button className="btn primary" disabled={busy} onClick={() => run(() => post("decision", { decision: "approve", comment: note || undefined, amount: Number(amount) }), "Approved.")}>Approve</button>
        <button className="btn danger" disabled={busy} onClick={() => run(() => post("decision", { decision: "reject", comment: note }), "Rejected.")}>Reject</button></div></div>}
    {r.stage === "requested" && !r.me.canDecide && <p className="muted">Waiting for an approver. You cannot approve a request you raised.</p>}
    {["approved", "uploaded", "completed"].includes(r.stage) && <div className="panel"><h4>Evaluation</h4><div className="grid2">
      <Field label="Evaluation date"><input type="date" value={ev.date} onChange={(e) => setEv({ ...ev, date: e.target.value })} /></Field>
      <Field label="Evaluation status" hint="Passed makes the licence Completed. Anything else leaves it Pending."><select value={ev.status} onChange={(e) => setEv({ ...ev, status: e.target.value })}>{EVAL.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select></Field></div>
      <button className="btn" disabled={busy} onClick={() => run(() => post("evaluation", { evaluationDate: ev.date || null, evaluationStatus: ev.status }, "PUT"), "Evaluation saved.")}>Save evaluation</button></div>}
    {(r.stage === "approved") && <div className="panel"><h4>Upload the licence copy</h4>
      <div className="grid2"><Field label="File *" hint="PDF, PNG or JPG, up to 10 MB"><input type="file" accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setUp({ ...up, file: e.target.files?.[0] ?? null })} /></Field>
        <Field label="Licence number *"><input value={up.number} onChange={(e) => setUp({ ...up, number: e.target.value })} /></Field>
        <Field label="Issue date"><input type="date" value={up.issue} onChange={(e) => setUp({ ...up, issue: e.target.value })} /></Field><Field label="Expiry date *"><input type="date" value={up.expiry} onChange={(e) => setUp({ ...up, expiry: e.target.value })} /></Field></div>
      <p className="muted">An approver reviews the copy. If nobody does within 30 days, the system accepts it.</p>
      <button className="btn primary" disabled={busy || !up.file || !up.number || !up.expiry} onClick={() => run(async () => { const bad = checkFile(up.file); if (bad) throw new Error(bad); const f = await upload<any>(`/assets/${r.assetId}/upload?purpose=evidence`, up.file); await post("upload", { fileId: f.fileId, licenceNumber: up.number, issueDate: up.issue || null, expiryDate: up.expiry }); setUp({ file: null, number: "", issue: "", expiry: "" }); }, "Uploaded. An approver has been told.")}>Upload for review</button></div>}
    {r.stage === "uploaded" && r.me.canReview && <div className="panel"><h4>Review the uploaded copy</h4>
      {r.fileId && <p><a className="btn" href={`/api/files/${r.fileId}`} onClick={async (e) => { e.preventDefault(); try { const { download } = await import("../api"); await download(`/files/${r.fileId}`, "licence"); } catch (x: any) { toast(x.message, "err"); } }}>Download the copy</a></p>}
      <Field label="Note" hint="Required when you send it back"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="row"><button className="btn primary" disabled={busy} onClick={() => run(() => post("review", { decision: "accept", note: note || undefined }), "Accepted. The licence is complete.")}>Accept the copy</button>
        <button className="btn danger" disabled={busy} onClick={() => run(() => post("review", { decision: "reject", note }), "Sent back for a new upload.")}>Ask for a new upload</button></div></div>}
    {r.stage === "uploaded" && !r.me.canReview && <p className="muted">Waiting for review. Approvers are reminded every day, and the system accepts the copy on {fmtDate(r.reviewDue)} if nobody has.</p>}
    {r.me.canRequestReview && <div className="panel"><h4>Administrator</h4><Field label="Reason" hint="Tell people what you need"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="row"><button className="btn" disabled={busy || note.length < 3} onClick={() => run(() => post("reopen", { action: "review", note }), "A new review has been requested.")}>Ask for a new review</button>
        <button className="btn" disabled={busy || note.length < 3} onClick={() => run(() => post("reopen", { action: "reupload", note }), "A new upload has been requested.")}>Ask for a new upload</button></div></div>}
    {r.stage === "requested" && <button className="btn" disabled={busy} onClick={() => run(() => post("cancel"), "Request cancelled.")}>Cancel this request</button>}
    <h4>History</h4><ol className="timeline">{r.events.map((e: any, i: number) => <li key={i}><b>{label(e.event)}</b> <small>{e.by ?? "System"} · {new Date(e.at).toLocaleString()}</small>{e.note && <div>{e.note}</div>}</li>)}</ol>
  </Modal>;
}
