import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

export interface MenuItem { key: string; label: string; danger?: boolean; to?: string; run?: () => void }
/** A compact "Actions" drop-down for table rows. The list is drawn on top of the page, never behind it. */
export default function RowMenu({ items, name, label = "Actions" }: { items: MenuItem[]; name: string; label?: string }) {
  const [pos, setPos] = useState<null | { x: number; y: number }>(null); const close = () => setPos(null);
  useEffect(() => { if (!pos) return; const k = (e: KeyboardEvent) => e.key === "Escape" && setPos(null); const s = () => setPos(null); document.addEventListener("keydown", k); window.addEventListener("scroll", s, true); window.addEventListener("resize", s); return () => { document.removeEventListener("keydown", k); window.removeEventListener("scroll", s, true); window.removeEventListener("resize", s); }; }, [pos]);
  if (!items.length) return null;
  return <>
    <button type="button" className="btn rowmenu-btn" aria-haspopup="menu" aria-expanded={!!pos} aria-label={`${label} for ${name}`} onClick={(e) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); const h = items.length * 40 + 16; const up = r.bottom + h > window.innerHeight - 8;
      setPos({ x: Math.max(8, Math.min(r.right - 200, window.innerWidth - 208)), y: up ? Math.max(8, r.top - h - 4) : r.bottom + 4 }); }}>{label} ▾</button>
    {pos && createPortal(<><div className="rowmenu-scrim" onClick={close} /><div className="rowmenu" role="menu" style={{ left: pos.x, top: pos.y }}>
      {items.map((i) => i.to ? <Link key={i.key} role="menuitem" to={i.to} onClick={close}>{i.label}</Link> : <button key={i.key} type="button" role="menuitem" className={i.danger ? "danger" : ""} onClick={() => { close(); i.run?.(); }}>{i.label}</button>)}
    </div></>, document.body)}
  </>;
}
