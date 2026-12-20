import { useLayoutEffect, useRef } from "react";
import { Link, useLocation } from "react-router-dom";
import { Icon } from "./Icons";
import type { Leaf } from "../nav";

export const leafOn = (to: string, pathname: string, search: string) => {
  const [p, q] = to.split("?"); if (p !== pathname) return false; const w = new URLSearchParams(q ?? ""), h = new URLSearchParams(search); return ["type", "category", "class"].every((k) => (w.get(k) ?? null) === (h.get(k) ?? null));
};
/** Horizontal menu with a sliding highlight. Used at the top of each page for the pages that belong together. */
export default function Tabs({ tabs, counts, label }: { tabs: Leaf[]; counts?: Record<string, number | undefined>; label: string }) {
  const { pathname, search } = useLocation(); const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { const el = box.current; if (!el) return; const a = el.querySelector<HTMLElement>("a.on"); if (a) { el.style.setProperty("--tx", `${a.offsetLeft}px`); el.style.setProperty("--tw", `${a.offsetWidth}px`); el.style.setProperty("--to", "1"); a.scrollIntoView({ block: "nearest", inline: "nearest" }); } else el.style.setProperty("--to", "0"); });
  return <nav className="navtabs" aria-label={label} ref={box}><span className="tab-ind" aria-hidden />
    {tabs.map((t) => { const on = leafOn(t.to, pathname, search); const n = counts?.[t.to]; return <Link key={t.to} to={t.to} className={on ? "on" : ""} aria-current={on ? "page" : undefined}>{t.icon && <Icon name={t.icon} size={16} />}<span>{t.label}</span>{n != null && n > 0 && <b className="tabn">{n}</b>}</Link>; })}
  </nav>;
}
