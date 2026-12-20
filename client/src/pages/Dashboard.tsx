import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useApp } from "../ctx";
import { cachedGet } from "../offline";
import { Badge, Card, Empty, Expiry, Stale, label } from "../ui";
import { useCountUp, useMounted } from "../hooks";
import { Icon, type IconName } from "../components/Icons";

export default function Dashboard() {
  const { me, can } = useApp(); const [d, setD] = useState<any>(null); const [stale, setStale] = useState<string>(); const [err, setErr] = useState("");
  useEffect(() => { cachedGet<any>("/dashboard", me!.id).then((r) => { setD(r.data); setStale(r.stale); }).catch((e) => setErr(e.message)); }, [me]);
  if (err) return <div className="banner bad">{err}</div>; if (!d) return <Skeleton />;
  const t = d.totals;
  const max = (rows: any[]) => Math.max(1, ...rows.map((r) => r.n));
  const Bars = ({ rows, link }: { rows: any[]; link: (k: string) => string }) => <div className="bars">{rows.map((r) => <Link key={r.key} to={link(r.key)} className="bar"><span>{r.label ?? label(r.key)}</span><i style={{ width: `${(r.n / max(rows)) * 100}%` }} /><b>{r.n}</b></Link>)}</div>;
  const attention = [
    { l: "Expired", n: t.expired, to: "/assets?expiringDays=-1", tone: "bad" }, { l: "Non-compliant", n: t.nonCompliant, to: "/assets?compliance=non_compliant", tone: "bad" },
    { l: "Open alerts", n: d.myOpenAlerts, to: "/alerts", tone: "bad" }, { l: "Expiring in 30 days", n: t.expiring30, to: "/assets?expiringDays=30", tone: "warn" },
    { l: "Waiting for approval", n: t.pendingReview, to: "/approvals", tone: "warn" }, { l: "At risk", n: t.atRisk, to: "/assets?compliance=at_risk", tone: "warn" }, { l: "No custodian assigned", n: t.unassigned, to: "/assets?unassigned=true", tone: "warn" },
  ].filter((x) => x.n > 0);
  const total = attention.reduce((a, x) => a + x.n, 0);
  const hr = new Date().getHours(); const hello = hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : "Good evening";
  return (
    <>
      <div className="greet"><h1>{hello}, {me!.name.split(" ")[0]}</h1><p>{total === 0 ? "Everything in your scope is in order." : `${total} thing${total === 1 ? "" : "s"} need${total === 1 ? "s" : ""} your attention.`}</p></div>
      <Stale at={stale} />
      <div className="hero">
        <Posture rows={d.byCompliance} total={t.total} active={t.active} comp={d.composition} />
        <section className="panel attn"><h3>Needs attention</h3>
          {attention.length === 0 ? <div className="allclear"><Icon name="check" size={28} /><b>All clear</b><span>No expired items, alerts or approvals are waiting.</span></div> :
            <ul>{attention.map((x) => <li key={x.l}><Link to={x.to} className={x.tone}><i /><span>{x.l}</span><b>{x.n}</b><Icon name="chevron" size={16} /></Link></li>)}</ul>}
        </section>
      </div>
      <SectorLens sector={me!.portal?.sector} d={d} />
      <div className="grid3">
        <Card title="By category"><Bars rows={d.byCategory} link={(k) => `/assets?category=${k}`} /></Card>
        <Card title="By lifecycle"><Bars rows={d.byLifecycle} link={(k) => `/assets?lifecycle=${k}`} /></Card>
        <Card title="Upcoming and overdue expiries">
          {d.upcoming.length === 0 ? <Empty>Nothing expires in the next 90 days.</Empty> :
            <ul className="rowlist">{d.upcoming.map((u: any) => <li key={u.id}><Link to={`/assets/${u.id}`}><span className="rl-main">{u.name}<small>{u.assetNo}</small></span><Badge v={u.risk} /><span className="rl-end"><Expiry d={u.expiryDate} /></span></Link></li>)}</ul>}
        </Card>
      </div>
      <p className="muted">{d.myOpenAlerts > 0 && <>You have <Link to="/alerts"><b>{d.myOpenAlerts} open alert{d.myOpenAlerts > 1 ? "s" : ""}</b></Link>. </>}{d.myFailedSync > 0 && <>There {d.myFailedSync > 1 ? "are" : "is"} <Link to="/sync"><b>{d.myFailedSync} sync item{d.myFailedSync > 1 ? "s" : ""}</b></Link> needing attention. </>}{can("asset.create") && <Link to="/assets/new">Register a new asset →</Link>}</p>
    </>
  );
}

const SEG: Record<string, { l: string; c: string }> = { compliant: { l: "Compliant", c: "ok" }, at_risk: { l: "At risk", c: "warn" }, non_compliant: { l: "Non-compliant", c: "bad" }, not_assessed: { l: "Not assessed", c: "mut" } };
/** The one showpiece on this screen: how much of the register is compliant, drawn once as a ring. */
function Posture({ rows, total, active, comp }: { rows: { key: string; n: number }[]; total: number; active: number; comp?: { assets: number; chemicals: number; licences: number } }) {
  const shown = useMounted(60); const sum = Math.max(1, rows.reduce((a, r) => a + r.n, 0)); const ok = rows.find((r) => r.key === "compliant")?.n ?? 0;
  const pct = useCountUp(Math.round((ok / sum) * 100), 1100, 150); const R = 84, C = 2 * Math.PI * R, GAP = rows.length > 1 ? 5 : 0; let acc = 0;
  const order = ["compliant", "at_risk", "non_compliant", "not_assessed"]; const sorted = [...rows].sort((a, b) => (order.indexOf(a.key) + 99) % 99 - (order.indexOf(b.key) + 99) % 99);
  return <section className="panel posture" aria-label="Compliance posture">
    <div className="ring"><svg viewBox="0 0 200 200" role="img" aria-label={`${ok} of ${sum} assets compliant`}><circle cx="100" cy="100" r={R} className="ring-track" />
      {sorted.filter((r) => r.n > 0).map((r, i) => { const len = Math.max(0, (r.n / sum) * C - GAP); const off = -acc; acc += (r.n / sum) * C;
        return <circle key={r.key} cx="100" cy="100" r={R} className={`ring-seg ${SEG[r.key]?.c ?? "mut"}`} strokeDasharray={`${shown ? len : 0} ${C}`} strokeDashoffset={off} style={{ transitionDelay: `${i * 140}ms` }} transform="rotate(-90 100 100)" />; })}</svg>
      <div className="ring-c"><b>{pct}<span>%</span></b><small>compliant</small></div></div>
    <div className="posture-r"><h3>Compliance posture</h3><p className="muted">{total} records in your scope, {active} active{comp ? <>: {comp.assets} assets, {comp.chemicals} chemicals and {comp.licences} licences.</> : "."}</p>
      <ul className="seglist">{sorted.map((r) => <li key={r.key}><Link to={`/assets?compliance=${r.key}`}><i className={SEG[r.key]?.c ?? "mut"} /><span>{SEG[r.key]?.l ?? label(r.key)}</span><b>{r.n}</b></Link></li>)}</ul></div>
  </section>;
}
const Skeleton = () => <div aria-busy="true" aria-label="Loading dashboard"><div className="skel" style={{ height: 38, width: 280, marginBottom: 22 }} /><div className="hero"><div className="skel" style={{ height: 260 }} /><div className="skel" style={{ height: 260 }} /></div><div className="grid3"><div className="skel" style={{ height: 200 }} /><div className="skel" style={{ height: 200 }} /><div className="skel" style={{ height: 200 }} /></div></div>;

const LENS: Record<string, { title: string; blurb: string; tiles: { l: string; cats: string[]; to: string; icon: IconName; hint: string }[] }> = {
  oil_gas: { title: "Oil and gas lens", blurb: "The assets that keep a facility licensed to operate and safe to run.", tiles: [
    { l: "Pressure and safety systems", cats: ["og_pressure", "og_safetycrit"], to: "/assets?category=og_pressure", icon: "maintenance", hint: "Statutory inspections, relief valves" },
    { l: "Hazardous-area equipment", cats: ["og_exequip"], to: "/assets?category=og_exequip", icon: "alerts", hint: "ATEX / IECEx certificates" },
    { l: "Lifting and rigging", cats: ["og_lifting"], to: "/assets?category=og_lifting", icon: "assets", hint: "Thorough examinations" },
    { l: "Licences and permits", cats: ["licence"], to: "/licences", icon: "reports", hint: "Operating and environmental permits" },
    { l: "Chemicals on site", cats: ["chemical"], to: "/chemicals", icon: "chemicals", hint: "Stock, hazards, disposal" }] },
  manufacturing: { title: "Manufacturing lens", blurb: "The assets that keep the plant running, safe and inside its licences.", tiles: [
    { l: "Production machinery", cats: ["mf_machine"], to: "/assets?category=mf_machine", icon: "maintenance", hint: "Planned servicing and guarding" },
    { l: "Pressure and thermal equipment", cats: ["mf_press"], to: "/assets?category=mf_press", icon: "alerts", hint: "Boilers, receivers, statutory inspections" },
    { l: "Gauges and test equipment", cats: ["mf_gauge"], to: "/assets?category=mf_gauge", icon: "analytics", hint: "Calibration and traceability" },
    { l: "Tooling, dies and moulds", cats: ["mf_tooling"], to: "/assets?category=mf_tooling", icon: "assets", hint: "Cycle life and storage" },
    { l: "Licences and permits", cats: ["licence"], to: "/licences", icon: "reports", hint: "Factory, environmental and fire permits" }] },
  fmcg: { title: "FMCG lens", blurb: "The assets that keep production safe, accurate and audit-ready.", tiles: [
    { l: "Critical control points", cats: ["fm_ccp"], to: "/assets?category=fm_ccp", icon: "approvals", hint: "Verification and calibration" },
    { l: "Cold chain", cats: ["fm_coldchain"], to: "/assets?category=fm_coldchain", icon: "alerts", hint: "Temperature mapping" },
    { l: "Weighing and measuring", cats: ["fm_metrology"], to: "/assets?category=fm_metrology", icon: "analytics", hint: "Legal metrology" },
    { l: "Production lines", cats: ["fm_line", "equipment"], to: "/assets?category=fm_line", icon: "maintenance", hint: "Preventive maintenance" },
    { l: "Certificates and licences", cats: ["licence"], to: "/licences", icon: "reports", hint: "Food-safety and factory registrations" }] },
};
/** A short strip that speaks the language of the client's sector. */
function SectorLens({ sector, d }: { sector?: string; d: any }) {
  const lens = sector ? LENS[sector] : undefined; if (!lens) return null;
  const n = (cats: string[]) => (d.byCategory as any[]).filter((r) => cats.includes(r.key)).reduce((a, r) => a + r.n, 0);
  return <section className="lens" aria-label={lens.title}><div className="lens-h"><h3>{lens.title}</h3><p className="muted">{lens.blurb}</p></div>
    <div className="lens-grid">{lens.tiles.map((t, i) => <Link key={t.l} to={t.to} className="lens-tile" style={{ animationDelay: `${i * 70}ms` }}><span className="lens-i"><Icon name={t.icon} size={20} /></span><b data-count={n(t.cats)}>{n(t.cats)}</b><span>{t.l}</span><small>{t.hint}</small></Link>)}</div></section>;
}
