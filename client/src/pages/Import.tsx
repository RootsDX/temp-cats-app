import { useCallback, useEffect, useRef, useState } from "react";
import { api, checkFile, download, qs, upload } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, label } from "../ui";
import { ExportMenu } from "./AdminUsers";

const SHEET = ["csv", "xlsx"];
export default function Import() {
  const { can, toast } = useApp(); const canUsers = can("user.manage"), canAssets = can("asset.create"), canOrg = can("config.manage");
  const [kind, setKind] = useState<"assets" | "users" | "org">(canAssets ? "assets" : canUsers ? "users" : "org"); const [cats, setCats] = useState<any[]>([]); const [cat, setCat] = useState("device");
  const [file, setFile] = useState<File | null>(null); const [policy, setPolicy] = useState("all_or_nothing"); const [submit, setSubmit] = useState(false);
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(""); const [batches, setBatches] = useState<any[]>([]); const pick = useRef<HTMLInputElement>(null); const [validated, setValidated] = useState<string>("");
  const loadBatches = useCallback(() => api<any[]>("/import/batches").then(setBatches).catch(() => {}), []);
  useEffect(() => { void loadBatches(); api<any[]>("/categories").then(setCats).catch(() => {}); }, [loadBatches]);
  const reset = () => { setRes(null); setValidated(""); };
  const choose = (f?: File | null) => { reset(); if (!f) return setFile(null); const e = checkFile(f, SHEET, 5); if (e) { toast(e, "err"); setFile(null); return; } setFile(f); };
  const run = async (mode: "validate" | "commit") => {
    if (!file) return; setBusy(mode);
    try { const r = await upload<any>(`/import/${kind}${qs({ mode, policy, submit: kind === "assets" && submit ? "true" : "false" })}`, file); setRes(r); if (mode === "validate") setValidated(file.name + file.size); await loadBatches();
      if (mode === "commit") toast(r.committed ? `Imported ${r.ok} row(s).` : "Nothing was imported: fix the errors and upload again.", r.committed ? "ok" : "err"); }
    catch (e: any) { toast(e.message, "err"); } finally { setBusy(""); }
  };
  const creds = res?.results?.filter((r: any) => r.temporaryPassword) ?? [];
  const saveCreds = () => { const t = "email,temporary_password\n" + creds.map((c: any) => `${c.ref},${c.temporaryPassword}`).join("\n"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([t], { type: "text/csv" })); a.download = "new-user-credentials.csv"; a.click(); };
  const ready = res && res.status === "validated" && validated === (file ? file.name + file.size : "");
  return (
    <>
      <h2>Bulk upload</h2>
      <div className="tabs">{canAssets && <button className={kind === "assets" ? "on" : ""} onClick={() => { setKind("assets"); reset(); }}>Assets</button>}{canUsers && <button className={kind === "users" ? "on" : ""} onClick={() => { setKind("users"); reset(); }}>Users / profiles</button>}{canOrg && <button className={kind === "org" ? "on" : ""} onClick={() => { setKind("org"); reset(); }}>Organisation units</button>}</div>
      <div className="grid2">
        <Card title="1. Get the template">
          {kind === "assets" && <div className="field"><span>Category</span><select value={cat} onChange={(e) => setCat(e.target.value)}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>}
          <p className="muted">{kind === "org" ? "Columns: parent_code, type (state, business_unit, department, unit, facility or site), name, code. A parent can be created earlier in the same file. Countries are created under Administration → Countries." : kind === "assets" ? "Each category has its own columns. Use unit_code values from Administration → Organisation; owners and custodians are matched by email." : "Roles: global_admin, country_admin, dept_admin, custodian, compliance, approver, auditor. Repeat an email on another row to give that person a second role."}</p>
          <div className="row"><button className="btn" onClick={() => download(`/import/template/${kind}${qs({ category: kind === "assets" ? cat : undefined, format: "xlsx" })}`).catch((e) => toast(e.message, "err"))}>Excel template</button>
            <button className="btn" onClick={() => download(`/import/template/${kind}${qs({ category: kind === "assets" ? cat : undefined, format: "csv" })}`).catch((e) => toast(e.message, "err"))}>CSV template</button></div></Card>
        <Card title="2. Upload and check">
          <input ref={pick} type="file" accept=".csv,.xlsx" hidden onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
          <div className="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); choose(e.dataTransfer.files[0]); }}>
            {file ? <><b>{file.name}</b><small>{(file.size / 1024).toFixed(1)} KB</small></> : <span>Drop a .csv or .xlsx file here</span>}<button className="btn" onClick={() => pick.current?.click()}>Choose file</button></div>
          <p className="muted">Only .csv and .xlsx files are accepted (up to {kind === "users" ? 300 : 1000} rows). The file's content is checked, not just its name.</p>
          <div className="form inline"><div className="field"><span>If some rows have errors</span><select value={policy} onChange={(e) => { setPolicy(e.target.value); reset(); }}><option value="all_or_nothing">Import nothing (recommended)</option><option value="skip_invalid">Import the valid rows only</option></select></div>
            {kind === "assets" && <label className="check"><input type="checkbox" checked={submit} onChange={(e) => setSubmit(e.target.checked)} /> Submit imported assets for review</label>}</div>
          <div className="row"><button className="btn" disabled={!file || !!busy} onClick={() => run("validate")}>{busy === "validate" ? "Checking…" : "Check file"}</button>
            <button className="btn primary" disabled={!file || !!busy || (!ready && !res?.committed)} onClick={() => run("commit")} title={ready ? "" : "Check the file first"}>{busy === "commit" ? "Importing…" : "Import"}</button></div></Card>
      </div>
      {res && <Card title={<>Result <Badge v={res.status} /></>} actions={<ExportMenu onPick={(f) => download(`/import/batches/${res.batchId}/report?format=${f}`).catch((e) => toast(e.message, "err"))} />}>
        <p><b>{res.ok}</b> of {res.total} row(s) valid{res.failed ? <>, <b className="txt-bad">{res.failed}</b> with errors</> : ""}.{res.status === "validated" && " Nothing has been saved yet."}</p>
        {creds.length > 0 && <div className="banner warn"><b>Temporary passwords</b> were generated for {creds.length} new user(s). They are shown only now and are not stored. <button className="btn" onClick={saveCreds}>Download credentials (CSV)</button></div>}
        <div className="tablewrap"><table className="list"><thead><tr><th>Row</th><th>Result</th><th>Reference</th><th>Message</th></tr></thead><tbody>{res.results.slice(0, 300).map((r: any) => <tr key={r.row}><td>{r.row}</td><td><span className={`badge ${r.status === "ok" ? "ok" : "bad"}`}>{r.status === "ok" ? "OK" : "Error"}</span></td><td>{r.ref ?? "—"}</td><td>{r.message}</td></tr>)}</tbody></table></div>
        {res.results.length > 300 && <p className="muted">Showing the first 300 rows. Download the report for all of them.</p>}</Card>}
      <Card title="Upload history">{batches.length === 0 ? <Empty>No uploads yet.</Empty> : <div className="tablewrap"><table><thead><tr><th>When</th><th>File</th><th>Type</th><th>Status</th><th>Valid / total</th><th>By</th><th /></tr></thead><tbody>{batches.map((b) => <tr key={b.id}>
        <td>{new Date(b.createdAt).toLocaleString()}</td><td>{b.fileName}</td><td>{label(b.kind)}</td><td><Badge v={b.status} /></td><td>{b.ok} / {b.total}</td><td>{b.by}</td>
        <td className="row"><button className="link" onClick={() => download(`/import/batches/${b.id}/report?format=xlsx`).catch((e) => toast(e.message, "err"))}>Report</button><button className="link" onClick={() => download(`/files/${b.fileId}`).catch((e) => toast(e.message, "err"))}>Original</button></td></tr>)}</tbody></table></div>}</Card>
    </>
  );
}
