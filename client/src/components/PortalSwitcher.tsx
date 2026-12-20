import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { Icon } from "./Icons";

/** For the System Admin: jump between clients and back to the System console. */
export default function PortalSwitcher() {
  const { me, enterPortal, toast } = useApp(); const nav = useNavigate(); const [open, setOpen] = useState(false); const [list, setList] = useState<any[]>([]); const [busy, setBusy] = useState(""); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) api<any[]>("/system/clients").then(setList).catch((e) => toast(e.message, "err")); }, [open, toast]);
  useEffect(() => { const c = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); }; const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false); addEventListener("mousedown", c); addEventListener("keydown", k); return () => { removeEventListener("mousedown", c); removeEventListener("keydown", k); }; }, []);
  if (!me?.isSystem) return null;
  const go = async (id: string | null) => { setBusy(id ?? "console"); try { await enterPortal(id); setOpen(false); nav(id ? "/" : "/system"); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(""); } };
  return <div className="switcher" ref={ref}>
    <button className={`switch-btn ${me.portal ? "in" : ""}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}><Icon name={me.portal ? "building" : "org"} size={18} /><span className="sw-l"><small>{me.portal ? "Working in" : "You are in"}</small><b>{me.portal ? me.portal.name : "System console"}</b></span><Icon name="down" size={16} /></button>
    {open && <div className="pop switch-pop" role="menu">
      <button role="menuitem" className={!me.portal ? "cur" : ""} onClick={() => go(null)} disabled={!!busy}><Icon name="org" size={18} /><span><b>System console</b><small>All clients, countries and settings</small></span>{!me.portal && <Icon name="check" size={16} />}</button>
      <div className="pop-sep">Clients</div>
      {list.length === 0 && <div className="pop-empty muted">No clients yet.</div>}
      {list.map((c) => <button role="menuitem" key={c.id} className={me.portal?.id === c.id ? "cur" : ""} onClick={() => go(c.id)} disabled={!!busy}><Icon name="building" size={18} /><span><b>{c.name}</b><small>{c.sectorLabel} · {c.assetCount} assets</small></span>{me.portal?.id === c.id ? <Icon name="check" size={16} /> : busy === c.id ? <span className="spinner sm" /> : null}</button>)}
    </div>}
  </div>;
}
