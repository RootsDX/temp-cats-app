import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import QrScanner from "../components/QrScanner";
import { api, NetworkError } from "../api";
import { useApp } from "../ctx";
import { Icon } from "../components/Icons";
import { lookupIndex } from "../offline";

/** Resolve a scanned QR (URL or asset number). Camera scanning uses BarcodeDetector where the browser supports it. */
export default function Scan() {
  const nav = useNavigate(); const { me, online } = useApp(); const [v, setV] = useState(""); const [err, setErr] = useState(""); const [sp, setSp] = useSearchParams(); const [cam, setCam] = useState(sp.get("camera") === "1"); const [hits, setHits] = useState<{ rows: any[]; at?: string } | null>(null);

  async function go(raw: string) {
    setErr(""); const t = raw.trim(); if (!t) return;
    const m = t.match(/\/assets\/([0-9a-f-]{36})/i); if (m) return nav(`/assets/${m[1]}`);
    try { const a = await api<any>(`/assets/by-no/${encodeURIComponent(t)}`); nav(`/assets/${a.id}`); }
    catch (e: any) {
      if (!online || e instanceof NetworkError) { const { rows, at } = await lookupIndex(me!.id, t); setHits({ rows, at }); if (rows.length === 1) return nav(`/assets/${rows[0].id}`); if (rows.length) return; setErr(at ? "Not found in the copy on this device (last updated " + new Date(at).toLocaleString() + ")." : "You are offline and this device has no saved asset list yet. Open CATS once with signal."); return; }
      setErr(e.message === "Asset not found" ? "No asset with that number in your scope." : e.message);
    }
  }
  useEffect(() => { if (sp.get("camera")) { sp.delete("camera"); setSp(sp, { replace: true }); } }, []); // eslint-disable-line
  return (
    <>
      {cam && <QrScanner onClose={() => setCam(false)} onResult={(t) => { setCam(false); setV(t); void go(t); }} />}
      <h2>Scan or find an asset</h2>
      <div className="card"><form className="row" onSubmit={(e) => { e.preventDefault(); void go(v); }}><input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder="Asset number, e.g. NG-CHM-000001, or paste the QR link" aria-label="Asset number" style={{ flex: 1 }} /><button className="btn primary">Open</button></form>
        <p><button className="btn primary" onClick={() => setCam(true)}><Icon name="scan" size={16} /> Scan QR with camera</button></p>
        {hits && hits.rows.length > 1 && <><p className="muted">Matches from the copy on this device (updated {hits.at ? new Date(hits.at).toLocaleString() : "unknown"}):</p><table className="list"><tbody>{hits.rows.map((r) => <tr key={r.id}><td><a href={`/assets/${r.id}`} onClick={(e) => { e.preventDefault(); nav(`/assets/${r.id}`); }}>{r.assetNo}</a></td><td>{r.name}</td><td>{r.unit}</td></tr>)}</tbody></table></>}{err && <div className="banner bad">{err}</div>}</div>
    </>
  );
}
