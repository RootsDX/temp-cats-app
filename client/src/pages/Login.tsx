import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useApp } from "../ctx";
import { Logo } from "../Brand";
import { Icon } from "../components/Icons";

export default function Login() {
  const { login, verifyMfa, brand, refreshBrand } = useApp(); const [sp] = useSearchParams();
  const [email, setEmail] = useState(""); const [password, setPassword] = useState(""); const [err, setErr] = useState(sp.get("sso_error") ?? ""); const [busy, setBusy] = useState(false);
  const [mfa, setMfa] = useState<string | null>(null); const [code, setCode] = useState(""); const [sso, setSso] = useState<{ enabled: boolean; name?: string; saml?: { enabled: boolean; name?: string } }>({ enabled: false });
  useEffect(() => { const p = sp.get("portal"); if (p) void refreshBrand(p); }, [sp, refreshBrand]);
  useEffect(() => { fetch("/api/auth/sso/config").then((r) => r.json()).then(setSso).catch(() => {}); }, []);
  const [show, setShow] = useState(false); const [shake, setShake] = useState(0); const [tick, setTick] = useState(0); const art = useRef<HTMLElement>(null);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 3400); return () => clearInterval(t); }, []);
  useEffect(() => { if (err) setShake((n) => n + 1); }, [err]);
  const move = (e: React.PointerEvent) => { const r = art.current?.getBoundingClientRect(); if (!r) return; art.current!.style.setProperty("--mx", String(((e.clientX - r.left) / r.width - 0.5).toFixed(3))); art.current!.style.setProperty("--my", String(((e.clientY - r.top) / r.height - 0.5).toFixed(3))); };
  const cards = [{ i: "maintenance", t: "Pressure vessel PV-204", s: "Inspection due in 12 days", c: "warn" }, { i: "approvals", t: "Transfer approved", s: "Generator G-17 → Port Harcourt base", c: "ok" }, { i: "alerts", t: "Calibration certificate", s: "Expires in 5 days: renewal started", c: "bad" }, { i: "chemicals", t: "Chemical stock", s: "Biocide drum received and logged", c: "ok" }, { i: "sync", t: "Back online", s: "14 offline changes synced", c: "ok" }] as const;
  const demo = ["admin", "ng.admin", "ops.head", "segun.balogun", "hse", "approver", "auditor"];
  const go = (fn: () => Promise<void>) => async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setErr(""); try { await fn(); } catch (x: any) { setErr(x.message); } finally { setBusy(false); } };
  return (
    <div className="login split">
      <aside className="login-art" ref={art} onPointerMove={move} aria-label="About the platform">
        <div className="mesh" /><div className="orb o1" /><div className="orb o2" /><div className="orb o3" />
        <div className="art-stage"><svg className="art-ring" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="84" className="t" /><circle cx="100" cy="100" r="84" className="a" /><circle cx="100" cy="100" r="62" className="t" /><circle cx="100" cy="100" r="62" className="b" /><circle cx="100" cy="100" r="40" className="t" /><circle cx="100" cy="100" r="40" className="c" /></svg></div>
        <div className="art-copy">{brand.appName && brand.appName !== "CATS" && <div className="art-brand"><b>{brand.appName}</b></div>}
          <h1>{"Know what every critical asset needs before it is overdue.".split(" ").map((w, i) => <span key={i} className="w" style={{ animationDelay: `${180 + i * 70}ms` }}>{w}&nbsp;</span>)}</h1>
          <ul><li style={{ animationDelay: "900ms" }}>Licences, certificates and chemical stock in one register.</li><li style={{ animationDelay: "1050ms" }}>Keeps working at the plant gate and syncs when you are back online.</li><li style={{ animationDelay: "1200ms" }}>Every change checked by a second person and logged.</li></ul></div>
        <div className="float-cards" aria-hidden="true">{cards.map((c, n) => { const pos = (n - (tick % cards.length) + cards.length) % cards.length; return <div key={n} className={`fcard p${Math.min(pos, 3)} ${c.c}`}><span className="fi"><Icon name={c.i} size={18} /></span><span><b>{c.t}</b><small>{c.s}</small></span></div>; })}</div>
      </aside>
      <div className="login-pane">
      {mfa ? (
        <form key={shake} className={shake ? "shake" : ""} onSubmit={go(() => verifyMfa(mfa, code))}>
          <h2 className="login-h">Two-step check</h2><p>Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
          <label className="field"><span>Code</span><input value={code} onChange={(e) => setCode(e.target.value)} autoFocus required autoComplete="one-time-code" inputMode="text" /></label>
          {err && <div className="banner bad" role="alert">{err}</div>}
          <button className="btn primary" disabled={busy}>{busy ? "Checking…" : "Verify"}</button>
          <button type="button" className="link" onClick={() => { setMfa(null); setCode(""); setErr(""); }}>Back to sign in</button>
        </form>
      ) : (
        <form key={shake} className={shake ? "shake" : ""} onSubmit={go(async () => { const r = await login(email, password); if (r.mfaToken) { setMfa(r.mfaToken); setCode(""); } })}>
          <h2 className="login-h">Sign in</h2><p>Use your work email and password.</p>
          <label className="field"><span>Email</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus required /></label>
          <label className="field pw"><span>Password</span><input type={show ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)} required /><button type="button" className="eye" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"}>{show ? "Hide" : "Show"}</button></label>
          {err && <div className="banner bad" role="alert">{err}</div>}
          <button className="btn primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
          {sso.enabled && <a className="btn" href="/api/auth/sso/start">Sign in with {sso.name}</a>}
          {sso.saml?.enabled && <a className="btn" href="/api/auth/saml/start">Sign in with {sso.saml.name}</a>}
          <small><Link to="/forgot">Forgot your password?</Link></small>
          {import.meta.env.DEV && <div className="demo"><small>Demo accounts (password <code>Cats@2026!</code>):</small><div><button type="button" className="chip" onClick={() => { setEmail("system@rootsdx.example"); setPassword("Cats@2026!"); }}>system admin</button>{demo.map((d) => <button type="button" key={d} className="chip" onClick={() => { setEmail(`${d}@heirs.example`); setPassword("Cats@2026!"); }}>{d}</button>)}</div></div>}
        </form>)}
      </div>
    </div>
  );
}
