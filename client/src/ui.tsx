import { Link } from "react-router-dom";
import type { ReactNode } from "react";
const L: Record<string, string> = { pending_review: "Pending review", under_maintenance: "Under maintenance", out_of_service: "Out of service", non_compliant: "Non-compliant", at_risk: "At risk", not_assessed: "Not assessed", due_for_review: "Due for review", not_applicable: "N/A", pending_verification: "Pending verification" };
export const label = (s?: string | null) => (s ? L[s] ?? s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "—");
const TONE: Record<string, string> = { active: "ok", approved: "ok", compliant: "ok", verified: "ok", completed: "ok", accepted: "ok", auto_accepted: "ok", passed: "ok", operational: "ok", synced: "ok", resolved: "ok", low: "ok",
  draft: "muted", archived: "muted", retired: "muted", unknown: "muted", not_assessed: "muted", missing: "muted", not_applicable: "muted", discarded: "muted",
  pending_review: "warn", at_risk: "warn", medium: "warn", suspended: "warn", transferred: "warn", pending: "warn", pending_verification: "warn", acknowledged: "warn", restricted: "warn", under_maintenance: "warn", due_for_review: "warn", syncing: "warn", uploaded: "warn", requested: "warn", scheduled: "warn", rereview: "warn", reupload: "warn", not_scheduled: "muted", cancelled: "muted", high: "high",
  non_compliant: "bad", critical: "bad", expired: "bad", rejected: "bad", failed: "bad", conflict: "bad", out_of_service: "bad", damaged: "bad", new: "bad" };
export const Badge = ({ v }: { v?: string | null }) => <span className={`badge ${TONE[v ?? ""] ?? "muted"}`}>{label(v)}</span>;
export const Card = ({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <section className="card">{(title || actions) && <header><h3>{title}</h3><div className="row">{actions}</div></header>}{children}</section>);
export const Field = ({ label: l, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) => (
  <label className="field"><span>{l}</span>{children}{hint && <small>{hint}</small>}{error && <small className="err">{error}</small>}</label>);
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Stale = ({ at }: { at?: string }) => at ? <div className="banner warn">Showing saved data from {new Date(at).toLocaleString()} — you are offline.</div> : null;
export interface Regional { dateFormat: string; currency: string; language: string; timezone?: string }
let reg: Regional = { dateFormat: "DD MMM YYYY", currency: "USD", language: "en" };
/** Applies the signed-in person's country settings (date format, currency) to every date and amount shown. */
export const setRegional = (r?: Regional) => { if (r) reg = r; };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const fmtDate = (d?: string | null) => {
  if (!d) return "—"; const t = new Date(d.length === 10 ? d + "T00:00:00" : d); if (isNaN(+t)) return "—";
  const dd = String(t.getDate()).padStart(2, "0"), mm = String(t.getMonth() + 1).padStart(2, "0"), yy = t.getFullYear();
  switch (reg.dateFormat) { case "DD/MM/YYYY": return `${dd}/${mm}/${yy}`; case "MM/DD/YYYY": return `${mm}/${dd}/${yy}`; case "YYYY-MM-DD": return `${yy}-${mm}-${dd}`; default: return `${dd} ${MON[t.getMonth()]} ${yy}`; }
};
/* Currency switching: amounts are stored in the currency they were entered in and shown in the one the person picks, using the rates the Global Admin keeps. */
let rates: Record<string, number> | null = null; let shown: string | null = (() => { try { return localStorage.getItem("cats.currency"); } catch { return null; } })();
export const setRates = (r: Record<string, number> | null) => { rates = r; };
export const displayCurrency = () => shown;
export const setDisplayCurrency = (c: string | null) => { try { c ? localStorage.setItem("cats.currency", c) : localStorage.removeItem("cats.currency"); } catch { /* ignore */ } location.reload(); };
const toShown = (n: number, cur?: string | null): [number, string] => { const src = cur || reg.currency; if (!shown || shown === src || !rates || !rates[src] || !rates[shown]) return [n, src]; return [(n / rates[src]) * rates[shown], shown]; };
export const fmtMoney = (n0?: number | string | null, cur0?: string | null) => { if (n0 === null || n0 === undefined || n0 === "" || isNaN(Number(n0))) return "—"; const [n, cur] = toShown(Number(n0), cur0); try { return new Intl.NumberFormat(reg.language, { style: "currency", currency: cur }).format(n); } catch { return String(n); } };
const fmtMoneyOld = (n?: number | string | null, cur?: string | null) => { if (n === null || n === undefined || n === "" || isNaN(Number(n))) return "—"; try { return new Intl.NumberFormat(reg.language, { style: "currency", currency: cur || reg.currency }).format(Number(n)); } catch { return `${cur || reg.currency} ${n}`; } };
/** Calendar day on this device (not UTC), so dates never slip a day for people ahead of or behind Greenwich. */
export const localISO = (t: Date = new Date()) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
export const daysTo = (d?: string | null) => (d ? Math.round((Date.parse(d + "T00:00:00") - Date.parse(localISO() + "T00:00:00")) / 86400000) : null);
export const Expiry = ({ d }: { d?: string | null }) => { const n = daysTo(d); if (!d) return <>—</>; return <span className={n! < 0 ? "txt-bad" : n! <= 30 ? "txt-warn" : ""}>{fmtDate(d)} <small>({n! < 0 ? `${-n!}d overdue` : n === 0 ? "today" : `${n}d`})</small></span>; };

/** Money that never overflows a tile: full figure when short, compact (NGN 4.07M) when long. The full figure is always in the tooltip. */
export const fmtMoneyShort = (n0?: number | string | null, cur0?: string | null) => {
  if (n0 === null || n0 === undefined || n0 === "" || isNaN(Number(n0))) return "—"; const [v, cur] = toShown(Number(n0), cur0); const full = fmtMoney(n0, cur0);
  if (Math.abs(v) < 1e5) return full;
  try { return new Intl.NumberFormat(reg.language, { style: "currency", currency: cur, notation: "compact", maximumFractionDigits: 2 }).format(v); } catch { return full; }
};
/** Always-short money for chart labels (NGN 358.8K). */
export const fmtMoneyCompact = (n0?: number | string | null, cur0?: string | null) => { if (n0 === null || n0 === undefined || n0 === "" || isNaN(Number(n0))) return "—"; const [n, cur] = toShown(Number(n0), cur0); try { return new Intl.NumberFormat(reg.language, { style: "currency", currency: cur, notation: "compact", maximumFractionDigits: 2 }).format(n); } catch { return String(n); } };
export interface StatItem { label: string; value: ReactNode; title?: string; tone?: "good" | "warn" | "bad"; hint?: string; to?: string }
/** The summary strip at the top of Assets, Chemicals, Licences and Analytics. */
export const StatStrip = ({ items }: { items: StatItem[] }) => (
  <div className="statrow">{items.map((s) => { const inner = <><b>{s.value}</b><span>{s.label}</span>{s.hint && <em>{s.hint}</em>}</>; const cls = `stat ${s.tone ?? ""} ${s.to ? "link" : ""}`;
    return s.to ? <Link className={cls} key={s.label} to={s.to} title={s.title ? `${s.title}. Open the list.` : "Open the list"}>{inner}</Link> : <div className={cls} key={s.label} title={s.title}>{inner}</div>; })}</div>);
export const money = (n?: number | string | null, cur?: string | null): StatItem["value"] => <>{fmtMoneyShort(n, cur)}</>;
