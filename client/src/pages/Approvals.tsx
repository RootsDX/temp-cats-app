import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import Tabs from "../components/Tabs";
import { SECTIONS } from "../nav";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, fmtDate } from "../ui";

export default function Approvals() {
  const { toast } = useApp(); const [sp] = useSearchParams(); const type = sp.get("type") ?? "all"; const [d, setD] = useState<any>(null); const [err, setErr] = useState(""); const [q, setQ] = useState("");
  const load = useCallback(() => api<any>("/approvals").then(setD).catch((e) => setErr(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  const run = async (fn: () => Promise<any>) => { try { await fn(); toast("Decision recorded."); await load(); } catch (e: any) { toast(e.message, "err"); } };
  const reject = () => { const c = prompt("Reason for rejection?"); return c ?? null; };
  if (err) return <div className="banner bad">{err}</div>; if (!d) return <p>Loading…</p>;
  const hit = (o: any) => !q.trim() || Object.values(o).some((v) => typeof v === "string" && v.toLowerCase().includes(q.trim().toLowerCase()));
  const A = d.assets.filter(hit), R = d.requests.filter(hit), T = d.transfers.filter(hit);
  const none = !A.length && !R.length && !T.length;
  return (
    <>
      <h2>Approvals</h2>
      <Tabs label="Approval types" tabs={SECTIONS.find((x) => x.id === "approvals")!.leaves} counts={{ "/approvals": d.assets.length + d.requests.length + d.transfers.length, "/approvals?type=assets": d.assets.length, "/approvals?type=retirements": d.requests.length, "/approvals?type=transfers": d.transfers.length }} />
      <div className="toolbar"><div className="grow"><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by asset, number, unit, requester or reason…" aria-label="Search approvals" /></div>{q && <button className="link" onClick={() => setQ("")}>Clear</button>}</div>
      {none && <Empty>{q ? "No approvals match your search." : "Nothing is waiting for your approval."}</Empty>}
      {!none && (type === "assets" ? !A.length : type === "retirements" ? !R.length : type === "transfers" ? !T.length : false) && <Empty>Nothing of this type is waiting for you.</Empty>}
      {(type === "all" || type === "assets") && A.length > 0 && <Card title="Assets awaiting review"><table><tbody>{A.map((a: any) => <tr key={a.id}><td><Link to={`/assets/${a.id}`}>{a.name}</Link><small>{a.assetNo} · {a.orgUnitName}</small></td><td><Badge v={a.risk} /></td><td className="row">
        {a.canDecide ? <><button className="btn primary" onClick={() => run(() => api(`/assets/${a.id}/transition`, { method: "POST", body: { action: "approve" } }))}>Approve</button>
          <button className="btn" onClick={() => { const r = reject(); if (r) void run(() => api(`/assets/${a.id}/transition`, { method: "POST", body: { action: "reject", reason: r } })); }}>Reject</button></> : <span className="muted">You submitted this; another approver must decide.</span>}</td></tr>)}</tbody></table></Card>}
      {(type === "all" || type === "retirements") && R.length > 0 && <Card title="Retirement and suspension requests"><table><tbody>{R.map((r: any) => <tr key={r.id}><td><Link to={`/assets/${r.assetId}`}>{r.assetName}</Link><small>{r.assetNo} · requested by {r.requestedByName} on {fmtDate(r.createdAt)}</small></td><td>{r.reason}</td><td className="row">
        {r.canDecide ? <><button className="btn danger" onClick={() => run(() => api(`/approvals/requests/${r.id}`, { method: "POST", body: { decision: "approve" } }))}>Approve retirement</button>
          <button className="btn" onClick={() => { const c = reject(); if (c) void run(() => api(`/approvals/requests/${r.id}`, { method: "POST", body: { decision: "reject", comment: c } })); }}>Reject</button></> : <span className="muted">Your request</span>}</td></tr>)}</tbody></table></Card>}
      {(type === "all" || type === "transfers") && T.length > 0 && <Card title="Transfer requests"><table><tbody>{T.map((t: any) => <tr key={t.id}><td><Link to={`/assets/${t.assetId}`}>{t.assetName}</Link><small>{t.assetNo}</small></td><td>{t.fromUnit} → {t.toUnit}</td><td>{t.reason}</td><td className="row">
        {t.canDecide ? <><button className="btn primary" onClick={() => run(() => api(`/transfers/${t.id}/decision`, { method: "POST", body: { decision: "approve" } }))}>Approve</button>
          <button className="btn" onClick={() => { const c = reject(); if (c) void run(() => api(`/transfers/${t.id}/decision`, { method: "POST", body: { decision: "reject", comment: c } })); }}>Reject</button></> : <span className="muted">Your request</span>}</td></tr>)}</tbody></table></Card>}
    </>
  );
}
