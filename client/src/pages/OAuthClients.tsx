import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Field, fmtDate } from "../ui";

/** OAuth 2.0 client-credentials clients (INT-002) and a pointer to the API description (INT-001). */
export default function OAuthClients({ org }: { org: any[] }) {
  const { toast } = useApp(); const [rows, setRows] = useState<any[]>([]); const [f, setF] = useState({ name: "", scopeUnitId: "", expiresAt: "" }); const [made, setMade] = useState<any>(null);
  const load = useCallback(() => api<any[]>("/admin/oauth-clients").then(setRows).catch(() => {}), []);
  useEffect(() => { void load(); }, [load]);
  const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => toast("Copied."), () => toast("Copy failed. Select the text and copy it.", "err"));
  return (
    <Card title="OAuth clients (read-only)">
      <p className="muted">For systems that sign in with OAuth 2.0 client credentials instead of a long-lived key. The system sends its client ID and secret to <code>POST /api/oauth/token</code> with <code>grant_type=client_credentials</code> and receives a bearer token that lasts 15 minutes. Same limits as an API key: one unit, read-only, revocable at once. The full API is described at <a href="/api/docs" target="_blank" rel="noopener noreferrer">/api/docs</a> and <a href="/api/openapi.json" target="_blank" rel="noopener noreferrer">/api/openapi.json</a>.</p>
      {made && <div className="banner" role="status"><b>Copy these now. The secret cannot be shown again.</b>
        <div>Client ID: <code>{made.clientId}</code> <button className="link" onClick={() => copy(made.clientId)}>Copy</button></div>
        <div>Client secret: <code>{made.clientSecret}</code> <button className="link" onClick={() => copy(made.clientSecret)}>Copy</button></div>
        <button className="btn" onClick={() => setMade(null)}>I have saved them</button></div>}
      <form className="form inline" onSubmit={async (e) => { e.preventDefault(); try { setMade(await api<any>("/admin/oauth-clients", { method: "POST", body: { name: f.name, scopeUnitId: f.scopeUnitId, expiresAt: f.expiresAt || null } })); setF({ ...f, name: "" }); await load(); } catch (x: any) { toast(x.message, "err"); } }}>
        <Field label="Name"><input required minLength={3} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Fusion reporting" /></Field>
        <Field label="Can see"><select required value={f.scopeUnitId} onChange={(e) => setF({ ...f, scopeUnitId: e.target.value })}><option value="">Choose a unit…</option>{org.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
        <Field label="Expires (optional)"><input type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></Field><button className="btn primary">Create client</button></form>
      {rows.length > 0 && <table><thead><tr><th>Name</th><th>Client ID</th><th>Unit</th><th>Last used</th><th /></tr></thead><tbody>{rows.map((x) => <tr key={x.id}><td>{x.name}</td><td><code>{x.clientId}</code></td><td>{x.scopeName}</td><td>{x.lastUsedAt ? new Date(x.lastUsedAt).toLocaleString() : "never"}{x.expiresAt ? ` · expires ${fmtDate(x.expiresAt)}` : ""}</td>
        <td>{x.active ? <button className="btn danger" onClick={async () => { if (!confirm(`Revoke "${x.name}"? Its tokens stop working immediately.`)) return; try { await api(`/admin/oauth-clients/${x.id}`, { method: "DELETE" }); toast("Client revoked."); await load(); } catch (e: any) { toast(e.message, "err"); } }}>Revoke</button> : <Badge v="deactivated" />}</td></tr>)}</tbody></table>}
    </Card>
  );
}
