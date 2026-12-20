import { useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Field } from "../ui";

export default function MyNotifications() {
  const { toast } = useApp(); const [p, setP] = useState<any>(null);
  useEffect(() => { api<any>("/me/notifications").then(setP).catch((e) => toast(e.message, "err")); }, [toast]);
  if (!p) return <p>Loading…</p>;
  return (<>
    <h2>My notifications</h2>
    <Card title="How should CATS reach you?"><form className="form" onSubmit={async (e) => { e.preventDefault(); try { setP({ ...p, ...(await api<any>("/me/notifications", { method: "PUT", body: { emailEnabled: p.emailEnabled, smsEnabled: p.smsEnabled, digest: !!p.digest, phone: p.phone || null } })) }); toast("Preferences saved."); } catch (x: any) { toast(x.message, "err"); } }}>
      <label className="check"><input type="checkbox" checked={p.emailEnabled} onChange={(e) => setP({ ...p, emailEnabled: e.target.checked })} /> Email me about alerts</label>
      <label className="check"><input type="checkbox" checked={p.smsEnabled} onChange={(e) => setP({ ...p, smsEnabled: e.target.checked })} /> Text me about alerts</label>
      <label className="check"><input type="checkbox" checked={!!p.digest} onChange={(e) => setP({ ...p, digest: e.target.checked })} /> Send my routine alerts as one daily email (critical alerts still arrive straight away)</label>
      <Field label="Mobile number" hint="International format, e.g. +234 801 234 5678"><input value={p.phone ?? ""} onChange={(e) => setP({ ...p, phone: e.target.value })} /></Field>
      <div><button className="btn primary">Save</button></div></form>
      <p className="muted">You will always see alerts inside CATS. {!p.providers?.sms && "SMS is not connected on this server yet, so texts are only logged."}</p></Card></>);
}
