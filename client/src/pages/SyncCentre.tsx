import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Link } from "react-router-dom";
import { listQueue, localAssetId, onQueueChange, removeFromQueue, updateQueued, type QueuedTx } from "../offline";
import { Badge, Card, Empty, fmtDate, label } from "../ui";

const show = (v: any) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

export default function SyncCentre() {
  const { me, online, syncNow, toast } = useApp(); const [items, setItems] = useState<QueuedTx[]>([]); const [busy, setBusy] = useState(false); const [remote, setRemote] = useState<any[]>([]);
  const load = useCallback(async () => { setItems(await listQueue(me!.id)); if (navigator.onLine) api<any[]>("/sync").then(setRemote).catch(() => {}); }, [me]);
  useEffect(() => { void load(); return onQueueChange(() => void load()); }, [load]);
  const local = new Set(items.map((i) => i.clientTxId)); const others = remote.filter((r) => !local.has(r.clientTxId));
  const counts = { pending: items.filter((i) => ["pending", "syncing"].includes(i.state)).length, failed: items.filter((i) => i.state === "failed" || i.state === "quarantined").length, conflict: items.filter((i) => i.state === "conflict").length };

  const resolve = async (t: QueuedTx, resolution: "use_mine" | "use_server" | "discard") => {
    try { await api(`/sync/${t.clientTxId}/resolve`, { method: "POST", body: { resolution } }); await removeFromQueue(t.clientTxId); toast(resolution === "use_mine" ? "Your change was applied." : "Item closed."); await load(); }
    catch (e: any) { toast(e.message, "err"); }
  };
  const retry = async (t: QueuedTx) => { await updateQueued(t.clientTxId, { state: "pending", error: undefined }); setBusy(true); try { await syncNow(); } finally { setBusy(false); } };

  return (
    <>
      <div className="head"><h2>Sync Centre</h2><button className="btn primary" disabled={!online || busy || counts.pending === 0} onClick={async () => { setBusy(true); try { const n = await syncNow(); toast(n ? `${n} synced.` : "Nothing was synced."); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(false); } }}>{busy ? "Syncing…" : "Sync now"}</button></div>
      <div className="tiles small"><div className="tile"><b>{counts.pending}</b><span>Waiting</span></div><div className={`tile ${counts.failed ? "bad" : ""}`}><b>{counts.failed}</b><span>Failed</span></div><div className={`tile ${counts.conflict ? "warn" : ""}`}><b>{counts.conflict}</b><span>Conflicts</span></div></div>
      {!online && <div className="banner warn">You are offline. Changes are stored safely on this device and will be sent when the connection returns. Changes older than the offline authorisation window (7 days) will be rejected.</div>}
      {items.length === 0 && others.length === 0 && <Empty>Everything is in sync.</Empty>}
      {items.map((t) => (
        <Card key={t.clientTxId} title={<>{t.label} <Badge v={t.state} /></>}>
          <p className="muted">Saved {new Date(t.createdAt).toLocaleString()} · {label(t.action.replace(".", " "))}</p>
          {t.action === "asset.create" && ["pending", "failed", "conflict"].includes(t.state) && <p><Link className="btn" to={`/assets/${localAssetId(t.clientTxId)}/edit`}>Edit before upload</Link></p>}
          {t.state === "failed" && <><div className="banner bad">{t.error}</div><div className="row"><button className="btn" onClick={() => retry(t)}>Retry</button><button className="btn" onClick={() => resolve(t, "discard")}>Discard</button></div></>}
          {t.state === "quarantined" && <><div className="banner warn"><b>Held for review.</b> {t.error} An administrator will look at it. Do not re-enter it until you are told your access is corrected.</div><div className="row"><button className="btn" onClick={() => resolve(t, "discard")}>Discard from this device</button></div></>}
          {t.state === "conflict" && <Conflict t={t} onResolve={(r) => resolve(t, r)} />}
          {["pending", "syncing"].includes(t.state) && <div className="row"><small>Waiting to sync.</small><button className="btn" onClick={async () => { if (confirm("Delete this unsent change?")) { await removeFromQueue(t.clientTxId); } }}>Delete</button></div>}
        </Card>))}
      {others.length > 0 && <Card title="Items from other devices needing attention"><table><tbody>{others.map((o) => <tr key={o.clientTxId}><td>{o.action}</td><td><Badge v={o.state} /></td><td>{fmtDate(o.receivedAt)}</td><td>{o.error}</td></tr>)}</tbody></table></Card>}
    </>
  );
}

function Conflict({ t, onResolve }: { t: QueuedTx; onResolve: (r: "use_mine" | "use_server" | "discard") => void }) {
  const c = t.conflict;
  if (c?.type === "fields") return <>
    <div className="banner warn">Someone else changed {c.fields.length > 1 ? "these fields" : "this field"} while you were offline. Choose which value to keep.</div>
    <table><thead><tr><th>Field</th><th>When you went offline</th><th>Your change</th><th>Server now</th></tr></thead><tbody>{c.fields.map((f: any) => <tr key={f.field}><td>{label(f.field.replace(/([A-Z])/g, " $1").toLowerCase())}</td><td>{show(f.base)}</td><td><b>{show(f.mine)}</b></td><td><b>{show(f.server)}</b></td></tr>)}</tbody></table>
    <div className="row"><button className="btn primary" onClick={() => onResolve("use_mine")}>Keep my changes</button><button className="btn" onClick={() => onResolve("use_server")}>Keep server version</button></div></>;
  if (c?.type === "duplicate") return <><div className="banner warn">A matching asset already exists: {c.duplicates.map((d: any) => `${d.assetNo} ${d.name}`).join(", ")}. Discard this entry, or create it anyway from the Assets page.</div><div className="row"><button className="btn" onClick={() => onResolve("discard")}>Discard my entry</button></div></>;
  return <><div className="banner warn">{c?.message ?? "This change could not be applied automatically."}</div><div className="row"><button className="btn" onClick={() => onResolve("discard")}>Discard</button></div></>;
}
