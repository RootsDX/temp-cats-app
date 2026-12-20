import OAuthClients from "./OAuthClients";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Field, fmtDate, label } from "../ui";

import FusionCard from "./FusionCard";

const ROLES: Record<string, string> = { global_admin: "Global Company Admin", country_admin: "Country Admin", dept_admin: "Department Admin", custodian: "Asset Custodian", compliance: "Compliance / HSE Officer", approver: "Approver", auditor: "Auditor" };

export default function AdminIntegrations() {
  const { toast } = useApp(); const [sec, setSec] = useState<any>(null); const [keys, setKeys] = useState<any[]>([]); const [hooks, setHooks] = useState<any[]>([]); const [dels, setDels] = useState<any[]>([]); const [org, setOrg] = useState<any[]>([]);
  const [k, setK] = useState<any>({ name: "", scopeUnitId: "", expiresAt: "", kind: "read", defaultRole: "custodian" }); const [w, setW] = useState({ name: "", url: "", events: "asset., alert., transfer." }); const [secret, setSecret] = useState<{ title: string; value: string } | null>(null);
  const load = useCallback(() => { api<any>("/admin/security").then(setSec).catch(() => {}); api<any[]>("/admin/api-keys").then(setKeys).catch(() => {}); api<any[]>("/admin/webhooks").then(setHooks).catch(() => {}); api<any[]>("/admin/webhooks/deliveries").then(setDels).catch(() => {}); api<any[]>("/org").then(setOrg).catch(() => {}); }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (fn: () => Promise<any>, ok?: string) => { try { const r = await fn(); if (ok) toast(ok); load(); return r; } catch (e: any) { toast(e.message, "err"); } };
  if (!sec) return <p>Loading…</p>;
  return (
    <>
      <h2>Security and integrations</h2>
      {secret && <div className="banner warn"><b>{secret.title}</b><pre>{secret.value}</pre>Copy it now. It cannot be shown again. <button className="link" onClick={() => setSecret(null)}>Done</button></div>}
      <Card title="Sign-in security">
        <label><input type="checkbox" checked={sec.policy.mfaRequiredForAdmins} onChange={(e) => act(() => api("/admin/security", { method: "PUT", body: { mfaRequiredForAdmins: e.target.checked } }), "Policy saved.")} /> Require two-factor sign-in for administrators (Global, Country and Department admins)</label>
        <p className="muted">You must have your own two-factor sign-in on before you can switch this on. Anyone affected is asked to set it up at their next request.</p>
        <fieldset className="row" style={{ border: 0, padding: 0 }}><legend className="muted">Also require two-factor sign-in for these roles</legend>
          {Object.entries(ROLES).filter(([k]) => !["global_admin", "country_admin", "dept_admin"].includes(k)).map(([k, v]) => <label key={k}><input type="checkbox" checked={sec.policy.mfaRequiredRoles.includes(k)} onChange={(e) => act(() => api("/admin/security", { method: "PUT", body: { mfaRequiredForAdmins: sec.policy.mfaRequiredForAdmins, mfaRequiredRoles: e.target.checked ? [...sec.policy.mfaRequiredRoles, k] : sec.policy.mfaRequiredRoles.filter((x: string) => x !== k) } }), "Policy saved.")} /> {v}</label>)}</fieldset>
        <div className="row">
          {([["sessionHours", "Session lasts (hours)", 1, 72], ["idleMinutes", "Sign out after idle (minutes, 0 = never)", 0, 480], ["maxSessions", "Devices signed in at once (0 = no limit)", 0, 10]] as const).map(([key, lab, min, max]) =>
            <label key={key}>{lab} <input type="number" min={min} max={max} defaultValue={sec.policy[key]} style={{ width: 70 }} onBlur={(e) => { const n = Number(e.target.value); if (n !== sec.policy[key] && n >= min && n <= max) act(() => api("/admin/security", { method: "PUT", body: { mfaRequiredForAdmins: sec.policy.mfaRequiredForAdmins, [key]: n } }), "Policy saved."); }} /></label>)}
        </div>
        <table><tbody>
          <tr><td>Single sign-on (OIDC)</td><td>{sec.sso ? "Configured" : "Not configured: set OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET"}</td></tr>
          <tr><td>Single sign-on (SAML)</td><td>{sec.saml ? "Configured. Metadata: /api/auth/saml/metadata" : "Not configured: set SAML_ENTRY_POINT and SAML_IDP_CERT (docs/SAML.md)"}</td></tr>
          <tr><td>Email for links and alerts</td><td>{sec.smtp ? "SMTP configured" : "Not configured: messages are only logged, so invitation links will not reach people"}</td></tr>
          <tr><td>Public web address</td><td>{sec.publicUrl ?? "Not set: set PUBLIC_URL so emailed links point to this site"}</td></tr>
          <tr><td>Folder import</td><td>{sec.folderImport ? `Watching ${sec.folderImport.dir} every 5 minutes, importing as ${sec.folderImport.as} (${sec.folderImport.policy === "all_or_nothing" ? "all or nothing" : "skip invalid rows"})` : "Off: set IMPORT_DIR and IMPORT_AS to turn it on"}</td></tr>
          <tr><td>Virus scanning</td><td>{sec.scanner.clamav ? `ClamAV on${sec.scanner.failOpen ? " (fails open)" : " (fails closed)"}` : "Built-in test-signature check only: set CLAMD_HOST to use ClamAV"}</td></tr></tbody></table>
      </Card>
      <Card title="API keys">
        <p className="muted">A key works inside one unit and everything below it, and can be revoked at any time. Choose what it may do: <b>Read data</b> for reporting and ERP feeds, <b>Send assets and chemicals</b> for IoT platforms and other systems that populate CATS, or <b>Sync users</b> for HR, ERP or a directory such as Active Directory or Entra ID. Send it in an <code>X-API-Key</code> header.</p>
        <form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await api<any>("/admin/api-keys", { method: "POST", body: { name: k.name, scopeUnitId: k.scopeUnitId, kind: k.kind ?? "read", defaultRole: k.kind === "directory" ? k.defaultRole ?? "custodian" : undefined, expiresAt: k.expiresAt || null } }); setSecret({ title: "New API key", value: r.key }); setK({ ...k, name: "" }); }); }}>
          <Field label="Name"><input required minLength={3} value={k.name} onChange={(e) => setK({ ...k, name: e.target.value })} placeholder="e.g. ERP nightly feed" /></Field>
          <Field label="What it does"><select value={k.kind ?? "read"} onChange={(e) => setK({ ...k, kind: e.target.value })}><option value="read">Read data</option><option value="ingest">Send assets and chemicals</option><option value="directory">Sync users</option></select></Field>
          {k.kind === "directory" && <Field label="Default role" hint="Given to people who arrive without one"><select value={k.defaultRole ?? "custodian"} onChange={(e) => setK({ ...k, defaultRole: e.target.value })}>{["custodian", "viewer", "auditor", "compliance", "approver", "dept_admin"].map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></Field>}
          <Field label="Works in"><select required value={k.scopeUnitId} onChange={(e) => setK({ ...k, scopeUnitId: e.target.value })}><option value="">Choose a unit…</option>{org.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
          <Field label="Expires (optional)"><input type="date" value={k.expiresAt} onChange={(e) => setK({ ...k, expiresAt: e.target.value })} /></Field><button className="btn primary">Create key</button></form>
        {keys.length > 0 && <table><thead><tr><th>Name</th><th>Does</th><th>Key</th><th>Unit</th><th>Last used</th><th /></tr></thead><tbody>{keys.map((x) => <tr key={x.id}><td>{x.name}</td><td>{x.kind === "ingest" ? "Sends assets" : x.kind === "directory" ? "Syncs users" : "Reads"}</td><td><code>{x.keyHint}</code></td><td>{x.scopeName}</td><td>{x.lastUsedAt ? new Date(x.lastUsedAt).toLocaleString() : "never"}{x.expiresAt ? ` · expires ${fmtDate(x.expiresAt)}` : ""}</td>
          <td>{x.active ? <button className="btn danger" onClick={() => confirm(`Revoke "${x.name}"? Anything using it stops working immediately.`) && act(() => api(`/admin/api-keys/${x.id}`, { method: "DELETE" }), "Key revoked.")}>Revoke</button> : <Badge v="deactivated" />}</td></tr>)}</tbody></table>}
      </Card>
      <ConnectCard />
      <OAuthClients org={org} />
      <Card title="Webhooks">
        <p className="muted">CATS posts a signed JSON message to your address when something happens to assets, transfers, alerts and similar records. Failed messages are retried for about 30 minutes. Verify the <code>X-CATS-Signature</code> header (HMAC-SHA256 of the body with your secret).</p>
        <form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await api<any>("/admin/webhooks", { method: "POST", body: { name: w.name, url: w.url, events: w.events.split(",").map((s) => s.trim()).filter(Boolean) } }); setSecret({ title: "Webhook signing secret", value: r.secret }); setW({ ...w, name: "", url: "" }); }); }}>
          <Field label="Name"><input required minLength={3} value={w.name} onChange={(e) => setW({ ...w, name: e.target.value })} /></Field>
          <Field label="Address (https)"><input type="url" required value={w.url} onChange={(e) => setW({ ...w, url: e.target.value })} /></Field>
          <Field label="Events" hint="Comma separated. Use * for everything, or a prefix such as asset."><input required value={w.events} onChange={(e) => setW({ ...w, events: e.target.value })} /></Field><button className="btn primary">Add webhook</button></form>
        {hooks.length > 0 && <table><thead><tr><th>Name</th><th>Address</th><th>Events</th><th>Queue</th><th /></tr></thead><tbody>{hooks.map((h) => <tr key={h.id}><td>{h.name}{!h.active && <> <Badge v="suspended" /></>}</td><td><small>{h.url}</small></td><td><small>{h.events.join(", ")}</small></td><td>{h.pending} waiting · {h.failed} failed</td>
          <td className="row wrap"><button className="btn" onClick={async () => { const r = await act(() => api<any>(`/admin/webhooks/${h.id}/test`, { method: "POST", body: {} })); if (r) toast(r.ok ? `Test delivered (HTTP ${r.statusCode}).` : `Test failed: ${r.error ?? "HTTP " + r.statusCode}`, r.ok ? "ok" : "err"); }}>Test</button>
            <button className="btn" onClick={() => act(() => api(`/admin/webhooks/${h.id}`, { method: "PATCH", body: { active: !h.active } }))}>{h.active ? "Pause" : "Resume"}</button>
            <button className="btn danger" onClick={() => confirm(`Delete "${h.name}" and its history?`) && act(() => api(`/admin/webhooks/${h.id}`, { method: "DELETE" }), "Webhook deleted.")}>Delete</button></td></tr>)}</tbody></table>}
      </Card>
      <FusionCard />
      {dels.length > 0 && <Card title="Recent deliveries"><table><thead><tr><th>When</th><th>Webhook</th><th>Event</th><th>State</th><th>Tries</th><th /></tr></thead><tbody>{dels.slice(0, 30).map((d) => <tr key={d.id}><td>{new Date(d.createdAt).toLocaleString()}</td><td>{d.webhook}</td><td>{d.event}</td><td><Badge v={d.state === "sent" ? "synced" : d.state} />{d.error && <small> {d.error}</small>}</td><td>{d.attempts}</td><td>{d.state === "failed" && <button className="link" onClick={() => act(() => api(`/admin/webhooks/deliveries/${d.id}/retry`, { method: "POST", body: {} }), "Queued again.")}>Retry</button>}</td></tr>)}</tbody></table></Card>}
    </>
  );
}

/** How other systems connect: addresses, a sample call, and what arrived recently. */
function ConnectCard() {
  const [runs, setRuns] = useState<any[]>([]); const o = window.location.origin;
  useEffect(() => { api<any[]>("/admin/ingest-runs").then(setRuns).catch(() => {}); }, []);
  return <Card title="Connecting other systems">
    <p className="muted">Records are matched on their own id (<code>externalId</code>) and a source name, so sending one twice updates it. One bad record never blocks the rest, and each reply lists what failed.</p>
    <table><thead><tr><th>Use</th><th>Address</th></tr></thead><tbody>
      <tr><td>Assets (IoT, CMMS, ERP)</td><td><code>POST {o}/api/ingest/assets</code></td></tr>
      <tr><td>Chemicals and tank levels</td><td><code>POST {o}/api/ingest/chemicals</code></td></tr>
      <tr><td>Sensor readings</td><td><code>POST {o}/api/ingest/readings</code></td></tr>
      <tr><td>Users from HR or ERP</td><td><code>POST {o}/api/ingest/users</code></td></tr>
      <tr><td>Users by SCIM 2.0 (Entra ID, Okta, other IAM)</td><td><code>{o}/scim/v2</code> with the key as a Bearer token</td></tr></tbody></table>
    <pre className="codebox">{`curl -X POST ${o}/api/ingest/readings \\
  -H "X-API-Key: cats_xxxx" -H "Content-Type: application/json" \\
  -d '{"source":"plant-iot","items":[{"externalId":"TK-1","metric":"level","value":820,"unit":"L"}]}'`}</pre>
    <p className="muted">A chemical level moves the stock ledger to the reported figure and sends a restock email when it falls to the restock level. People who arrive from a directory get a temporary password and sign in through single sign-on or the password reset link. A directory key can never grant Global Admin.</p>
    {runs.length > 0 && <><h4>Recent deliveries</h4><table><thead><tr><th>When</th><th>Key</th><th>What</th><th>Received</th><th>New</th><th>Updated</th><th>Failed</th></tr></thead><tbody>{runs.slice(0, 10).map((r, i) => <tr key={i}><td>{new Date(r.at).toLocaleString()}</td><td>{r.key ?? "—"}</td><td>{label(r.kind)}</td><td>{r.received}</td><td>{r.created}</td><td>{r.updated}</td><td>{r.failed}</td></tr>)}</tbody></table></>}
  </Card>;
}
