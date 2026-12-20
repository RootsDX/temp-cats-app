import { useCallback, useEffect, useState } from "react";
import { api, download, qs } from "../api";
import Exports from "./Exports";
import { useApp } from "../ctx";
import { Card, Empty, Field, fmtDate, label } from "../ui";
import { ExportMenu } from "./AdminUsers";

export default function Reports() {
  const { toast, me } = useApp(); const [xk, setXk] = useState(0);
  const [lib, setLib] = useState<any>(null); const [cur, setCur] = useState<any>(null); const [params, setParams] = useState<Record<string, any>>({});
  const [result, setResult] = useState<any>(null); const [busy, setBusy] = useState(false); const [sch, setSch] = useState<any[]>([]); const [runs, setRuns] = useState<any[]>([]);
  const [saveName, setSaveName] = useState(""); const [sched, setSched] = useState({ format: "xlsx", frequency: "weekly" });
  const refresh = useCallback(() => { api<any>("/reports").then(setLib).catch((e) => toast(e.message, "err")); api<any[]>("/reports/schedules").then(setSch).catch(() => {}); api<any[]>("/reports/runs").then(setRuns).catch(() => {}); }, [toast]);
  useEffect(() => { refresh(); }, [refresh]);
  const open = async (r: any, p?: Record<string, any>) => {
    const pp = p ?? Object.fromEntries((r.params ?? []).map((x: any) => [x.key, x.default])); setCur(r); setParams(pp); setBusy(true); setResult(null);
    try { setResult(await api<any>(`/reports/${r.id}` + qs(pp))); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(false); }
  };
  const act = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); refresh(); } catch (e: any) { toast(e.message, "err"); } };
  const nameOf = (id: string) => lib?.reports.find((r: any) => r.id === id)?.title ?? id;
  if (!lib) return <p>Loading…</p>;
  return (
    <>
      <h2>Reports</h2>
      <div className="grid2">
        <div>{lib.reports.map((r: any) => <Card key={r.id} title={<button className="link" onClick={() => open(r)}>{r.title}</button>}><p className="muted">{r.description}</p></Card>)}</div>
        <div>
          {!cur ? <Empty>Choose a report to run it. Figures cover only the units you can see.</Empty> : (
            <Card title={cur.title} actions={lib.canDownload && <>{me?.flags?.async_exports !== false && <button className="btn" onClick={() => api("/exports", { method: "POST", body: { reportId: cur.id, params, format: "xlsx" } }).then(() => { toast("Export queued. It will appear under My exports and we will email you."); setXk((k) => k + 1); }).catch((e) => toast(e.message, "err"))}>Export in background</button>}<ExportMenu onPick={(fmt) => download(`/reports/${cur.id}/download` + qs({ ...params, format: fmt })).catch((e) => toast(e.message, "err"))} /></>}>
              {(cur.params ?? []).length > 0 && <form className="filters" onSubmit={(e) => { e.preventDefault(); void open(cur, params); }}>
                {cur.params.map((p: any) => <Field key={p.key} label={p.label}><input type="number" min={0} max={3650} value={params[p.key] ?? ""} onChange={(e) => setParams({ ...params, [p.key]: e.target.value })} /></Field>)}<button className="btn">Run</button></form>}
              {busy && <p>Running…</p>}
              {result && (result.rows.length === 0 ? <Empty>Nothing to report: no matching records.</Empty> : <div className="tablewrap"><table className="list"><thead><tr>{result.cols.map((c: any) => <th key={c.key}>{c.header}</th>)}</tr></thead>
                <tbody>{result.rows.slice(0, 200).map((r: any, i: number) => <tr key={i}>{result.cols.map((c: any) => <td key={c.key}>{String(r[c.key] ?? "") === "" ? "—" : /^[a-z_]+$/.test(String(r[c.key])) && c.key !== "assetNo" ? label(String(r[c.key])) : String(r[c.key])}</td>)}</tr>)}</tbody></table></div>)}
              {result && <p className="muted">{result.rows.length} row{result.rows.length === 1 ? "" : "s"}{result.rows.length > 200 ? " (first 200 shown; download for all)" : ""}. Generated {new Date(result.generatedAt).toLocaleString()}.</p>}
              <div className="grid2">
                <form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(() => api("/reports/saved", { method: "POST", body: { reportId: cur.id, name: saveName, params } }).then(() => setSaveName("")), "Filter saved."); }}>
                  <Field label="Save these settings as"><input required minLength={2} value={saveName} onChange={(e) => setSaveName(e.target.value)} /></Field><button className="btn">Save</button></form>
                {lib.canDownload && <form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(() => api("/reports/schedules", { method: "POST", body: { reportId: cur.id, params, ...sched } }), "Schedule created. First delivery tomorrow."); }}>
                  <Field label="Deliver"><select value={sched.frequency} onChange={(e) => setSched({ ...sched, frequency: e.target.value })}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></Field>
                  <Field label="As"><select value={sched.format} onChange={(e) => setSched({ ...sched, format: e.target.value })}><option value="xlsx">Excel</option><option value="csv">CSV</option><option value="pdf">PDF</option></select></Field><button className="btn">Schedule</button></form>}
              </div>
            </Card>)}
          {lib.saved.length > 0 && <Card title="Saved settings">{lib.saved.map((s: any) => <div className="row between" key={s.id}><button className="link" onClick={() => open(lib.reports.find((r: any) => r.id === s.reportId), s.params)}>{s.name}</button><span className="muted">{nameOf(s.reportId)}</span><button className="link" onClick={() => act(() => api(`/reports/saved/${s.id}`, { method: "DELETE" }), "Removed.")}>Remove</button></div>)}</Card>}
          {sch.length > 0 && <Card title="Scheduled reports">{sch.map((s) => <div className="row between" key={s.id}><span><b>{nameOf(s.reportId)}</b> · {s.frequency} · {s.format.toUpperCase()}</span><span className="muted">{s.active ? `next ${fmtDate(s.nextRun)}` : "paused"}</span>
            <span className="row"><button className="link" onClick={() => act(() => api(`/reports/schedules/${s.id}`, { method: "PATCH", body: { active: !s.active } }), s.active ? "Paused." : "Resumed.")}>{s.active ? "Pause" : "Resume"}</button><button className="link" onClick={() => act(() => api(`/reports/schedules/${s.id}`, { method: "DELETE" }), "Schedule deleted.")}>Delete</button></span></div>)}</Card>}
          {me?.flags?.async_exports !== false && <Exports refreshKey={xk} />}
          {runs.length > 0 && <Card title="Delivered reports">{runs.map((r) => <div className="row between" key={r.id}><span>{nameOf(r.reportId)} · {new Date(r.createdAt).toLocaleString()}</span>{r.error ? <span className="txt-warn">Failed: {r.error}</span> : <button className="link" onClick={() => download(`/files/${r.fileId}`).catch((e) => toast(e.message, "err"))}>Download ({r.rowCount} rows)</button>}</div>)}</Card>}
        </div>
      </div>
    </>
  );
}
