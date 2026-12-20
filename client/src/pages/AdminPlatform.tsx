import { useCallback, useEffect, useState } from "react";
import { api, download } from "../api";
import { useApp } from "../ctx";
import { Card, Field } from "../ui";

export default function AdminPlatform() {
  const { toast } = useApp(); const [h, setH] = useState<any>(null); const [ret, setRet] = useState<any>(null); const [plan, setPlan] = useState<any>(null); const [st, setSt] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState<any>(null); const [integ, setInteg] = useState<any>(null);
  const load = useCallback(() => { api<any>("/admin/recovery").then(setRec).catch(() => {}); api<any>("/admin/audit/integrity").then(setInteg).catch(() => {});  api<any>("/admin/health").then(setH).catch((e) => toast(e.message, "err")); api<any>("/admin/retention").then(setRet).catch(() => {}); api<any>("/admin/storage").then(setSt).catch(() => {}); }, [toast]);
  useEffect(() => { load(); }, [load]);
  const fields: [string, string][] = [["archiveRetiredAfterDays", "Archive retired assets after (days)"], ["purgeDeliveredNotificationsAfterDays", "Delete delivered notifications after (days)"], ["purgeResolvedAlertsAfterDays", "Delete resolved alerts after (days)"], ["purgeSyncHistoryAfterDays", "Delete completed sync history after (days)"]];
  const save = async (e: React.FormEvent) => { e.preventDefault(); try { await api("/admin/retention", { method: "PUT", body: Object.fromEntries(fields.map(([k]) => [k, Number(ret[k])])) }); toast("Retention rules saved."); setPlan(null); } catch (x: any) { toast(x.message, "err"); } };
  const preview = async (dryRun: boolean) => {
    if (!dryRun && !confirm("Apply the retention rules now? Archived assets become read-only and deleted records cannot be recovered except from a backup.")) return;
    try { const r = await api<any>("/admin/retention/apply", { method: "POST", body: { dryRun } }); setPlan(r); if (!dryRun) { toast("Retention rules applied."); load(); } } catch (x: any) { toast(x.message, "err"); }
  };
  const migrate = async () => { setBusy(true); try { const r = await api<any>("/admin/storage/migrate", { method: "POST" }); toast(`${r.moved} file(s) moved; ${r.remaining} still in the database.`); load(); } catch (x: any) { toast(x.message, "err"); } finally { setBusy(false); } };
  if (!h) return <p>Loading…</p>;
  return (
    <>
      <h2>Platform health and data</h2>
      <Card title={<>Status: <span className={h.status === "healthy" ? "txt-ok" : "txt-warn"}>{h.status === "healthy" ? "Healthy" : "Needs attention"}</span></>} actions={<button className="btn" onClick={load}>Refresh</button>}>
        <table><tbody>{h.checks.map((c: any) => <tr key={c.name}><td>{!c.ok ? "⚠" : /not (configured|set up)|^off\b/i.test(c.detail) ? <span className="muted" title="Optional, not set up">○</span> : "✔"} <b>{c.name}</b></td><td>{c.detail}</td></tr>)}</tbody></table>
        <p className="muted">{h.users.active} active users · {h.assets.total} assets ({h.assets.active} active) · {h.files.count} files ({h.files.megabytes} MB) · {h.audits} audit events · up {Math.round(h.uptimeSeconds / 60)} min · Node {h.node}</p>
      </Card>
      {integ && <Card title="Audit log integrity" actions={<button className="btn" onClick={async () => { try { await api("/admin/audit/seal", { method: "POST", body: {} }); toast("Sealed."); load(); } catch (e: any) { toast(e.message, "err"); } }}>Seal now</button>}>
        <p>{integ.ok ? <span className="txt-ok">✔ Verified.</span> : <span className="txt-warn">⚠ {integ.problem?.problem}</span>} {integ.seals} seal{integ.seals === 1 ? " covers" : "s cover"} {integ.eventsChecked.toLocaleString()} events; {integ.unsealed.toLocaleString()} newer events are waiting to be sealed.</p>
        <p className="muted">Every hour the new audit events are fingerprinted and chained to the previous fingerprint. If anyone with database access changes or removes an old event, this check fails and shows where.{integ.latestSeal ? ` Latest seal: ${integ.latestSeal.hash.slice(0, 16)}… (keep a copy outside the system to prove nothing was rewritten).` : ""}</p></Card>}
      {rec && <Card title="Recovery readiness">
        <p>{rec.summary}</p>
        <ul className="rowlist">{rec.items.map((i: any) => <li key={i.name}><span className="rl-main">{i.name}<small>{i.detail}</small></span><span className={`badge ${i.ok ? "ok" : "warn"}`}>{i.ok ? "OK" : "Needs work"}</span></li>)}</ul>
        <p className="muted">Rewinding to a moment in time and the restore drill are described in docs/RECOVERY.md.</p>
      </Card>}
      <Card title="Backup">
        <p>Downloads one compressed file holding every record and uploaded file, including password hashes. Store it somewhere secure and encrypted. Restoring is done by an administrator on a new, empty installation: <code>npm run restore -w server -- cats-backup.json.gz</code>. A restore into a database that already has users is refused.</p>
        <button className="btn primary" onClick={() => download("/admin/backup").catch((e) => toast(e.message, "err"))}>Download full backup</button>
      </Card>
      {st && <Card title="File storage">
        <p>{st.mode === "s3" ? <>New files are kept in object storage (bucket <b>{st.bucket}</b>) and checked against their fingerprint every time they are opened. {st.ok ? "The bucket is reachable." : <span className="txt-warn">Problem: {st.error}</span>}</> : <>Files are kept in the database. Set the <code>S3_*</code> variables to use an S3-compatible bucket instead.</>}</p>
        <p className="muted">{st.files.db} file(s) in the database · {st.files.s3} in object storage</p>
        {st.mode === "s3" && st.files.db > 0 && <button className="btn primary" disabled={busy} onClick={migrate}>{busy ? "Moving…" : "Move database files to object storage (100 at a time)"}</button>}
        {st.mode === "s3" && <p className="muted">A backup then contains file records only. Back up the bucket separately and enable versioning on it.</p>}
      </Card>}
      {ret && <Card title="Retention rules">
        <form className="form" onSubmit={save}>{fields.map(([k, l]) => <Field key={k} label={l}><input type="number" required value={ret[k]} onChange={(e) => setRet({ ...ret, [k]: e.target.value })} /></Field>)}
          <div className="row"><button className="btn primary">Save rules</button><button type="button" className="btn" onClick={() => preview(true)}>Preview effect</button><button type="button" className="btn" onClick={() => preview(false)}>Apply now</button></div></form>
        {plan && <div className="banner">{plan.dryRun ? "Preview: " : "Done: "}{plan.assetsToArchive.length} asset(s) to archive{plan.assetsToArchive.length ? ` (${plan.assetsToArchive.join(", ")})` : ""}, {plan.notifications} notification(s), {plan.resolvedAlerts} resolved alert(s), {plan.syncHistory} sync record(s).</div>}
        <p className="muted">The audit log is never deleted. The hourly job also applies these rules automatically.</p>
      </Card>}
    </>
  );
}
