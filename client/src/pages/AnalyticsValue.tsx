import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, qs } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, StatStrip, fmtMoney, fmtMoneyCompact, label, localISO, money } from "../ui";
import { ChartCard, HBars, SERIES } from "../components/charts";

type Tab = "assets" | "chemicals" | "licences";
const rowsFor = (g: any[]) => g.map((x, i) => ({ key: x.group, parts: [{ name: x.group, v: x.value, color: SERIES[i % SERIES.length] }] }));
const tableFor = (g: any[], cur?: string) => ({ head: ["Group", "Items", "Cost or value", "Book value"], rows: g.map((x) => [x.group, x.count, fmtMoney(x.value, cur), fmtMoney(x.bookValue, cur)]) });

/** What the company holds, in money: assets, chemicals and licences, with the breakdown behind each figure. */
export default function AnalyticsValue() {
  const { toast } = useApp(); const [unitId, setUnitId] = useState(""); const [org, setOrg] = useState<any[]>([]); const [d, setD] = useState<any>(null); const [tab, setTab] = useState<Tab>("assets");
  useEffect(() => { api<any[]>("/org").then(setOrg).catch(() => {}); }, []);
  useEffect(() => { setD(null); api<any>("/analytics/value" + qs({ unitId })).then(setD).catch((e) => toast(e.message, "err")); }, [unitId, toast]);
  const t = d?.totals; const cur: string | undefined = d?.currency;
  const list = useMemo(() => (d ? d[tab] as any[] : []), [d, tab]);
  const csv = () => {
    if (!d) return; const rows: string[][] = [["Section", "Item", "Count", "Cost or value", "Book value"]];
    for (const [sec, arr] of [["Assets by group", d.assetsByGroup], ["Chemicals by hazard group", d.chemicalsByHazard], ["Licences by type", d.licencesByClass], ["By unit", d.byUnit]] as [string, any[]][]) arr.forEach((x) => rows.push([sec, x.group, String(x.count), String(x.value), String(x.bookValue)]));
    const text = rows.map((r) => r.map((c) => { const s = /^[=+\-@]/.test(c) ? "'" + c : c; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = `cats-value-${localISO()}.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  return (<>
    <div className="row" style={{ justifyContent: "space-between", margin: "4px 0 12px" }}>
      <select aria-label="Unit" value={unitId} onChange={(e) => setUnitId(e.target.value)}><option value="">All my units</option>{org.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
      <button className="btn" onClick={csv} disabled={!d}>Download CSV</button></div>
    {!d ? <p>Loading…</p> : <>
      <StatStrip items={[
        { label: "Total value of the company", value: money(t.overall.cost, cur), title: fmtMoney(t.overall.cost, cur), to: "/assets", hint: "Assets, chemicals and licences at cost" },
        { label: "Value after depreciation", value: money(t.overall.bookValue, cur), title: fmtMoney(t.overall.bookValue, cur) },
        { label: `Live assets (${t.assets.count})`, to: "/assets", value: money(t.assets.cost, cur), title: fmtMoney(t.assets.cost, cur), hint: t.assets.withoutCost ? `${t.assets.withoutCost} without a cost` : undefined },
        { label: `Chemicals (${t.chemicals.count})`, to: "/chemicals", value: money(t.chemicals.value, cur), title: fmtMoney(t.chemicals.value, cur), hint: t.chemicals.withoutCost ? `${t.chemicals.withoutCost} without a unit cost` : undefined },
        { label: `Licences (${t.licences.count})`, to: "/licences", value: money(t.licences.cost, cur), title: fmtMoney(t.licences.cost, cur), hint: t.licences.withoutCost ? `${t.licences.withoutCost} without a cost` : undefined },
        { label: "Open fines", to: "/assets?compliance=non_compliant", value: money(t.fines.open, cur), title: fmtMoney(t.fines.open, cur), tone: t.fines.open ? "bad" : undefined }]} />
      <p className="muted">Items with no cost entered are left out of the totals and counted in the notes, so nothing is overstated. Chemicals are valued at balance on hand × cost per unit.</p>
      <div className="vgrid2">
        <ChartCard title="Assets by group" subtitle="Cost" table={tableFor(d.assetsByGroup, cur)}>{d.assetsByGroup.length ? <HBars fmt={(n) => fmtMoneyCompact(n, cur)} rows={rowsFor(d.assetsByGroup.slice(0, 10))} label={(k) => k} /> : <Empty>No asset costs yet.</Empty>}</ChartCard>
        <ChartCard title="Chemicals by hazard group" subtitle="Value on hand" table={tableFor(d.chemicalsByHazard, cur)}>{d.chemicalsByHazard.length ? <HBars fmt={(n) => fmtMoneyCompact(n, cur)} rows={rowsFor(d.chemicalsByHazard.slice(0, 10))} label={(k) => k} /> : <Empty>No chemical costs yet.</Empty>}</ChartCard>
        <ChartCard title="Licences by type" subtitle="Cost" table={tableFor(d.licencesByClass, cur)}>{d.licencesByClass.length ? <HBars fmt={(n) => fmtMoneyCompact(n, cur)} rows={rowsFor(d.licencesByClass)} label={(k) => label(k)} /> : <Empty>No licence costs yet.</Empty>}</ChartCard>
        <ChartCard title="By unit" subtitle="Assets, chemicals and licences together" table={tableFor(d.byUnit, cur)}>{d.byUnit.length ? <HBars fmt={(n) => fmtMoneyCompact(n, cur)} rows={rowsFor(d.byUnit.slice(0, 10))} label={(k) => k} /> : <Empty>No values yet.</Empty>}</ChartCard>
      </div>
      <Card title="Lists" actions={<div className="seg" role="tablist">{(["assets", "chemicals", "licences"] as Tab[]).map((x) => <button key={x} role="tab" aria-selected={tab === x} className={tab === x ? "on" : ""} onClick={() => setTab(x)}>{label(x)}</button>)}</div>}>
        {list.length === 0 ? <Empty>Nothing to show here yet.</Empty> : <div className="tablewrap"><table className="list"><thead>{tab === "chemicals"
          ? <tr><th>Chemical</th><th>Unit</th><th>Hazard</th><th>Balance</th><th>Cost per unit</th><th>Value</th></tr>
          : <tr><th>{tab === "assets" ? "Asset" : "Licence"}</th><th>{tab === "assets" ? "Group" : "Type"}</th><th>Unit</th><th>Cost</th><th>Book value</th><th>Fines open</th></tr>}</thead><tbody>
          {list.map((x) => tab === "chemicals"
            ? <tr key={x.id}><td><Link to={`/assets/${x.id}`}><b>{x.name}</b></Link><small>{x.assetNo}</small></td><td>{x.unit}</td><td>{x.hazardClass || "—"}</td><td>{x.balance} {x.unitOfMeasure}</td><td>{fmtMoney(x.unitCost, cur)}</td><td>{fmtMoney(x.value, cur)}</td></tr>
            : <tr key={x.id}><td><Link to={`/assets/${x.id}`}><b>{x.name}</b></Link><small>{x.assetNo}</small></td><td>{tab === "licences" && x.licenceClass ? label(x.licenceClass) : x.categoryName}</td><td>{x.unit}</td><td>{fmtMoney(x.cost, cur)}</td><td>{fmtMoney(x.bookValue, cur)}</td><td>{x.finesOpen ? <Badge v="unpaid" /> : "—"} {x.finesOpen ? fmtMoney(x.finesOpen, cur) : ""}</td></tr>)}</tbody></table></div>}
        <small className="muted">The 100 highest by value are listed. Download the CSV for the breakdown.</small></Card></>}
  </>);
}
