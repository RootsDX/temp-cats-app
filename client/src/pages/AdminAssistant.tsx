import { useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Empty, Field } from "../ui";

export default function AdminAssistant() { return <><h2>CATS Assistant</h2><AssistantRefresh /><LlmKey /></>; }

function AssistantRefresh() {
  const { toast } = useApp(); const [st, setSt] = useState<any>(null); const [busy, setBusy] = useState(false);
  const load = () => api<any>("/assistant/status").then(setSt).catch(() => {});
  useEffect(() => { void load(); }, []);
  const go = async () => { setBusy(true); try { await api("/admin/assistant/refresh", { method: "POST", body: {} }); toast("Assistant refreshed."); await load(); } catch (e: any) { toast(e.message, "err"); } setBusy(false); };
  return <Card title="CATS Assistant data" actions={<button className="btn" disabled={busy || !st?.enabled} onClick={go}>{busy ? "Refreshing…" : "Refresh now"}</button>}>
    <p>{st?.enabled ? <>Last refreshed {st.refreshedAt ? new Date(st.refreshedAt).toLocaleString() : "never"}{st.records != null ? `, ${st.records} records indexed` : ""}.</> : "The assistant is off for this client."}</p>
    <p className="muted">The assistant updates itself a few seconds after any asset, chemical or licence is created, imported, uploaded or changed, and at least every {st?.everyHours ?? 12} hours. Use the button to force a full refresh.</p></Card>;
}


const PLAB: Record<string, string> = { anthropic: "Anthropic (Claude)", openai: "OpenAI", openai_compatible: "Other (OpenAI-compatible endpoint)" };
function LlmKey() {
  const { toast } = useApp(); const [c, setC] = useState<any>(null); const [f, setF] = useState({ provider: "anthropic", model: "", baseUrl: "", apiKey: "" }); const [busy, setBusy] = useState(false); const [res, setRes] = useState<string | null>(null);
  const load = () => api<any>("/admin/assistant/llm").then((d) => { setC(d); if (d.configured) setF((x) => ({ ...x, provider: d.provider, model: d.model, baseUrl: d.baseUrl ?? "", apiKey: "" })); }).catch(() => {});
  useEffect(() => { void load(); }, []);
  if (!c) return null;
  const save = async () => { setBusy(true); try { await api("/admin/assistant/llm", { method: "PUT", body: f }); toast("Saved. The assistant will use your model for questions the CATS library cannot answer."); setRes(null); await load(); } catch (e: any) { toast(e.message, "err"); } setBusy(false); };
  const test = async () => { setBusy(true); try { const r = await api<any>("/admin/assistant/llm/test", { method: "POST", body: {} }); setRes(r.ok ? "The model answered. The key works." : `The test failed: ${r.error}`); } catch (e: any) { setRes(e.message); } setBusy(false); };
  const remove = async () => { if (!confirm("Remove the key? The assistant goes back to the CATS library only.")) return; await api("/admin/assistant/llm", { method: "DELETE" }); toast("Key removed."); setF({ provider: "anthropic", model: "", baseUrl: "", apiKey: "" }); await load(); };
  return <Card title="Language model (optional)" actions={c.configured ? <><button className="btn" disabled={busy} onClick={test}>Test key</button><button className="btn" onClick={remove}>Remove key</button></> : undefined}>
    <p>{c.configured ? <>Connected to <b>{PLAB[c.provider]}</b>, model <b>{c.model}</b>, key ending <b>{c.keyHint}</b>.</> : "Not connected. The assistant answers from the CATS library and your live figures."}</p>
    <p className="muted">Add your own key to let the assistant answer open questions in natural language. The key is encrypted and never shown again. Your questions, your role and the CATS help articles your role may read are sent to the provider. Asset, chemical and licence records and live figures are never sent. Provider charges go to your own account.</p>
    <div className="grid2">
      <Field label="Provider"><select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}>{Object.entries(PLAB).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <Field label="Model" hint={f.provider === "anthropic" ? "For example claude-sonnet-5-5" : f.provider === "openai" ? "For example gpt-4o-mini" : "The model name your endpoint expects"}><input value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} placeholder={f.provider === "anthropic" ? "claude-sonnet-5-5" : ""} /></Field>
      {f.provider === "openai_compatible" && <Field label="Endpoint address" hint="Must start with https://, for example https://api.example.com/v1"><input value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} /></Field>}
      <Field label={c.configured ? "New API key (leave blank to keep the current one)" : "API key *"}><input type="password" autoComplete="off" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></Field>
    </div>
    <div className="row"><button className="btn primary" disabled={busy || (!c.configured && !f.apiKey)} onClick={save}>{c.configured ? "Save changes" : "Save and connect"}</button></div>
    {res && <p role="status">{res}</p>}
  </Card>;
}
