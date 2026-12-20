import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, qs } from "../api";
import { Card, Empty, fmtDate, label, localISO } from "../ui";

const KINDS = ["expiry", "evidence_expiry", "exemption_review", "exception_due", "work_due", "plan_due", "warranty_end"];
const KIND_LABEL: Record<string, string> = { expiry: "Asset expiry", evidence_expiry: "Evidence expiry", exemption_review: "Exemption review", exception_due: "Corrective action", work_due: "Work order", plan_due: "Planned maintenance", warranty_end: "Warranty end" };
const iso = localISO;

/** Compliance calendar: every dated obligation within the person's scope (MNT-002 calendar view). */
export default function Calendar() {
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(1); return d; });
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState(""); const [kinds, setKinds] = useState<string[]>(KINDS); const [sel, setSel] = useState<string>("");
  const from = iso(new Date(month.getFullYear(), month.getMonth(), 1)); const to = iso(new Date(month.getFullYear(), month.getMonth() + 1, 0));
  useEffect(() => { setErr(""); api<any[]>(`/calendar${qs({ from, to })}`).then(setRows).catch((e) => setErr(e.message)); }, [from, to]);
  const shown = useMemo(() => rows.filter((r) => kinds.includes(r.kind)), [rows, kinds]);
  const byDay = useMemo(() => { const m = new Map<string, any[]>(); shown.forEach((r) => m.set(r.date, [...(m.get(r.date) ?? []), r])); return m; }, [shown]);
  const lead = (new Date(month.getFullYear(), month.getMonth(), 1).getDay() + 6) % 7; const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const today = iso(new Date()); const move = (n: number) => { setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1)); setSel(""); };
  const list = sel ? byDay.get(sel) ?? [] : shown;
  return (
    <div>
      <h2>Compliance calendar</h2>
      <div className="row"><button className="btn" onClick={() => move(-1)} aria-label="Previous month">‹</button><b>{month.toLocaleString(undefined, { month: "long", year: "numeric" })}</b><button className="btn" onClick={() => move(1)} aria-label="Next month">›</button>
        {KINDS.map((k) => <label key={k} className="check"><input type="checkbox" checked={kinds.includes(k)} onChange={() => setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k])} /> {KIND_LABEL[k]}</label>)}</div>
      {err && <div className="banner bad">{err}</div>}
      <Card title="Month">
        <div className="calgrid" role="grid">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="calhead">{d}</div>)}
          {Array.from({ length: lead }).map((_, i) => <div key={"b" + i} />)}
          {Array.from({ length: days }).map((_, i) => { const d = iso(new Date(month.getFullYear(), month.getMonth(), i + 1)); const n = byDay.get(d)?.length ?? 0;
            return <button key={d} className={`calday${d === today ? " today" : ""}${d === sel ? " on" : ""}`} onClick={() => setSel(d === sel ? "" : d)} aria-label={`${fmtDate(d)}, ${n} items`}><span>{i + 1}</span>{n > 0 && <b className="calcount">{n}</b>}</button>; })}
        </div>
      </Card>
      <Card title={sel ? fmtDate(sel) : "All items this month"}>
        {list.length === 0 ? <Empty>Nothing due.</Empty> : <table><thead><tr><th>Date</th><th>Type</th><th>Item</th></tr></thead><tbody>{list.map((r, i) => <tr key={i}><td>{fmtDate(r.date)}</td><td>{KIND_LABEL[r.kind] ?? label(r.kind)}</td><td><Link to={`/assets/${r.assetId}`}>{r.title}</Link></td></tr>)}</tbody></table>}
      </Card>
    </div>
  );
}
