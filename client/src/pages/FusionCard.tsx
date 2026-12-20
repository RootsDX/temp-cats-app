import { useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card } from "../ui";

/** Oracle Fusion connector: connection status, field mapping, preview and sync. */
export default function FusionCard() {
  const { toast } = useApp(); const [s, setS] = useState<any>(null); const [text, setText] = useState(""); const [prev, setPrev] = useState<any>(null); const [busy, setBusy] = useState("");
  const load = () => api<any>("/admin/fusion").then((r) => { setS(r); setText(JSON.stringify(r.mapping, null, 2)); }).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!s) return null;
  const save = async () => { try { JSON.parse(text); } catch { return toast("The mapping is not valid JSON.", "err"); } try { await api("/admin/fusion/mapping", { method: "PUT", body: JSON.parse(text) }); toast("Mapping saved."); load(); } catch (e: any) { toast(e.message, "err"); } };
  const run = async (what: "preview" | "sync", kind: "assets" | "users") => {
    if (what === "sync" && !confirm(`Pull ${kind} from Oracle Fusion now? New ${kind} are created; nothing is changed in Fusion.`)) return;
    setBusy(what + kind); try { const r = await api<any>(`/admin/fusion/${what}`, { method: "POST", body: { kind } }); if (what === "preview") setPrev({ kind, ...r }); else { toast(`${r.imported} imported, ${r.alreadyInCats} already in CATS, ${r.failed} failed.`); setPrev(null); load(); } } catch (e: any) { toast(e.message, "err"); } finally { setBusy(""); }
  };
  const last = (k: string) => s.last?.[k];
  return (
    <Card title="Oracle Fusion (ERP and HR)">
      {!s.connected ? <p>Not connected. Set <code>FUSION_BASE_URL</code> and either <code>FUSION_USER</code> + <code>FUSION_PASSWORD</code> (a dedicated read-only integration account) or <code>FUSION_TOKEN</code>, then restart.</p> : <>
        <p>Connected to <b>{s.baseUrl}</b>. CATS only reads from Fusion. Assets arrive as drafts for review; people arrive without a password and are emailed a set-password link.{s.scheduleHours ? ` Pulls automatically every ${s.scheduleHours} h.` : " Automatic pulls are off (set FUSION_SYNC_HOURS and FUSION_SYNC_AS)."}</p>
        <div className="row"><button className="btn" disabled={!!busy} onClick={() => run("preview", "assets")}>Preview assets</button><button className="btn primary" disabled={!!busy} onClick={() => run("sync", "assets")}>Pull assets now</button>
          <button className="btn" disabled={!!busy} onClick={() => run("preview", "users")}>Preview people</button><button className="btn primary" disabled={!!busy} onClick={() => run("sync", "users")}>Pull people now</button></div>
        {["assets", "users"].map((k) => last(k) && <p key={k} className="muted">Last {k} pull {new Date(last(k).at).toLocaleString()}: {last(k).fetched} read, {last(k).imported} imported, {last(k).alreadyInCats} already in CATS, {last(k).failed} failed.{last(k).errors?.length ? <> First problem: row {last(k).errors[0].row}, {last(k).errors[0].message}</> : null}</p>)}
        {prev && <div className="banner"><b>Preview of {prev.kind}</b> (first 5 records, nothing imported). Fusion returned these fields: <code>{prev.fieldsSeen.join(", ")}</code>
          <div className="tablewrap"><table><thead><tr>{Object.keys(prev.sampleMapped[0] ?? {}).map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{prev.sampleMapped.map((r: any, i: number) => <tr key={i}>{Object.values(r).map((v: any, j) => <td key={j}>{String(v ?? "")}</td>)}</tr>)}</tbody></table></div>
          <small>Blank cells mean the field name in the mapping did not match. Adjust the mapping below to the names listed above.</small></div>}
      </>}
      <details style={{ marginTop: 10 }}><summary>Field mapping</summary>
        <p className="muted">Which Fusion resource to read and which Fusion field fills each CATS field. A list of names means "first one that has a value". Lookups turn Fusion values into CATS codes: <code>{`{"field":"LocationName","map":{"Lagos Plant":"LOS-DEP"},"default":""}`}</code>. Unmapped units are reported as failures, never guessed.</p>
        <textarea rows={22} style={{ width: "100%", fontFamily: "monospace", fontSize: 12 }} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
        <div className="row"><button className="btn primary" onClick={save}>Save mapping</button></div>
      </details>
    </Card>
  );
}
