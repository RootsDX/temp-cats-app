import { useState } from "react";
import { useApp } from "./ctx";
import { Logo } from "./Brand";
import { strengthProblem } from "./vault";

/** Shown instead of the app until the offline passcode is created or entered. */
export default function VaultGate() {
  const { vault, setupVault, unlockOffline, eraseOffline, logout, brand, pending, me } = useApp();
  const [p1, setP1] = useState(""); const [p2, setP2] = useState(""); const [err, setErr] = useState(""); const [busy, setBusy] = useState(false); const [confirmErase, setConfirmErase] = useState(false);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(""); try { await fn(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  return (
    <div className="login"><div className="loginform">
      <div className="loginlogo">{brand.hasLogo ? <Logo size={44} /> : null}</div>
      {vault === "none" ? (
        <form onSubmit={(e) => { e.preventDefault(); if (p1 !== p2) return setErr("The two passcodes do not match."); const w = strengthProblem(p1); if (w) return setErr(w); void run(() => setupVault(p1)); }}>
          <h1>Protect offline data</h1>
          <p>{me?.name}, this device keeps a copy of your assets so you can work without signal. Choose a passcode to lock that copy. It stays on this device, and we cannot recover it.</p>
          <label className="field"><span>Offline passcode (8+ characters)</span><input type="password" value={p1} onChange={(e) => setP1(e.target.value)} autoFocus required autoComplete="new-password" /></label>
          <label className="field"><span>Repeat passcode</span><input type="password" value={p2} onChange={(e) => setP2(e.target.value)} required autoComplete="new-password" /></label>
          {err && <div className="banner bad" role="alert">{err}</div>}
          <button className="btn primary" disabled={busy}>{busy ? "Locking…" : "Protect this device"}</button>
          <small>The app locks itself after 15 minutes without use. It can be different from your sign-in password.</small>
        </form>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void run(() => unlockOffline(p1)); }}>
          <h1>Offline data locked</h1>
          <p>Enter your offline passcode to continue.{pending > 0 && <> {pending} change{pending === 1 ? " is" : "s are"} waiting on this device to upload.</>}</p>
          <label className="field"><span>Offline passcode</span><input type="password" value={p1} onChange={(e) => setP1(e.target.value)} autoFocus required autoComplete="current-password" /></label>
          {err && <div className="banner bad" role="alert">{err}</div>}
          <button className="btn primary" disabled={busy}>{busy ? "Unlocking…" : "Unlock"}</button>
          {!confirmErase ? <button type="button" className="link" onClick={() => setConfirmErase(true)}>Forgot the passcode?</button> :
            <div className="banner warn">Erasing removes this device's offline copy{pending > 0 ? ` and ${pending} change${pending === 1 ? "" : "s"} that ${pending === 1 ? "has" : "have"} not uploaded yet` : ""}. Your data on the server is not affected.
              <div className="row"><button type="button" className="btn danger" onClick={() => void run(async () => { await eraseOffline(); setP1(""); setConfirmErase(false); })}>Erase and set a new passcode</button><button type="button" className="btn" onClick={() => setConfirmErase(false)}>Cancel</button></div></div>}
          <button type="button" className="link" onClick={logout}>Sign out</button>
        </form>)}
    </div></div>
  );
}
