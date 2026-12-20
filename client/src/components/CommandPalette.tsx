import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { Icon, type IconName } from "./Icons";

export interface Dest { to: string; label: string; icon: IconName; hint?: string }
/** Quick jump (Ctrl/⌘ + K): type a screen name or an asset name or number, press Enter. */
export default function CommandPalette({ open, onClose, dests }: { open: boolean; onClose: () => void; dests: Dest[] }) {
  const nav = useNavigate(); const [q, setQ] = useState(""); const [assets, setAssets] = useState<any[]>([]); const [i, setI] = useState(0); const inp = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setQ(""); setAssets([]); setI(0); setTimeout(() => inp.current?.focus(), 20); } }, [open]);
  useEffect(() => {
    if (!open || q.trim().length < 2) { setAssets([]); return; }
    const t = setTimeout(() => { api<any>(`/assets?q=${encodeURIComponent(q.trim())}&pageSize=6`).then((r) => setAssets(r.rows ?? [])).catch(() => setAssets([])); }, 180); return () => clearTimeout(t);
  }, [q, open]);
  const items = useMemo(() => {
    const s = q.trim().toLowerCase(); const pages = (s ? dests.filter((d) => d.label.toLowerCase().includes(s)) : dests.slice(0, 8)).map((d) => ({ key: d.to, to: d.to, label: d.label, icon: d.icon, hint: "Go to" }));
    const a = assets.map((x) => ({ key: x.id, to: `/assets/${x.id}`, label: x.name, icon: "assets" as IconName, hint: x.assetNo }));
    return [...a, ...pages];
  }, [q, assets, dests]);
  useEffect(() => { setI(0); }, [items.length]);
  if (!open) return null;
  const go = (to: string) => { onClose(); nav(to); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose(); else if (e.key === "ArrowDown") { e.preventDefault(); setI((n) => Math.min(items.length - 1, n + 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setI((n) => Math.max(0, n - 1)); } else if (e.key === "Enter" && items[i]) go(items[i].to);
  };
  return <div className="scrim" onMouseDown={onClose}><div className="palette" role="dialog" aria-modal="true" aria-label="Quick jump" onMouseDown={(e) => e.stopPropagation()} onKeyDown={key}>
    <div className="palette-in"><Icon name="search" /><input ref={inp} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Jump to a screen, or find an asset by name or number" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant={items[i] ? `pal-${i}` : undefined} /><kbd>Esc</kbd></div>
    <ul id="pal-list" role="listbox">{items.length === 0 ? <li className="pal-empty">Nothing matches “{q}”. Try part of an asset number.</li> : items.map((x, n) => <li key={x.key} id={`pal-${n}`} role="option" aria-selected={n === i} className={n === i ? "on" : ""} onMouseEnter={() => setI(n)} onClick={() => go(x.to)}><Icon name={x.icon} size={18} /><span>{x.label}</span><small>{x.hint}</small></li>)}</ul>
  </div></div>;
}
