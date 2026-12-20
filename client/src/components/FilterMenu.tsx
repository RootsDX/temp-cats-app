import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icons";

/** One "Filters" button that holds every filter for a screen in a single panel. The badge shows how many are applied. */
export default function FilterMenu({ count, onClear, children, label = "Filters" }: { count: number; onClear: () => void; children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false); const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  return <div className="filtermenu" ref={box}>
    <button type="button" className={`btn filterbtn${count ? " active" : ""}`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="sliders" size={16} />{label}{count > 0 && <b className="filtern">{count}</b>}</button>
    {open && <div className="filterpanel" role="dialog" aria-label={label}>
      <div className="filtergrid">{children}</div>
      <footer><button type="button" className="btn" disabled={!count} onClick={onClear}>Clear all</button><button type="button" className="btn primary" onClick={() => setOpen(false)}>Done</button></footer>
    </div>}
  </div>;
}
