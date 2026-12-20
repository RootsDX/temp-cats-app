import { useEffect, useState } from "react";
import { api } from "./api";
import { useApp } from "./ctx";
export const ROOTSDX_LOGO = "/brand/rootsdx-logo.png", ROOTSDX_ICON = "/brand/rootsdx-icon.png";
/** The product owner's identity (name, link, logo, icon). The System Admin can replace the RootsDX defaults; it is read before sign-in so the login page uses it too. */
export interface BadgeCfg { enabled: boolean; text: string; hasLogo: boolean }
export interface Platform { name: string; url: string; hasLogo: boolean; hasIcon: boolean; side: BadgeCfg; footer: BadgeCfg; version: string | null }
export const ROOTSDX_BADGE = "/brand/rootsdx-badge.png";
let platform: Platform = { name: "RootsDX Consulting", url: "https://www.rootsdx.africa/", hasLogo: false, hasIcon: false, side: { enabled: true, text: "Powered by", hasLogo: false }, footer: { enabled: true, text: "Powered by", hasLogo: false }, version: null };
const subs = new Set<() => void>(); let loaded = false;
export async function refreshPlatform() { try { platform = await api<Platform>("/platform-brand"); subs.forEach((f) => f()); } catch { /* keep the defaults */ } }
export function usePlatform() {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((x) => x + 1); subs.add(f); if (!loaded) { loaded = true; void refreshPlatform(); } return () => { subs.delete(f); }; }, []);
  const v = encodeURIComponent(platform.version ?? "");
  return { ...platform, sideSrc: platform.side.hasLogo ? `/api/platform-brand/badge/side?v=${v}` : ROOTSDX_BADGE, footerSrc: platform.footer.hasLogo ? `/api/platform-brand/badge/footer?v=${v}` : ROOTSDX_BADGE, logoSrc: platform.hasLogo ? `/api/platform-brand/logo?v=${v}` : ROOTSDX_LOGO, iconSrc: platform.hasIcon ? `/api/platform-brand/icon?v=${v}` : platform.hasLogo ? null : ROOTSDX_ICON, iconOrLogo: platform.hasIcon ? `/api/platform-brand/icon?v=${v}` : platform.hasLogo ? `/api/platform-brand/logo?v=${v}` : ROOTSDX_ICON };
}
/** Before sign-in, and for a client that has not uploaded a logo, the product carries the RootsDX identity; after sign-in a client sees its own logo. */
export function Logo({ size = 30, compact }: { size?: number; compact?: boolean }) {
  const { brand } = useApp(); const pf = usePlatform(); const [bad, setBad] = useState<string | null>(null);
  const q = `v=${encodeURIComponent(brand.version ?? "")}${brand.portal ? `&portal=${encodeURIComponent(brand.portal)}` : ""}`;
  const own = brand.logoUrl ?? (brand.hasLogo ? `/api/branding/logo?${q}` : null);
  const fav = brand.faviconUrl ?? (brand.hasFavicon ? `/api/branding/favicon?${q}` : null);
  if (compact) { const src = fav ?? (own ? own : pf.iconOrLogo); return <img src={src} alt="" width={size} height={size} style={{ objectFit: "contain", borderRadius: 9, background: fav || own ? "#fff" : "transparent", padding: fav || own ? 2 : 0 }} onError={(e) => { (e.target as HTMLImageElement).src = ROOTSDX_ICON; }} />; }
  if (own && bad !== own) return <img src={own} alt={`${brand.appName} logo`} onError={() => setBad(own)} style={{ height: size, maxWidth: size * 4.6, objectFit: "contain", background: "#fff", borderRadius: 9, padding: "3px 6px" }} />;
  return <img src={pf.logoSrc} alt={pf.name} style={{ height: size, maxWidth: size * 3.6, objectFit: "contain" }} />;
}

/** The RootsDX mark on its own, used when the menu is collapsed. */
export function RootsMark({ size = 24 }: { size?: number }) { const pf = usePlatform(); if (!pf.iconSrc) return null; return <img src={pf.iconSrc} alt={pf.name} height={size} style={{ height: size, width: "auto", maxWidth: size * 3.2, minWidth: size, objectFit: "contain" }} />; }

/** The "Powered by RootsDX Consulting" pill: a dark rounded plate tinted with the client's brand colour. */
/** Bottom-left of the menu. The System Admin sets the platform default, and can switch it off or change its text and logo for one client from that client's Branding page. */
export function PoweredBy({ collapsed }: { collapsed?: boolean }) {
  const pf = usePlatform(); const { brand } = useApp(); const cb = brand.badge;
  if (!pf.side.enabled || cb?.enabled === false) return null;
  const text = cb?.text ?? pf.side.text; const src = cb?.hasLogo ? `/api/branding/badge?v=${encodeURIComponent(brand.version ?? "")}${brand.portal ? `&portal=${encodeURIComponent(brand.portal)}` : ""}` : pf.sideSrc;
  return <a className={`powered-side ${collapsed ? "mini" : ""}`} href={pf.url} target="_blank" rel="noopener noreferrer" aria-label={`${text} ${pf.name}`} title={`${text} ${pf.name}`}>
    {!collapsed && text && <small>{text}</small>}<img className="pb-logo" src={src} alt={pf.name} /></a>;
}
/** Bottom-right of the sign-in and set-password screens, which have no menu. */
export function PoweredByFooter() {
  const pf = usePlatform(); if (!pf.footer.enabled) return null;
  return <footer className="powered powered-right"><a href={pf.url} target="_blank" rel="noopener noreferrer" aria-label={`${pf.footer.text} ${pf.name}`}>{pf.footer.text && <small>{pf.footer.text}</small>}<img className="pb-logo" src={pf.footerSrc} alt={pf.name} /></a></footer>;
}
