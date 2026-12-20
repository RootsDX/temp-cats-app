import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, qs } from "../api";
import { useApp } from "../ctx";
import { Badge, Empty, Expiry, label, localISO } from "../ui";
import { ChartCard, Columns, HBars, Legend, Lines, Matrix, ORDINAL, SERIES, STATUS, Stat } from "../components/charts";
import { Link, useSearchParams } from "react-router-dom";
import AnalyticsValue from "./AnalyticsValue";

const COMP: [string, string, string][] = [["compliant", "Compliant", STATUS.good], ["at_risk", "At risk", STATUS.warning], ["non_compliant", "Non-compliant", STATUS.critical], ["not_assessed", "Not assessed", STATUS.neutral]];
const RISKS = ["low", "medium", "high", "critical"];
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 1000) / 10}%` : "—");

export default function Analytics() {
  const { toast } = useApp(); const nav = useNavigate(); const [sp, setSp] = useSearchParams(); const valueView = sp.get("view") === "value";
  const [f, setF] = useState({ unitId: "", category: "", risk: "", months: "12" }); const [d, setD] = useState<any>(null); const [org, setOrg] = useState<any[]>([]); const [busy, setBusy] = useState(false);
  const load = useCallback(() => { setBusy(true); api<any>("/analytics" + qs(f)).then(setD).catch((e) => toast(e.message, "err")).finally(() => setBusy(false)); }, [f, toast]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<any[]>("/org").then(setOrg).catch(() => {}); }, []);
  const k = d?.kpi; const go = (q: Record<string, string>) => nav("/assets" + qs(q));
  const sum = (rows: any[]) => rows.reduce((s, r) => s + r.n, 0);
  const compRows = useMemo(() => (d ? COMP.map(([key, name, color]) => ({ key, name, color, n: d.byCompliance.find((x: any) => x.key === key)?.n ?? 0 })) : []), [d]);
  const csv = () => {
    if (!d) return; const rows: string[][] = [["Section", "Item", "Value"]];
    const add = (sec: string, arr: any[], kf = "key", vf = "n") => arr.forEach((r) => rows.push([sec, label(r[kf]), String(r[vf])]));
    add("Lifecycle", d.byLifecycle); add("Compliance", d.byCompliance); add("Risk", d.byRisk); add("Condition", d.byCondition); add("Category", d.byCategory); add("Unit", d.byUnit); add("Expiry by month", d.expiry, "month"); add("Work orders", d.workOrders); add("Open alerts by kind", d.alertsNow, "key", "new");
    d.trends.months.forEach((m: string, i: number) => { rows.push(["Registered", m, String(d.trends.registered[i])], ["Alerts raised", m, String(d.trends.alertsRaised[i])], ["Alerts resolved", m, String(d.trends.alertsResolved[i])], ["Work orders completed", m, String(d.trends.workOrdersCompleted[i])], ["Transfers", m, String(d.trends.transfers[i])]); });
    const text = rows.map((r) => r.map((c) => { const s = /^[=+\-@]/.test(c) ? "'" + c : c; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = `cats-analytics-${localISO()}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };

  if (valueView) return (<div className="analytics"><div className="anhead"><h2>Analytics</h2><div className="seg" role="tablist" aria-label="View"><button role="tab" aria-selected={false} onClick={() => setSp({}, { replace: true })}>Performance</button><button role="tab" aria-selected className="on">Value</button></div></div><AnalyticsValue /></div>);
  return (
    <div className="analytics">
      <div className="anhead">
        <h2>Analytics</h2><div className="seg" role="tablist" aria-label="View"><button role="tab" aria-selected className="on">Performance</button><button role="tab" aria-selected={false} onClick={() => setSp({ view: "value" }, { replace: true })}>Value</button></div>
        <div className="filters" role="group" aria-label="Filters">
          <select aria-label="Unit" value={f.unitId} onChange={(e) => setF({ ...f, unitId: e.target.value })}><option value="">All my units</option>{org.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
          <select aria-label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">All categories</option>{d?.categories.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select aria-label="Risk" value={f.risk} onChange={(e) => setF({ ...f, risk: e.target.value })}><option value="">Any risk</option>{RISKS.map((r) => <option key={r} value={r}>{label(r)}</option>)}</select>
          <select aria-label="Trend period" value={f.months} onChange={(e) => setF({ ...f, months: e.target.value })}>{[3, 6, 12, 24].map((m) => <option key={m} value={m}>Last {m} months</option>)}</select>
          <button className="btn" onClick={load} disabled={busy}>{busy ? "Refreshing…" : "Refresh"}</button><button className="btn" onClick={csv} disabled={!d}>Download CSV</button><button className="btn" onClick={() => window.print()}>Print / PDF</button>
        </div>
      </div>
      {!d ? <p>Loading…</p> : k.total === 0 ? <Empty>No assets match these filters.</Empty> : <>
        <p className="muted">Figures are limited to the units you can see. Updated {new Date(d.generatedAt).toLocaleTimeString()}. Click a bar or cell to open the matching assets.</p>
        <div className="stats">
          <Stat to="/assets?lifecycle=active" label="Assets in service" value={k.inService} sub={`${k.total} registered in all`} />
          <Stat to="/assets?compliance=compliant" label="Compliance rate" value={k.compliancePct === null ? "—" : `${k.compliancePct}%`} sub={`${k.compliant} of ${k.inService} in service`} tone={k.compliancePct === null ? undefined : k.compliancePct >= 90 ? "good" : k.compliancePct >= 75 ? "warn" : "bad"} />
          <Stat to="/assets?compliance=non_compliant" label="Need attention" value={k.needAttention} sub="at risk or non-compliant" tone={k.needAttention ? "warn" : "good"} />
          <Stat to="/assets?risk=critical" label="Critical assets" value={k.criticalInService} sub="in service" />
          <Stat to="/assets?expiringDays=0" label="Expired" value={k.expired} sub={`${k.expiring30} more within 30 days`} tone={k.expired ? "bad" : k.expiring30 ? "warn" : "good"} />
          <Stat to="/assets?compliance=non_compliant" label="Evidence gaps" value={k.evidenceGaps} sub="in-service assets" tone={k.evidenceGaps ? "warn" : "good"} />
          <Stat to="/maintenance" label="Maintenance plans overdue" value={k.plansOverdue} sub={`${k.plansDue30} due within 30 days · ${k.plans} plans`} tone={k.plansOverdue ? "bad" : "good"} />
          <Stat to="/maintenance" label="Work done on time" value={k.workOrdersOnTimePct === null ? "—" : `${k.workOrdersOnTimePct}%`} sub={`${k.workOrdersOverdue} overdue now · last 12 months`} tone={k.workOrdersOnTimePct === null ? undefined : k.workOrdersOnTimePct >= 90 ? "good" : "warn"} />
          <Stat to="/alerts" label="Time to resolve alerts" value={`${k.avgAlertResolveDays} days`} sub="average, last 6 months" />
          <Stat to="/assets?lifecycle=pending_review" label="Waiting for review" value={k.pendingReview} sub={`${k.unassigned} without a custodian`} tone={k.pendingReview ? "warn" : undefined} />
        </div>

        <div className="vgrid2">
          <ChartCard title="Compliance posture" subtitle="Assets in service" table={{ head: ["Status", "Assets", "Share"], rows: compRows.map((c) => [c.name, c.n, pct(c.n, sum(compRows))]) }}>
            <HBars rows={compRows.map((c) => ({ key: c.key, parts: [{ name: c.name, v: c.n, color: c.color }] }))} label={(x) => COMP.find((c) => c[0] === x)![1]} onClick={(x) => go({ compliance: x })} />
            <p className="muted small2">Colour and the label both carry the status.</p>
          </ChartCard>
          <ChartCard title="Risk class" subtitle="All registered assets" table={{ head: ["Risk", "Assets"], rows: RISKS.map((r) => [label(r), d.byRisk.find((x: any) => x.key === r)?.n ?? 0]) }}>
            <HBars rows={RISKS.map((r, i) => ({ key: r, parts: [{ name: label(r), v: d.byRisk.find((x: any) => x.key === r)?.n ?? 0, color: ORDINAL[i] }] }))} label={label} onClick={(x) => go({ risk: x })} />
          </ChartCard>
          <ChartCard title="Risk against compliance" subtitle="Assets in service. Darker means more assets." wide table={{ head: ["Risk", ...COMP.map((c) => c[1])], rows: RISKS.map((r) => [label(r), ...COMP.map((c) => d.matrix.find((x: any) => x.risk === r && x.compliance === c[0])?.n ?? 0)]) }}>
            <Matrix rows={[...RISKS].reverse()} cols={COMP.map((c) => c[0])} rowLabel={label} colLabel={(c) => COMP.find((x) => x[0] === c)![1]} get={(r, c) => d.matrix.find((x: any) => x.risk === r && x.compliance === c)?.n ?? 0} onCell={(r, c) => go({ risk: r, compliance: c })} />
          </ChartCard>
          <ChartCard title="Compliance by unit" subtitle="Up to 15 largest units" wide table={{ head: ["Unit", "Assets", "Compliant", "Need attention", "High or critical risk"], rows: d.byUnit.map((u: any) => [u.key, u.n, u.compliant, u.attention, u.highRisk]) }}>
            <Legend items={[{ label: "Compliant", color: STATUS.good }, { label: "At risk or non-compliant", color: STATUS.critical }, { label: "Other", color: STATUS.neutral }]} />
            <HBars rows={d.byUnit.map((u: any) => ({ key: u.key, parts: [{ name: "Compliant", v: u.compliant, color: STATUS.good }, { name: "At risk or non-compliant", v: u.attention, color: STATUS.critical }, { name: "Other", v: u.n - u.compliant - u.attention, color: STATUS.neutral }] }))} />
          </ChartCard>
          <ChartCard title="Assets by category" subtitle="Largest 12" table={{ head: ["Category", "Assets", "Compliant", "Need attention"], rows: d.byCategory.map((c: any) => [c.key, c.n, c.compliant, c.attention]) }}>
            <HBars rows={d.byCategory.map((c: any) => ({ key: c.key, parts: [{ name: "Assets", v: c.n, color: SERIES[0] }] }))} />
          </ChartCard>
          <ChartCard title="Expiry outlook" subtitle="Next 12 months, in-service assets" table={{ head: ["Month", "Expiring", "of which high or critical risk"], rows: d.expiry.map((e: any) => [e.month, e.n, e.highRisk]) }}>
            {d.expiry.length === 0 ? <Empty>Nothing expires in the next 12 months.</Empty> : <>
              <Legend items={[{ label: "Other risk", color: SERIES[0] }, { label: "High or critical risk", color: SERIES[1] }]} />
              <Columns labels={d.expiry.map((e: any) => e.month.slice(2).replace("-", "/"))} series={[{ name: "Other risk", color: SERIES[0], values: d.expiry.map((e: any) => e.n - e.highRisk) }, { name: "High or critical risk", color: SERIES[1], values: d.expiry.map((e: any) => e.highRisk) }]} /></>}
          </ChartCard>
          <ChartCard title="Trends" subtitle={`Last ${f.months} months`} wide table={{ head: ["Month", "Registered", "Alerts raised", "Alerts resolved", "Work orders completed", "Transfers"], rows: d.trends.months.map((m: string, i: number) => [m, d.trends.registered[i], d.trends.alertsRaised[i], d.trends.alertsResolved[i], d.trends.workOrdersCompleted[i], d.trends.transfers[i]]) }}>
            <Legend items={[{ label: "Assets registered", color: SERIES[0] }, { label: "Alerts raised", color: SERIES[1] }, { label: "Alerts resolved", color: SERIES[2] }, { label: "Work orders completed", color: SERIES[3] }]} />
            <Lines labels={d.trends.months} series={[{ name: "Assets registered", color: SERIES[0], values: d.trends.registered }, { name: "Alerts raised", color: SERIES[1], values: d.trends.alertsRaised }, { name: "Alerts resolved", color: SERIES[2], values: d.trends.alertsResolved }, { name: "Work orders completed", color: SERIES[3], values: d.trends.workOrdersCompleted }]} />
          </ChartCard>
          <ChartCard title="Age of assets in service" subtitle="Time since registration in CATS" table={{ head: ["Age", "Assets"], rows: d.ageBands.map((a: any) => [a.key, a.n]) }}>
            <Columns labels={d.ageBands.map((a: any) => a.key.replace(" years", "y").replace(" year", "y"))} series={[{ name: "Assets", color: SERIES[0], values: d.ageBands.map((a: any) => a.n) }]} />
          </ChartCard>
          <ChartCard title="Open alerts by type" subtitle="Not yet resolved" table={{ head: ["Type", "New", "Acknowledged"], rows: d.alertsNow.map((a: any) => [label(a.key), a.new, a.acknowledged]) }}>
            {d.alertsNow.length === 0 ? <Empty>No open alerts.</Empty> : <><Legend items={[{ label: "New", color: SERIES[1] }, { label: "Acknowledged", color: SERIES[0] }]} />
              <HBars rows={d.alertsNow.map((a: any) => ({ key: a.key, parts: [{ name: "New", v: a.new, color: SERIES[1] }, { name: "Acknowledged", v: a.acknowledged, color: SERIES[0] }] }))} label={label} /></>}
          </ChartCard>
          <ChartCard title="Work orders" subtitle="All time" table={{ head: ["Status", "Orders"], rows: d.workOrders.map((w: any) => [label(w.key), w.n]) }}>
            {d.workOrders.length === 0 ? <Empty>No work orders yet.</Empty> : <HBars rows={d.workOrders.map((w: any) => ({ key: w.key, parts: [{ name: label(w.key), v: w.n, color: SERIES[0] }] }))} label={label} />}
          </ChartCard>
          <ChartCard title="Condition" subtitle="Assets in service" table={{ head: ["Condition", "Assets"], rows: d.byCondition.map((c: any) => [label(c.key), c.n]) }}>
            <HBars rows={d.byCondition.map((c: any) => ({ key: c.key, parts: [{ name: label(c.key), v: c.n, color: SERIES[0] }] }))} label={label} />
          </ChartCard>
          <ChartCard title="Evidence status" subtitle="Assets in service" table={{ head: ["Evidence", "Assets"], rows: d.byEvidence.map((c: any) => [label(c.key), c.n]) }}>
            <HBars rows={d.byEvidence.map((c: any) => ({ key: c.key, parts: [{ name: label(c.key), v: c.n, color: SERIES[0] }] }))} label={label} />
          </ChartCard>
          <ChartCard title="Open compliance exceptions" subtitle="By severity" table={{ head: ["Severity", "Open"], rows: RISKS.map((r) => [label(r), d.exceptions.find((x: any) => x.key === r)?.n ?? 0]) }}>
            {sum(d.exceptions) === 0 ? <Empty>No open exceptions.</Empty> : <HBars rows={RISKS.map((r, i) => ({ key: r, parts: [{ name: label(r), v: d.exceptions.find((x: any) => x.key === r)?.n ?? 0, color: ORDINAL[i] }] }))} label={label} />}
          </ChartCard>
          <ChartCard title="Transfers" subtitle="Last 12 months, by state" table={{ head: ["State", "Transfers"], rows: d.transferStates.map((t: any) => [label(t.key), t.n]) }}>
            {d.transferStates.length === 0 ? <Empty>No transfers in the last 12 months.</Empty> : <HBars rows={d.transferStates.map((t: any) => ({ key: t.key, parts: [{ name: label(t.key), v: t.n, color: SERIES[0] }] }))} label={label} />}
          </ChartCard>
          <ChartCard title="Chemical movements" subtitle={`Number of entries, last ${f.months} months`} table={{ head: ["Type", "Entries"], rows: d.chemicalMovements.map((c: any) => [label(c.key), c.n]) }}>
            {d.chemicalMovements.length === 0 ? <Empty>No chemical movements recorded.</Empty> : <HBars rows={d.chemicalMovements.map((c: any) => ({ key: c.key, parts: [{ name: label(c.key), v: c.n, color: SERIES[0] }] }))} label={label} />}
          </ChartCard>
        </div>

        <section className="card"><header><h3>Assets needing attention first</h3><small>Highest risk, then soonest expiry</small></header>
          {d.attention.length === 0 ? <Empty>Nothing needs attention.</Empty> :
            <div className="tablewrap"><table><thead><tr><th>Asset</th><th>Unit</th><th>Risk</th><th>Compliance</th><th>Expiry</th><th>Open alerts</th></tr></thead>
              <tbody>{d.attention.map((a: any) => <tr key={a.id}><td><Link to={`/assets/${a.id}`}>{a.name}</Link><small>{a.assetNo}</small></td><td>{a.unit}</td><td><Badge v={a.risk} /></td><td><Badge v={a.compliance} /></td><td><Expiry d={a.expiryDate} /></td><td>{a.openAlerts}</td></tr>)}</tbody></table></div>}
        </section>
      </>}
    </div>
  );
}
