import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, fmtDate } from "../ui";

/** Exemptions, renewal, movement flag and legal hold for one asset (FRD CMP exemptions, renewal, hold, movement). */
export default function ComplianceExtras({ a, obligations, reload }: { a: any; obligations: any[]; reload: () => void }) {
  const { can, toast, online } = useApp();
  const [ex, setEx] = useState<any[]>([]); const [rn, setRn] = useState<any[]>([]);
  const [form, setForm] = useState<"" | "exempt" | "renew">(""); const [f, setF] = useState<any>({});
  const load = useCallback(() => { if (!online) return; api<any[]>(`/assets/${a.id}/exemptions`).then(setEx).catch(() => {}); api<any[]>(`/assets/${a.id}/renewals`).then(setRn).catch(() => {}); }, [a.id, online]);
  useEffect(() => { load(); }, [load]);
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); setForm(""); setF({}); load(); reload(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <>
      {a.legalHold && <div className="banner bad"><b>Legal hold.</b> {a.legalHoldReason}. This asset cannot be archived and its files cannot be deleted.</div>}
      <Card title="Exemptions" actions={can("exception.manage") && online && <button className="btn" onClick={() => { setForm(form === "exempt" ? "" : "exempt"); setF({}); }}>Request exemption</button>}>
        {form === "exempt" && <form className="form inline" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/assets/${a.id}/exemptions`, { method: "POST", body: { obligationId: f.obligationId, rationale: f.rationale, reviewDate: f.reviewDate } }), "Exemption requested; a different approver must decide."); }}>
          <Field label="Obligation"><select required value={f.obligationId ?? ""} onChange={(e) => setF({ ...f, obligationId: e.target.value })}><option value="">Choose…</option>{obligations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
          <Field label="Reason" hint="At least 20 characters"><input required minLength={20} value={f.rationale ?? ""} onChange={(e) => setF({ ...f, rationale: e.target.value })} /></Field>
          <Field label="Review date" hint="The exemption ends on this date"><input type="date" required value={f.reviewDate ?? ""} onChange={(e) => setF({ ...f, reviewDate: e.target.value })} /></Field><button className="btn primary">Submit</button></form>}
        {ex.length === 0 ? <Empty>No exemptions.</Empty> : <table><thead><tr><th>Obligation</th><th>Reason</th><th>Until</th><th>Status</th><th /></tr></thead><tbody>{ex.map((x) => <tr key={x.id}><td>{x.obligation}<small>Requested by {x.requestedBy}{x.approvedBy ? ` · decided by ${x.approvedBy}` : ""}</small></td><td>{x.rationale}</td><td>{fmtDate(x.reviewDate)}</td><td><Badge v={x.status} /></td>
          <td className="row">{x.status === "pending" && can("asset.approve") && <><button className="btn" onClick={() => run(() => api(`/exemptions/${x.id}/decision`, { method: "POST", body: { decision: "approve" } }), "Exemption approved.")}>Approve</button><button className="btn" onClick={() => { const comment = prompt("Reason for rejecting?"); if (comment) void run(() => api(`/exemptions/${x.id}/decision`, { method: "POST", body: { decision: "reject", comment } }), "Exemption rejected."); }}>Reject</button></>}</td></tr>)}</tbody></table>}
      </Card>
      <Card title="Renewal" actions={can("asset.edit") && online && a.expiryDate && <button className="btn" onClick={() => { setForm(form === "renew" ? "" : "renew"); setF({}); }}>Record renewal</button>}>
        {form === "renew" && <form className="form inline" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/assets/${a.id}/renew`, { method: "POST", body: { newExpiry: f.newExpiry, reference: f.reference || undefined, notes: f.notes || undefined } }), "Renewal recorded."); }}>
          <Field label="New expiry date" hint={`Current: ${a.expiryDate ? fmtDate(a.expiryDate) : "none"}`}><input type="date" required value={f.newExpiry ?? ""} onChange={(e) => setF({ ...f, newExpiry: e.target.value })} /></Field>
          <Field label="Certificate or licence ref"><input value={f.reference ?? ""} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field><Field label="Notes"><input value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field><button className="btn primary">Save</button></form>}
        {rn.length === 0 ? <Empty>No renewals recorded.</Empty> : <table><thead><tr><th>Date</th><th>From</th><th>To</th><th>Ref</th><th>By</th></tr></thead><tbody>{rn.map((r, i) => <tr key={i}><td>{fmtDate(r.at)}</td><td>{r.previousExpiry ? fmtDate(r.previousExpiry) : "—"}</td><td>{fmtDate(r.newExpiry)}</td><td>{r.reference ?? "—"}</td><td>{r.by}</td></tr>)}</tbody></table>}
      </Card>
      <Card title="Controls">
        <div className="row">
          {online && <button className="btn" onClick={() => { const note = prompt("What did you see? (for example, not at its registered location)"); if (note) void run(() => api(`/assets/${a.id}/flag-movement`, { method: "POST", body: { note } }), "Reported. A high-severity exception was opened and the owner alerted."); }}>Flag suspected unauthorised movement</button>}
          {can("config.manage") && online && (a.legalHold
            ? <button className="btn" onClick={() => { const reason = prompt("Reason for releasing the hold?"); if (reason) void run(() => api(`/assets/${a.id}/legal-hold`, { method: "POST", body: { hold: false, reason } }), "Hold released."); }}>Release legal hold</button>
            : <button className="btn" onClick={() => { const reason = prompt("Reason for the legal hold?"); if (reason) void run(() => api(`/assets/${a.id}/legal-hold`, { method: "POST", body: { hold: true, reason } }), "Legal hold applied."); }}>Place legal hold</button>)}
        </div>
      </Card>
    </>
  );
}
