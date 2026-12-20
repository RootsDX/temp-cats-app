import { useCallback, useEffect, useState } from "react";
import { api, download } from "../api";
import { useApp } from "../ctx";
import { Card, Empty } from "../ui";
const Badge = ({ tone, children }: { tone: "good" | "warn" | "bad"; children: React.ReactNode }) => <span className={`badge ${tone === "good" ? "ok" : tone}`}>{children}</span>;

/** Background exports (RPT-005): ask for a big export, carry on working, collect it from an expiring link. */
export default function Exports({ refreshKey }: { refreshKey?: number }) {
  const { toast } = useApp(); const [rows, setRows] = useState<any[]>([]);
  const load = useCallback(() => api<any[]>("/exports").then(setRows).catch(() => {}), []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => { if (!rows.some((r) => r.state === "queued" || r.state === "running")) return; const t = setInterval(() => void load(), 4000); return () => clearInterval(t); }, [rows, load]);
  const get = async (id: string) => { try { const l = await api<any>(`/exports/${id}/link`, { method: "POST" }); await download(l.path); await load(); } catch (e: any) { toast(e.message, "err"); } };
  return <Card title="My exports">
    {rows.length === 0 ? <Empty>No background exports yet. Use “Export in background” on a report.</Empty> :
      <table><thead><tr><th>Report</th><th>Requested</th><th>State</th><th /></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td>{r.reportId} <small>{r.format.toUpperCase()}{r.rows != null ? ` · ${r.rows} rows` : ""}</small></td><td>{new Date(r.createdAt).toLocaleString()}</td>
        <td><Badge tone={r.state === "done" ? "good" : r.state === "failed" ? "bad" : "warn"}>{r.state}</Badge>{r.error && <small> {r.error}</small>}</td>
        <td>{r.downloadable && <button className="btn" onClick={() => get(r.id)}>Download</button>}</td></tr>)}</tbody></table>}
    <p className="muted">You also get an email with a link that works for 24 hours. Files are kept for 7 days.</p></Card>;
}
