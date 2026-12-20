import { setRegional, setRates } from "./ui";
import { applyThemeColour } from "./colour";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, getToken, setToken, setUnauthorisedHandler } from "./api";
import { clearLocal, flush, migratePlain, onQueueChange, pendingCount, refreshIndex } from "./offline";
import { createVault, destroyVault, isUnlocked, lockVault, onVaultChange, restoreVault, unlockVault, vaultExists } from "./vault";

export interface Brand { appName: string; hasLogo: boolean; hasFavicon: boolean; version: string | null; logoUrl?: string | null; faviconUrl?: string | null; themeColor?: string | null; portal?: string; badge?: { enabled: boolean; text: string | null; hasLogo: boolean } }
export interface Me { assistant?: boolean; isSystem?: boolean; portal?: { id: string; name: string; sector: "oil_gas" | "fmcg" | "manufacturing"; slug: string } | null; themeColor?: string | null; mustChangePassword?: boolean; mfaSetupRequired?: boolean; id: string; email: string; name: string; assignments: { role: string; roleLabel: string; scopeName: string }[]; permissions: string[]; flags?: Record<string, boolean>; regional?: { dateFormat: string; currency: string; language: string; timezone?: string } }
export type Presence = "online" | "away" | "busy" | "offline";
export type VaultState = "none" | "locked" | "open";
interface Ctx { presence: Presence; setPresence(p: Presence): void; vault: VaultState; setupVault(pass: string): Promise<void>; unlockOffline(pass: string): Promise<void>; eraseOffline(): Promise<void>; me: Me | null; loading: boolean; online: boolean; pending: number; login(e: string, p: string): Promise<{ mfaToken?: string }>; verifyMfa(t: string, code: string): Promise<void>; completeLogin(token: string, wipe?: boolean): Promise<void>; logout(): void; can(a: string): boolean; syncNow(): Promise<number>; toast(m: string, kind?: "ok" | "err"): void; toasts: { id: number; m: string; kind: string }[]; brand: Brand; refreshBrand(slug?: string): Promise<void>; refreshMe(): Promise<void>; enterPortal(clientId: string | null): Promise<void> }
const C = createContext<Ctx>(null as any);
export let fxCodes: string[] = []; const setFxCodes = (c: string[]) => { fxCodes = c; };
export const useApp = () => useContext(C);

export function Provider({ children }: { children: ReactNode }) {
  const [me, setMeRaw] = useState<Me | null>(null);
  const setMe = useCallback((m: Me | null) => { if (m?.regional) setRegional(m.regional); setMeRaw(m); }, []);
  const [loading, setLoading] = useState(!!getToken());
  const [online, setOnline] = useState(navigator.onLine);
  const [pending, setPending] = useState(0);
  const [brand, setBrand] = useState<Brand>({ appName: "CATS", hasLogo: false, hasFavicon: false, version: null });
  const portalRef = useRef<string>(new URLSearchParams(location.search).get("portal") ?? ""); // the sign-in page shows RootsDX unless a client link (?portal=slug) is used
  const refreshBrand = useCallback(async (slug?: string) => { if (slug !== undefined) portalRef.current = slug; try { const b = await api<Brand>(`/branding${portalRef.current ? `?portal=${encodeURIComponent(portalRef.current)}` : ""}`); setBrand({ ...b, portal: portalRef.current }); } catch { /* keep last */ } }, []);
  useEffect(() => { if (me) api<any>("/fx").then((d) => { setRates(d.rates); setFxCodes(Object.keys(d.rates).sort()); }).catch(() => {}); }, [me?.id]); // eslint-disable-line
  const refreshMe = useCallback(async () => { setMe(await api<Me>("/me")); }, []);
  useEffect(() => { void refreshBrand(); }, [refreshBrand]);
  useEffect(() => { if (me?.portal?.slug && me.portal.slug !== portalRef.current) void refreshBrand(me.portal.slug); }, [me?.portal?.slug, refreshBrand]);
  useEffect(() => { applyThemeColour(me ? (me.themeColor ?? null) : (brand.themeColor ?? null)); }, [me, me?.themeColor, brand.themeColor]);
  useEffect(() => { // apply admin-configured favicon and title
    document.title = `${brand.appName || "CATS"} – Critical Asset Tracking System`;
    let l = document.querySelector<HTMLLinkElement>("link[rel~='icon']"); if (!l) { l = document.createElement("link"); l.rel = "icon"; document.head.appendChild(l); }
    l.href = brand.faviconUrl ? brand.faviconUrl : brand.hasFavicon ? `/api/branding/favicon?v=${encodeURIComponent(brand.version ?? "")}` : "/brand/rootsdx-favicon.png"; l.removeAttribute("type");
  }, [brand]);
  const [toasts, setToasts] = useState<{ id: number; m: string; kind: string }[]>([]);

  const toast = useCallback((m: string, kind: "ok" | "err" = "ok") => { const id = Date.now() + Math.random(); setToasts((t) => [...t, { id, m, kind }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000); }, []);
  const [vault, setVault] = useState<VaultState>("none");
  const readVault = useCallback((id?: string) => { const u = id ?? me?.id; setVault(!u ? "none" : isUnlocked(u) ? "open" : vaultExists(u) ? "locked" : "none"); }, [me?.id]);
  useEffect(() => { let live = true; (async () => { if (me) { await restoreVault(me.id); if (live) readVault(me.id); } else setVault("none"); })(); return () => { live = false; }; }, [me?.id, readVault]); // eslint-disable-line
  useEffect(() => onVaultChange(() => readVault()), [readVault]);
  useEffect(() => { // lock after 15 minutes without use; the session itself stays signed in, but local data cannot be read
    if (vault !== "open") return; let t = setTimeout(lockVault, 15 * 60_000); const bump = () => { clearTimeout(t); t = setTimeout(lockVault, 15 * 60_000); };
    const ev = ["pointerdown", "keydown", "visibilitychange"]; ev.forEach((e) => addEventListener(e, bump)); return () => { clearTimeout(t); ev.forEach((e) => removeEventListener(e, bump)); };
  }, [vault]);
  const setupVault = async (pass: string) => { await createVault(me!.id, pass); await migratePlain(me!.id); };
  const unlockOffline = async (pass: string) => { await unlockVault(me!.id, pass); await migratePlain(me!.id); };
  const eraseOffline = async () => { await clearLocal(); destroyVault(me?.id); readVault(); await refreshPending(); };
  const refreshPending = useCallback(async (id = me?.id) => { if (id) setPending(await pendingCount(id)); }, [me?.id]);

  useEffect(() => { setUnauthorisedHandler(() => { setMe(null); toast("Your session has ended. Sign in again.", "err"); }); }, [toast]);
  useEffect(() => { if (getToken()) api<Me>("/me").then(setMe).catch(() => {}).finally(() => setLoading(false)); }, []);
  useEffect(() => { const on = () => setOnline(true), off = () => setOnline(false); addEventListener("online", on); addEventListener("offline", off); return () => { removeEventListener("online", on); removeEventListener("offline", off); }; }, []);
  useEffect(() => onQueueChange(() => void refreshPending()), [refreshPending]);
  useEffect(() => { void refreshPending(); }, [me?.id, refreshPending]);

  const syncNow = useCallback(async () => { if (!me || vault !== "open") return 0; void refreshIndex(me.id); const r = await flush(me.id); await refreshPending(); return r.sent; }, [me, vault, refreshPending]);
  useEffect(() => { // sync automatically on reconnect and periodically while online
    if (!me || !online) return;
    void syncNow().then((n) => n && toast(`${n} offline change${n > 1 ? "s" : ""} synced.`));
    const t = setInterval(() => void syncNow(), 60_000); return () => clearInterval(t);
  }, [me, online, syncNow, toast]);

  const [presence, setPresenceRaw] = useState<Presence>("online");
  const setPresence = useCallback((p: Presence) => { setPresenceRaw(p); if (me) { try { sessionStorage.setItem(`cats.presence.${me.id}`, p); } catch { /* ignore */ } void api("/me/presence", { method: "PUT", body: { status: p } }).catch(() => {}); } }, [me]);
  useEffect(() => { // signing in with a connection means Online; a later choice survives a page refresh in the same session
    if (!me) return; let p: Presence = "online"; try { const v = sessionStorage.getItem(`cats.presence.${me.id}`) as Presence | null; if (v && ["online", "away", "busy", "offline"].includes(v)) p = v; } catch { /* ignore */ }
    setPresenceRaw(p); if (navigator.onLine) void api("/me/presence", { method: "PUT", body: { status: p } }).catch(() => {});
  }, [me?.id]); // eslint-disable-line
  const completeLogin = async (token: string, wipe = false) => {
    if (wipe) { await clearLocal(); destroyVault(); } // an administrator asked for this device's offline data to be erased
    try { sessionStorage.removeItem(`cats.presence.${me?.id}`); } catch { /* ignore */ }
    setToken(token); if (wipe) await api("/auth/wipe-ack", { method: "POST", body: {} }).catch(() => {});
    setMe(await api<Me>("/me"));
  };
  const login = async (email: string, password: string) => { const r = await api<{ token?: string; wipe?: boolean; mfaRequired?: boolean; mfaToken?: string }>("/auth/login", { method: "POST", body: { email, password } }); if (r.mfaRequired) return { mfaToken: r.mfaToken }; await completeLogin(r.token!, r.wipe); return {}; };
  const verifyMfa = async (mfaToken: string, code: string) => { const r = await api<{ token: string; wipe?: boolean }>("/auth/mfa/verify", { method: "POST", body: { mfaToken, code } }); await completeLogin(r.token, r.wipe); };
  const logout = () => { const id = me?.id; const tok = getToken(); setMe(null); void refreshBrand(""); try { sessionStorage.removeItem(`cats.presence.${id}`); } catch { /* ignore */ }
    void (async () => { await api("/me/presence", { method: "PUT", body: { status: "offline" } }).catch(() => {}); await api("/auth/logout", { method: "POST" }).catch(() => {}); if (getToken() === tok) setToken(null); })(); void clearLocal(); destroyVault(id); }; // shared devices: no residual data after sign-out
  const enterPortal = async (clientId: string | null) => { const r = await api<{ token: string }>("/system/portal", { method: "POST", body: { clientId } }); setToken(r.token); const m = await api<Me>("/me"); setMe(m); await refreshBrand(m.portal?.slug ?? ""); };
  const can = (a: string) => !!me?.permissions.includes(a);
  return <C.Provider value={{ presence, setPresence, vault, setupVault, unlockOffline, eraseOffline, me, loading, online, pending, login, verifyMfa, completeLogin, logout, can, syncNow, toast, toasts, brand, refreshBrand, refreshMe, enterPortal }}>{children}</C.Provider>;
}
