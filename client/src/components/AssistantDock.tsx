import { useEffect, useState } from "react";
import AssistantChat from "./AssistantChat";
import { Icon } from "./Icons";

/** Floating launcher and panel, available on every page once the System Admin has switched the assistant on. */
export default function AssistantDock() {
  const [open, setOpen] = useState(false);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, []);
  return <>
    {open && <section className="dock-panel" role="dialog" aria-label="CATS Assistant"><header><span className="orb sm"><Icon name="sparkle" size={18} /></span><div><b>CATS Assistant</b><small>Answers within your role</small></div><button className="iconbtn" onClick={() => setOpen(false)} aria-label="Close assistant"><Icon name="x" size={18} /></button></header><AssistantChat onNavigate={() => setOpen(false)} /></section>}
    <button className={`dock-fab ${open ? "hide" : ""}`} onClick={() => setOpen(true)} aria-label="Open the CATS Assistant"><Icon name="sparkle" size={22} /><span>Ask CATS</span></button>
  </>;
}
