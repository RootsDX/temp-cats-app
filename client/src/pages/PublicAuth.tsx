import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useApp } from "../ctx";
import { Logo } from "../Brand";

const Shell = ({ title, children }: { title: string; children: React.ReactNode }) => { const { brand } = useApp(); return <div className="login"><div className="loginform">{/* same look as sign-in */}<div className="loginlogo">{brand.hasLogo ? <Logo size={44} /> : null}</div><h1>{title}</h1>{children}</div></div>; };

export function Forgot() {
  const [email, setEmail] = useState(""); const [msg, setMsg] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  return <Shell title="Reset your password">
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(""); try { setMsg((await api<any>("/auth/forgot", { method: "POST", body: { email } })).message); } catch (x: any) { setErr(x.message); } finally { setBusy(false); } }}>
      {msg ? <div className="banner">{msg}</div> : <>
        <p>Enter your work email. If it matches an account, we will send a link that is valid for one hour.</p>
        <label className="field"><span>Email</span><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></label>
        {err && <div className="banner bad" role="alert">{err}</div>}<button className="btn primary" disabled={busy}>Send reset link</button></>}
      <small><Link to="/">Back to sign in</Link></small></form></Shell>;
}

export function SetPassword() {
  const [sp] = useSearchParams(); const token = sp.get("token") ?? ""; const nav = useNavigate();
  const [pw, setPw] = useState(""); const [pw2, setPw2] = useState(""); const [err, setErr] = useState(""); const [done, setDone] = useState(false); const [busy, setBusy] = useState(false);
  return <Shell title="Choose a password">
    {done ? <><div className="banner">Your password is set. You can sign in now.</div><button className="btn primary" onClick={() => nav("/")}>Go to sign in</button></> :
      <form onSubmit={async (e) => { e.preventDefault(); if (pw !== pw2) return setErr("The two passwords do not match."); setBusy(true); setErr(""); try { await api("/auth/set-password", { method: "POST", body: { token, password: pw } }); setDone(true); } catch (x: any) { setErr(x.message); } finally { setBusy(false); } }}>
        <p>At least 10 characters, with upper case, lower case and a number.</p>
        <label className="field"><span>New password</span><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required autoFocus autoComplete="new-password" /></label>
        <label className="field"><span>Confirm password</span><input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} required autoComplete="new-password" /></label>
        {err && <div className="banner bad" role="alert">{err}</div>}<button className="btn primary" disabled={busy || !token}>Set password</button></form>}
  </Shell>;
}

/** Landing page after single sign-on: the server puts the session token in the URL fragment (never sent to servers or logged). */
export function SsoComplete() {
  const { completeLogin } = useApp(); const nav = useNavigate(); const [err, setErr] = useState("");
  useEffect(() => { const p = new URLSearchParams(location.hash.slice(1)); history.replaceState(null, "", "/sso-complete"); const t = p.get("token"); if (!t) { setErr("Sign-in did not complete."); return; } completeLogin(t, p.get("wipe") === "1").then(() => nav("/", { replace: true })).catch((e) => setErr(e.message)); }, []); // eslint-disable-line
  return <Shell title="Signing you in…">{err && <><div className="banner bad">{err}</div><Link to="/">Back to sign in</Link></>}</Shell>;
}
