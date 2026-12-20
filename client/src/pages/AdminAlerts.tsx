import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, label } from "../ui";

export default function AdminAlerts() {
  const { toast } = useApp(); const [s, setS] = useState<any>(null); const [prov, setProv] = useState<any>({}); const [th, setTh] = useState(""); const [out, setOut] = useState<any[]>([]); const [state, setState] = useState("");
  const load = useCallback(async () => { const r = await api<any>("/admin/alert-settings"); setS(r.settings); setProv(r.providers); setTh(r.settings.thresholds.join(", ")); setOut(await api<any[]>("/admin/outbox" + (state ? `?state=${state}` : ""))); }, [state]);
  useEffect(() => { void load().catch((e) => toast(e.message, "err")); }, [load, toast]);
  if (!s) return <p>Loading…</p>;
  const save = async () => { try { const thresholds = th.split(/[ ,]+/).filter(Boolean).map(Number); if (thresholds.some((n) => !Number.isInteger(n))) return toast("Thresholds must be whole numbers of days.", "err"); setS(await api("/admin/alert-settings", { method: "PUT", body: { ...s, thresholds } })); toast("Alert rules saved."); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <>
      <h2>Alert rules and delivery</h2>
      <div className="grid2">
        <Card title="Expiry and escalation rules"><div className="form">
          <Field label="Expiry alerts at (days before expiry)" hint="Comma-separated; 0 = expiry date, 1 = 24 hours. Default 90, 60, 30, 15, 10, 3, 1, 0"><input value={th} onChange={(e) => setTh(e.target.value)} /></Field>
          <Field label="First escalation after (days unacknowledged)"><input type="number" min={1} max={60} value={s.escalateAfterDays[0]} onChange={(e) => setS({ ...s, escalateAfterDays: [Number(e.target.value), s.escalateAfterDays[1]] })} /></Field>
          <Field label="Second escalation after (days)"><input type="number" min={1} max={60} value={s.escalateAfterDays[1]} onChange={(e) => setS({ ...s, escalateAfterDays: [s.escalateAfterDays[0], Number(e.target.value)] })} /></Field>
          <Field label="Create maintenance work orders this many days ahead"><input type="number" min={0} max={60} value={s.maintenanceLeadDays} onChange={(e) => setS({ ...s, maintenanceLeadDays: Number(e.target.value) })} /></Field></div>
          <p className="muted">Changes apply from the next hourly scan. Alerts already raised are not recalculated.</p></Card>
        <Card title="Delivery channels">
          <label className="check"><input type="checkbox" checked={s.emailEnabled} onChange={(e) => setS({ ...s, emailEnabled: e.target.checked })} /> Send alerts by email</label>
          <p className="muted">{prov.email ? "Email provider connected (SMTP)." : <b className="txt-warn">No SMTP provider is configured, so emails are only logged. Set SMTP_URL on the server.</b>}</p>
          <label className="check"><input type="checkbox" checked={s.smsEnabled} onChange={(e) => setS({ ...s, smsEnabled: e.target.checked })} /> Send alerts by SMS</label>
          <p className="muted">{prov.sms ? "SMS gateway connected." : <b className="txt-warn">No SMS gateway is configured, so SMS is only logged. Set SMS_WEBHOOK_URL on the server.</b>}</p>
          <p className="muted">Each user can also opt out of a channel under My notifications. In-app alerts are always created.</p>
          <div className="row"><button className="btn primary" onClick={save}>Save rules</button><button className="btn" onClick={async () => { try { const r = await api<any>("/admin/outbox/test", { method: "POST" }); toast(r.logged ? "Test message logged (no provider)." : r.sent ? "Test email sent to you." : "Test queued."); await load(); } catch (e: any) { toast(e.message, "err"); } }}>Send test email to me</button></div></Card>
      </div>
      <Card title="Delivery queue" actions={<><select value={state} onChange={(e) => setState(e.target.value)} aria-label="State"><option value="">All</option>{["pending", "sent", "logged", "failed"].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select><button className="btn" onClick={async () => { await api("/admin/outbox/dispatch", { method: "POST" }); await load(); }}>Send pending now</button></>}>
        {out.length === 0 ? <Empty>No messages.</Empty> : <div className="tablewrap"><table><thead><tr><th>When</th><th>Channel</th><th>To</th><th>Subject</th><th>State</th><th /></tr></thead><tbody>{out.map((o) => <tr key={o.id}><td>{new Date(o.createdAt).toLocaleString()}</td><td>{o.channel}</td><td>{o.to}</td><td>{o.subject}{o.error && <small>{o.error}</small>}</td><td><Badge v={o.state === "logged" ? "pending" : o.state === "sent" ? "verified" : o.state === "failed" ? "failed" : "pending"} /> <small style={{ display: "inline" }}>{o.state} · {o.attempts} tries</small></td>
          <td>{["failed", "logged"].includes(o.state) && <button className="link" onClick={async () => { try { await api(`/admin/outbox/${o.id}/retry`, { method: "POST" }); await load(); } catch (e: any) { toast(e.message, "err"); } }}>Retry</button>}</td></tr>)}</tbody></table></div>}
        <p className="muted">Failed sends retry after 1, 2, 4 and 8 minutes, then stop. A failed email or SMS never affects the in-app alert.</p></Card>
    </>
  );
}
