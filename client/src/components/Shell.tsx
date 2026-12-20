import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { countUp } from "../countup";
import { useApp, type Presence } from "../ctx";
import { useTheme } from "../theme";
import { Logo, PoweredBy } from "../Brand";
import { displayCurrency, setDisplayCurrency } from "../ui";
import { GROUP_TITLE, SECTIONS, tabsFor, type Leaf, type Section } from "../nav";
import { Icon, type IconName } from "./Icons";
import CommandPalette, { type Dest } from "./CommandPalette";
import Tabs, { leafOn } from "./Tabs";
import PortalSwitcher from "./PortalSwitcher";
import InfoButton from "./InfoButton";
import AssistantDock from "./AssistantDock";

const PRESENCE: { id: Presence; label: string; hint: string }[] = [
  { id: "online", label: "Online", hint: "Available" }, { id: "away", label: "Away", hint: "Stepped out" }, { id: "busy", label: "Busy", hint: "Please do not disturb" }, { id: "offline", label: "Appear offline", hint: "Hidden from others" }];

interface NavItem { id: string; title: string; icon: IconName; to: string; paths: string[]; subs?: Leaf[]; badge?: number }
interface NavGroup { title?: string; items: NavItem[] }

export default function Shell({ children }: { children: ReactNode }) {
  const { me, online, pending, logout, can, presence, setPresence, brand } = useApp(); const { theme, toggle } = useTheme(); const loc = useLocation();
  useEffect(() => { const id = window.setTimeout(() => countUp(), 450); return () => window.clearTimeout(id); }, [loc.pathname]);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("cats.rail") === "1"; } catch { return false; } });
  const [drawer, setDrawer] = useState(false); const [pal, setPal] = useState(false); const [menu, setMenu] = useState(false); const [pres, setPres] = useState(false);
  const [openSecs, setOpenSecsRaw] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem("cats.nav.open") ?? "{}"); } catch { return {}; } });
  const setOpenSecs = (v: Record<string, boolean>) => { setOpenSecsRaw(v); try { localStorage.setItem("cats.nav.open", JSON.stringify(v)); } catch { /* ignore */ } };
  const [cats, setCats] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { if (me && !(me.isSystem && !me.portal)) api<any[]>("/categories").then((r) => setCats(r)).catch(() => {}); }, [me?.id, me?.portal?.id]); // eslint-disable-line
  const goTo = useNavigate(); const nav = useRef<HTMLElement>(null); const menuRef = useRef<HTMLDivElement>(null); const presRef = useRef<HTMLDivElement>(null);
  const isGlobal = !!me?.assignments.some((a) => a.role === "global_admin"); const isAdmin = !!me?.assignments.some((a) => ["global_admin", "country_admin"].includes(a.role));
  const f = me?.flags ?? {}; const sysOnly = !!me?.isSystem && !me?.portal; const inClientAsSystem = !!me?.isSystem && !!me?.portal;
  const okNeed = (n?: Leaf["need"]) => !n || (n === "global" ? isGlobal : n === "admin" ? isAdmin : n === "system" ? inClientAsSystem : n === "flag:spares_store" ? f.spares_store !== false : n === "flag:analytics_dashboard" ? f.analytics_dashboard !== false : true);
  const okLeaf = (l: Leaf) => okNeed(l.need) && (!l.perm || can(l.perm));
  const visible = (s: Section) => okNeed(s.need) && (!s.perm || can(s.perm)) && (s.leaves.length === 0 || s.leaves.some(okLeaf));

  const groups: NavGroup[] = useMemo(() => {
    if (sysOnly) return [{ items: [{ id: "system", title: "System console", icon: "org", to: "/system", paths: ["/system"] }] }];
    const LIC = ["licence", "rent", "drivers_licence"]; const assetCats = cats.filter((c) => !/chemical/i.test(c.id) && !LIC.includes(c.id));
    const licSubs = [{ to: "/licences", label: "All licences" }, { to: "/licences?class=regulatory", label: "Regulatory" }, { to: "/licences?class=equipment_operation", label: "Equipment operation" }, { to: "/licences?class=provider", label: "Provider" },
      ...(cats.some((c) => c.id === "rent") ? [{ to: "/licences?class=rent", label: "Rent and leases" }] : []), ...(cats.some((c) => c.id === "drivers_licence") ? [{ to: "/licences?class=drivers_licence", label: "Driver's licences" }] : [])];
    const item = (s: Section): NavItem => { const leaves = s.leaves.filter(okLeaf); return { id: s.id, title: s.title, icon: s.icon, to: leaves[0]?.to ?? s.to, paths: leaves.length ? leaves.map((l) => l.to.split("?")[0]) : [s.to], subs: s.id === "assets" && assetCats.length ? [{ to: "/assets", label: "All assets" }, ...assetCats.map((c) => ({ to: `/assets?category=${encodeURIComponent(c.id)}`, label: c.name }))] : s.id === "licences" ? licSubs : s.sidebarSub && leaves.length > 1 ? leaves : undefined, badge: s.id === "sync" ? pending : undefined }; };
    const of = (g: Section["group"]) => SECTIONS.filter((s) => s.group === g && visible(s)).map(item);
    const out: NavGroup[] = [];
    if (me?.isSystem) out.push({ items: [{ id: "system", title: "System console", icon: "org", to: "/system", paths: ["/system"] }] });
    out.push({ items: [{ id: "home", title: "Dashboard", icon: "dashboard", to: "/", paths: ["/"] }, ...of("home"), ...of("chemicals"), ...(me?.assistant ? [{ id: "assistant", title: "CATS Assistant", icon: "sparkle" as IconName, to: "/assistant", paths: ["/assistant"] }] : [])] });
    out.push({ title: GROUP_TITLE.operations, items: of("operations") });
    out.push({ title: GROUP_TITLE.insight, items: of("insight") }); out.push({ title: GROUP_TITLE.team, items: of("team") }); out.push({ title: GROUP_TITLE.admin, items: of("admin") });
    return out.filter((g) => g.items.length);
  }, [cats, f.spares_store, f.analytics_dashboard, can, pending, isAdmin, isGlobal, sysOnly, me?.isSystem, me?.assistant, inClientAsSystem]); // eslint-disable-line
  const fromLic = (loc.state as any)?.from === "licences" && loc.pathname.startsWith("/assets/");
  const isOn = (i: NavItem) => i.id === "licences" ? (loc.pathname === "/licences" || fromLic) : i.id === "assets" && fromLic ? false : i.to === "/" ? loc.pathname === "/" : i.paths.some((p) => loc.pathname === p || (p !== "/assets" && loc.pathname.startsWith(p + "/")) || (p === "/assets" && (loc.pathname === "/assets" || loc.pathname.startsWith("/assets/"))));
  const dests: Dest[] = useMemo(() => [...groups.flatMap((g) => g.items.flatMap((i) => [{ to: i.to, label: i.title, icon: i.icon }, ...(SECTIONS.find((s) => s.id === i.id)?.leaves.filter((l) => okLeaf(l) && l.to !== i.to).map((l) => ({ to: l.to, label: l.label, icon: (l.icon ?? i.icon) as IconName })) ?? [])])), { to: "/me/notifications", label: "My notifications", icon: "alerts" as IconName }, { to: "/security", label: "Security", icon: "lock" as IconName }], [groups]); // eslint-disable-line
  const tabs = !sysOnly && loc.pathname !== "/approvals" ? tabsFor(loc.pathname) : null;
  const shownTabs = tabs ? { ...tabs, tabs: tabs.tabs.filter((t) => okLeaf(t)) } : null;

  useLayoutEffect(() => { // sliding highlight under the active link
    const el = nav.current; if (!el) return; const a = el.querySelector<HTMLElement>("a.nav-main.active");
    if (a) { const y = a.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop; el.style.setProperty("--ind-y", `${y}px`); el.style.setProperty("--ind-h", `${a.offsetHeight}px`); el.style.setProperty("--ind-o", "1"); } else el.style.setProperty("--ind-o", "0");
  }, [loc.pathname, loc.search, collapsed, groups, drawer, openSecs]);
  useEffect(() => { const act = groups.flatMap((g) => g.items).find((i) => i.subs && isOn(i)); if (act) setOpenSecsRaw((o) => { if (o[act.id]) return o; const n = { ...o, [act.id]: true }; try { localStorage.setItem("cats.nav.open", JSON.stringify(n)); } catch { /* ignore */ } return n; }); }, [loc.pathname]); // eslint-disable-line
  useEffect(() => { setDrawer(false); setMenu(false); setPres(false); }, [loc.pathname, loc.search]);
  useEffect(() => { try { localStorage.setItem("cats.rail", collapsed ? "1" : "0"); } catch { /* ignore */ } }, [collapsed]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPal((p) => !p); } if (e.key === "Escape") { setMenu(false); setDrawer(false); setPres(false); } };
    const c = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false); if (presRef.current && !presRef.current.contains(e.target as Node)) setPres(false); };
    window.addEventListener("keydown", k); window.addEventListener("mousedown", c); return () => { window.removeEventListener("keydown", k); window.removeEventListener("mousedown", c); };
  }, []);
  const initials = (me?.name ?? "?").split(/\s+/).slice(0, 2).map((s) => s[0]).join("").toUpperCase();
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const shown: Presence = online ? presence : "offline"; const pl = online ? PRESENCE.find((p) => p.id === presence)!.label : "Offline";
  const showRail = collapsed && !drawer;
  const [alertN, setAlertN] = useState(0);
  useEffect(() => { if (!me) return; let live = true; const go = () => { if (document.hidden || !navigator.onLine) return; api<{ new: number }>("/alerts/count").then((r) => live && setAlertN(r.new)).catch(() => {}); }; go(); const t = window.setInterval(go, 60000); const v = () => go(); document.addEventListener("visibilitychange", v); return () => { live = false; window.clearInterval(t); document.removeEventListener("visibilitychange", v); }; }, [me?.id, loc.pathname]); // eslint-disable-line
  // The page title is written by each screen. After it we place the section tabs, and beside it the (i) button, so tabs always sit under the title.
  const [slots, setSlots] = useState<{ tabs: HTMLElement | null; info: HTMLElement | null }>({ tabs: null, info: null });
  useLayoutEffect(() => {
    const main = document.querySelector<HTMLElement>("main.page"); if (!main) return;
    const tabsEl = document.createElement("div"); tabsEl.className = "tabs-slot"; const infoEl = document.createElement("span"); infoEl.className = "info-slot";
    let raf = 0;
    const place = () => {
      const h = main.querySelector<HTMLElement>("h1,h2"); const host = h && !h.closest(".card,.modal,.navtabs") ? h : null;
      if (host) { if (infoEl.parentElement !== host) host.appendChild(infoEl); const row = host.closest(".head") ?? host; const after = row.parentElement === main || row.parentElement?.parentElement === main ? row : host; if (tabsEl.previousElementSibling !== after || tabsEl.parentElement !== after.parentElement) after.after(tabsEl); }
      else if (tabsEl.parentElement !== main) main.prepend(tabsEl);
    };
    const run = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(place); };
    place(); const mo = new MutationObserver(run); mo.observe(main, { childList: true, subtree: true });
    setSlots({ tabs: tabsEl, info: infoEl });
    return () => { mo.disconnect(); cancelAnimationFrame(raf); tabsEl.remove(); infoEl.remove(); setSlots({ tabs: null, info: null }); };
  }, [loc.pathname]);
  return (
    <div className={`shell ${collapsed ? "rail" : ""} ${drawer ? "drawer-open" : ""}`}>
      <div className="drawer-scrim" onClick={() => setDrawer(false)} />
      <aside className="side" aria-label="Main">
        <div className="side-top">
          <div className="brand">{showRail ? <Logo size={32} compact /> : <><Logo size={34} /><small>{brand.appName || "CATS"}</small></>}</div>
          <button className="rail-toggle" onClick={() => (drawer ? setDrawer(false) : setCollapsed(!collapsed))} aria-label={showRail ? "Expand menu" : "Collapse menu"} title={showRail ? "Expand menu" : "Collapse menu"} aria-expanded={!showRail}><Icon name="collapse" size={20} /></button>
        </div>
        <nav ref={nav} className="nav">
          <span className="nav-ind" aria-hidden />
          {groups.map((g, gi) => <div className="nav-group" key={gi}>{g.title && g.items.length > 0 && <div className="navhead">{g.title}</div>}
            {g.items.map((i) => { const on = isOn(i); const open = !!i.subs && (openSecs[i.id] ?? on) && !showRail; return <div className={`nav-item ${open ? "open" : ""}`} key={i.id}>
              <div className="nav-row"><Link to={i.to} className={`nav-main ${on ? "active" : ""}`} title={showRail ? i.title : undefined} aria-current={on ? "page" : undefined}><Icon name={i.icon} /><span className="nav-l">{i.title}</span>{!!i.badge && <span className="pill">{i.badge}</span>}</Link>
                {i.subs && !showRail && <button className="subtoggle" aria-label={`${open ? "Hide" : "Show"} ${i.title} submenu`} aria-expanded={open} onClick={() => setOpenSecs({ ...openSecs, [i.id]: !open })}><Icon name="down" size={16} /></button>}</div>
              {i.subs && <div className="subnav" aria-hidden={!open}><div>{i.subs.map((l) => <Link key={l.to} tabIndex={open ? 0 : -1} to={l.to} className={`nav-sub ${leafOn(l.to, loc.pathname, loc.search) ? "active" : ""}`}><i />{l.label}</Link>)}</div></div>}
            </div>; })}</div>)}
        </nav>
        <PoweredBy collapsed={showRail} />
      </aside>
      <div className="stage">
        <header className="topbar">
          <button className="iconbtn only-mobile" onClick={() => setDrawer(true)} aria-label="Open menu"><Icon name="menu" /></button>
          <button className="iconbtn scanbtn" onClick={() => goTo("/scan?camera=1")} aria-label="Scan a QR code" title="Scan a QR code"><Icon name="scan" size={18} /></button>
          <button className="searchbtn" onClick={() => setPal(true)} aria-label="Search and jump"><Icon name="search" size={18} /><span>Search assets and screens</span><kbd>{mac ? "⌘" : "Ctrl"} K</kbd></button>
          <div className="top-r">
            <PortalSwitcher />
            <div className="presence" ref={presRef}>
              <button className={`conn ${shown}`} onClick={() => setPres(!pres)} aria-haspopup="menu" aria-expanded={pres} aria-label={`Status: ${pl}. Change status`}>{online ? <i className={`dot ${presence}`} /> : <Icon name="wifioff" size={16} />}<b>{pl}</b>{pending > 0 && <em>{pending} to sync</em>}<Icon name="down" size={14} /></button>
              {pres && <div className="pop pres-pop" role="menu"><div className="pop-h"><b>Your status</b><small>{online ? "You are connected. Choose how you appear to others." : "No connection. You appear offline until you reconnect."}</small></div>
                {PRESENCE.map((p) => <button key={p.id} role="menuitemradio" aria-checked={presence === p.id} disabled={!online} onClick={() => { setPresence(p.id); setPres(false); }}><i className={`dot ${p.id}`} /><span><b>{p.label}</b><small>{p.hint}</small></span>{presence === p.id && <Icon name="check" size={16} />}</button>)}</div>}
            </div>
            <Link className="iconbtn bell" to="/alerts" aria-label={alertN ? `${alertN} new alerts` : "Alerts"} title="Alerts"><Icon name="alerts" />{alertN > 0 && <b className="bell-n">{alertN > 99 ? "99+" : alertN}</b>}</Link>
            <CurrencyPick /><button className="iconbtn" onClick={toggle} aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} title={theme === "dark" ? "Light theme" : "Dark theme"}><Icon name={theme === "dark" ? "sun" : "moon"} /></button>
            <div className="usermenu" ref={menuRef}>
              <button className="avatar" onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu} aria-label="Account menu">{initials}<i className={`dot ${shown}`} /></button>
              {menu && <div className="pop" role="menu"><div className="pop-h"><b>{me?.name}</b><small>{me?.email}</small>{me?.assignments.map((a, i) => <small key={i}>{a.roleLabel}, {a.scopeName}</small>)}</div>
                <Link role="menuitem" to="/me/notifications"><Icon name="alerts" size={18} />My notifications</Link><Link role="menuitem" to="/security"><Icon name="lock" size={18} />Security</Link>
                <button role="menuitem" onClick={logout}><Icon name="logout" size={18} />Sign out</button></div>}
            </div>
          </div>
        </header>
        {!online && <div className="offline-strip" role="status"><Icon name="wifioff" size={16} />You are offline. Changes are saved on this device and sync when you reconnect.{pending > 0 && ` ${pending} waiting.`}</div>}
        <main key={loc.pathname.split("/")[1] || "home"} className="page">
          {children}
          {slots.tabs && shownTabs && shownTabs.tabs.length > 1 && createPortal(<Tabs tabs={shownTabs.tabs} label={shownTabs.title} />, slots.tabs)}
          {slots.info && !sysOnly && createPortal(<InfoButton />, slots.info)}
        </main>
      </div>
      <CommandPalette open={pal} onClose={() => setPal(false)} dests={dests} />
      {me?.assistant && loc.pathname !== "/assistant" && <AssistantDock />}
    </div>
  );
}

/** Lets a person see every amount in another currency. Conversion is for display only and uses the rates the Global Admin keeps. */
function CurrencyPick() {
  const { me } = useApp(); const cur = displayCurrency() ?? "";
  const [fxCodes, setCodes] = useState<string[]>([]); useEffect(() => { api<any>("/fx").then((d) => setCodes(Object.keys(d.rates).sort())).catch(() => {}); }, []);
  if (fxCodes.length < 2) return null;
  return <select className="curpick" aria-label="Show amounts in" title="Show amounts in this currency" value={cur} onChange={(e) => setDisplayCurrency(e.target.value || null)}><option value="">As entered</option>{fxCodes.map((c) => <option key={c} value={c}>{c}</option>)}</select>;
}
