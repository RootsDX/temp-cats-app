import { Link } from "react-router-dom";
import { useState, type ReactNode } from "react";

/* Chart building blocks: plain SVG/HTML, no library. Colours come from the validated categorical palette (fixed order) and the reserved status palette. */
export const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
export const STATUS = { good: "#0aac23", warning: "#fbb315", serious: "#f18a59", critical: "#dc3c3d", neutral: "#b8c2cc" };
export const ORDINAL = ["#84b9f3", "#338ced", "#1b64be", "#0e3d7e"]; // low -> critical
export const seqIdx = (v: number, max: number) => Math.min(5, Math.floor((max ? v / max : 0) * 5.999));
export const nice = (m: number) => { const raw = Math.max(1, m) / 4; const p = 10 ** Math.floor(Math.log10(raw)); const f = raw / p; const step = Math.max(1, (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p); return Math.ceil(step) * 4 === step * 4 ? step * 4 : Math.ceil(step) * 4; }; // top of axis: four whole-number steps
const tick = (n: number) => (n >= 10000 ? `${n / 1000}K` : String(n));

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return <ul className="legend">{items.map((i) => <li key={i.label}><i style={{ background: i.color }} />{i.label}</li>)}</ul>;
}

/** A card with a "table view" toggle: the same numbers as text, for screen readers, printing and anyone who prefers figures. */
export function ChartCard({ title, subtitle, table, children, wide }: { title: string; subtitle?: string; table?: { head: string[]; rows: (string | number)[][] }; children: ReactNode; wide?: boolean }) {
  const [t, setT] = useState(false);
  return (
    <section className={`card viz ${wide ? "wide" : ""}`}>
      <header><div><h3>{title}</h3>{subtitle && <small>{subtitle}</small>}</div>{table && <button type="button" className="link" aria-pressed={t} onClick={() => setT(!t)}>{t ? "Show chart" : "View as table"}</button>}</header>
      {t && table ? <div className="tablewrap"><table><thead><tr>{table.head.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{table.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div> : children}
    </section>
  );
}

type Tip = { x: number; y: number; html: ReactNode } | null;
const Tooltip = ({ tip }: { tip: Tip }) => tip ? <div className="vtip" style={{ left: tip.x, top: tip.y }} role="status">{tip.html}</div> : null;

/** Horizontal bars, one series or stacked. Rows: {key, parts:[{name, v, color}]} */
export function HBars({ rows, unit = "", max, label = (k: string) => k, onClick, fmt = (n: number) => String(n) }: { fmt?: (n: number) => string; rows: { key: string; parts: { name: string; v: number; color: string }[] }[]; unit?: string; max?: number; label?: (k: string) => string; onClick?: (k: string) => void }) {
  const [tip, setTip] = useState<Tip>(null); const m = max ?? Math.max(1, ...rows.map((r) => r.parts.reduce((s, p) => s + p.v, 0)));
  return (
    <div className="hbars" style={{ position: "relative" }} onMouseLeave={() => setTip(null)}>
      {rows.map((r) => { const tot = r.parts.reduce((s, p) => s + p.v, 0);
        return (
          <div className="hrow" key={r.key} onClick={() => onClick?.(r.key)} style={{ cursor: onClick ? "pointer" : undefined }}>
            <span className="hl" title={label(r.key)}>{label(r.key)}</span>
            <div className="htrack">{r.parts.filter((p) => p.v > 0).map((p, i, a) => (
              <span key={p.name} className="hseg" style={{ width: `${(p.v / m) * 100}%`, background: p.color, borderRadius: i === a.length - 1 ? "0 8px 8px 0" : 0 }}
                onMouseMove={(e) => { const b = (e.currentTarget.parentElement!.parentElement!.parentElement as HTMLElement).getBoundingClientRect(); setTip({ x: e.clientX - b.left + 12, y: e.clientY - b.top - 8, html: <><b>{label(r.key)}</b><br />{p.name}: {fmt(p.v)}{unit}</> }); }} />))}</div>
            <b className="hv">{fmt(tot)}{unit}</b>
          </div>); })}
      <Tooltip tip={tip} />
    </div>
  );
}

/** Vertical columns, single or stacked, with a value on top of single-series columns. */
export function Columns({ labels, series, height = 200, fmt = (n: number) => String(n) }: { labels: string[]; series: { name: string; color: string; values: number[] }[]; height?: number; fmt?: (n: number) => string }) {
  const [tip, setTip] = useState<Tip>(null); const W = 620, H = height, L = 34, B = 26, T = 14, R = 6; const n = labels.length;
  const totals = labels.map((_, i) => series.reduce((s, x) => s + (x.values[i] ?? 0), 0)); const top = nice(Math.max(1, ...totals)); const bw = Math.min(24, ((W - L - R) / n) * 0.6); const slot = (W - L - R) / n;
  const y = (v: number) => T + (H - T - B) * (1 - v / top);
  return (
    <div style={{ position: "relative" }} onMouseLeave={() => setTip(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" className="vsvg">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => <g key={f}><line x1={L} x2={W - R} y1={y(top * f)} y2={y(top * f)} className="vgrid" /><text x={L - 6} y={y(top * f) + 4} textAnchor="end" className="vtick">{tick(Math.round(top * f))}</text></g>)}
        {labels.map((lb, i) => { const cx = L + slot * i + slot / 2; let acc = 0; const lastIdx = series.map((s, k) => (s.values[i] ?? 0) > 0 ? k : -1).reduce((a, b) => Math.max(a, b), -1);
          return (
            <g key={lb} onMouseMove={(e) => { const b = (e.currentTarget.ownerSVGElement!.parentElement as HTMLElement).getBoundingClientRect(); setTip({ x: e.clientX - b.left + 12, y: e.clientY - b.top - 8, html: <><b>{lb}</b>{series.map((s) => <div key={s.name}><i className="dot" style={{ background: s.color }} /> {s.name}: {fmt(s.values[i] ?? 0)}</div>)}</> }); }}>
              <rect x={cx - slot / 2} y={T} width={slot} height={H - T - B} fill="transparent" />
              {series.map((s, k) => { const v = s.values[i] ?? 0; if (!v) return null; const y1 = y(acc + v), y0 = y(acc); acc += v; const h = Math.max(2, y0 - y1 - (series.length > 1 ? 2 : 0));
                return <path key={s.name} d={k === lastIdx ? `M${cx - bw / 2},${y0 - (series.length > 1 ? 2 : 0)} V${y1 + 4} a4,4 0 0 1 4,-4 h${bw - 8} a4,4 0 0 1 4,4 V${y0 - (series.length > 1 ? 2 : 0)} Z` : `M${cx - bw / 2},${y0 - 2} h${bw} v${-h} h${-bw} Z`} fill={s.color} />; })}
              {series.length === 1 && totals[i] > 0 && <text x={cx} y={y(totals[i]) - 5} textAnchor="middle" className="vval">{fmt(totals[i])}</text>}
              <text x={cx} y={H - 8} textAnchor="middle" className="vtick">{lb}</text>
            </g>); })}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="vaxis" />
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

/** Multi-series line chart with a crosshair tooltip. */
export function Lines({ labels, series, height = 220 }: { labels: string[]; series: { name: string; color: string; values: number[] }[]; height?: number }) {
  const [hi, setHi] = useState<number | null>(null); const [tip, setTip] = useState<Tip>(null); const W = 620, H = height, L = 34, B = 26, T = 12, R = 14; const n = labels.length;
  const top = nice(Math.max(1, ...series.flatMap((s) => s.values))); const x = (i: number) => L + ((W - L - R) * (n <= 1 ? 0.5 : i / (n - 1))); const y = (v: number) => T + (H - T - B) * (1 - v / top);
  return (
    <div style={{ position: "relative" }} onMouseLeave={() => { setHi(null); setTip(null); }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" className="vsvg" onMouseMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; const i = Math.max(0, Math.min(n - 1, Math.round(((px - L) / (W - L - R)) * (n - 1)))); setHi(i); const b = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect(); setTip({ x: Math.min(e.clientX - b.left + 14, b.width - 170), y: 10, html: <><b>{labels[i]}</b>{series.map((s) => <div key={s.name}><i className="dot" style={{ background: s.color }} /> {s.name}: {s.values[i]}</div>)}</> }); }}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => <g key={f}><line x1={L} x2={W - R} y1={y(top * f)} y2={y(top * f)} className="vgrid" /><text x={L - 6} y={y(top * f) + 4} textAnchor="end" className="vtick">{tick(Math.round(top * f))}</text></g>)}
        {labels.map((lb, i) => (n <= 12 || i % 2 === 0) && <text key={lb} x={x(i)} y={H - 8} textAnchor="middle" className="vtick">{lb.slice(2).replace("-", "/")}</text>)}
        {series.map((s) => <polyline key={s.name} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />)}
        {hi !== null && <><line x1={x(hi)} x2={x(hi)} y1={T} y2={H - B} className="vaxis" />{series.map((s) => <circle key={s.name} cx={x(hi)} cy={y(s.values[hi])} r="4.5" fill={s.color} className="vdot" />)}</>}
        {series.map((s) => <circle key={s.name + "end"} cx={x(n - 1)} cy={y(s.values[n - 1])} r="4" fill={s.color} className="vdot" />)}
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="vaxis" />
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

/** Heat matrix (rows x columns) in a single-hue sequential ramp; the count is printed in every cell, so colour is never the only channel. */
export function Matrix({ rows, cols, get, rowLabel, colLabel, onCell }: { rows: string[]; cols: string[]; get: (r: string, c: string) => number; rowLabel: (s: string) => string; colLabel: (s: string) => string; onCell?: (r: string, c: string) => void }) {
  const max = Math.max(1, ...rows.flatMap((r) => cols.map((c) => get(r, c))));
  return (
    <div className="matrix" style={{ gridTemplateColumns: `90px repeat(${cols.length}, 1fr)` }}>
      <span />{cols.map((c) => <b key={c} className="mh">{colLabel(c)}</b>)}
      {rows.map((r) => <><b key={r} className="mh left">{rowLabel(r)}</b>{cols.map((c) => { const v = get(r, c); return <button key={r + c} type="button" disabled={!v} className={`mcell ${v ? "s" + seqIdx(v, max) : ""}`} title={`${rowLabel(r)} / ${colLabel(c)}: ${v}`} onClick={() => onCell?.(r, c)}>{v || "·"}</button>; })}</>)}
    </div>
  );
}

export function Stat({ label, value, sub, tone, to }: { label: string; value: ReactNode; sub?: string; tone?: "good" | "warn" | "bad"; to?: string }) {
  const body = <><span>{label}</span><b>{value}</b>{sub && <small>{sub}</small>}</>;
  return to ? <Link to={to} className={`stat link ${tone ?? ""}`}>{body}</Link> : <div className={`stat ${tone ?? ""}`}>{body}</div>;
}
