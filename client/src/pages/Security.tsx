import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Card, Field } from "../ui";

export default function Security() {
  const { toast, refreshMe, me } = useApp(); const [st, setSt] = useState<any>(null); const [setup, setSetup] = useState<any>(null); const [code, setCode] = useState(""); const [codes, setCodes] = useState<string[] | null>(null); const [off, setOff] = useState({ password: "", code: "" });
  const load = useCallback(() => api<any>("/auth/mfa/status").then(setSt).catch((e) => toast(e.message, "err")), [toast]);
  useEffect(() => { void load(); }, [load]);
  if (!st) return <p>Loading…</p>;
  const act = async (fn: () => Promise<any>) => { try { await fn(); } catch (e: any) { toast(e.message, "err"); } };
  return (
    <>
      <h2>Account security</h2>
      {me?.mfaSetupRequired && <div className="banner warn">Your role requires two-factor sign-in. Set it up below to continue using CATS.</div>}
      <Card title={<>Two-factor sign-in: {st.enabled ? <span className="txt-ok">On</span> : <span className="txt-warn">Off</span>}</>}>
        {codes ? <><div className="banner warn"><b>Save these recovery codes now.</b> Each works once if you lose your phone. They will not be shown again.</div><pre>{codes.join("\n")}</pre><button className="btn primary" onClick={() => { setCodes(null); void load(); void refreshMe(); }}>I have saved them</button></>
          : st.enabled ? <>
            <p>{st.recoveryCodesLeft} recovery code{st.recoveryCodesLeft === 1 ? "" : "s"} left.</p>
            {st.required ? <p className="muted">Your role requires two-factor sign-in, so it cannot be turned off.</p> :
              <form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api("/auth/mfa/disable", { method: "POST", body: off }); toast("Two-factor sign-in turned off. Sign in again."); location.reload(); }); }}>
                <Field label="Password"><input type="password" required value={off.password} onChange={(e) => setOff({ ...off, password: e.target.value })} /></Field>
                <Field label="Current code"><input required value={off.code} onChange={(e) => setOff({ ...off, code: e.target.value })} /></Field><button className="btn danger">Turn off</button></form>}</>
          : !setup ? <><p>Add a second step to sign-in using an authenticator app (Microsoft Authenticator, Google Authenticator, 1Password and similar).</p><button className="btn primary" onClick={() => act(async () => setSetup(await api("/auth/mfa/begin", { method: "POST", body: {} })))}>Set up</button></>
            : <form className="form" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await api<any>("/auth/mfa/enable", { method: "POST", body: { code } }); setCodes(r.recoveryCodes); setSetup(null); setCode(""); }); }}>
              <p>1. Scan this code with your authenticator app, or type the key by hand.</p><img src={setup.qr} alt="QR code for your authenticator app" width={220} height={220} /><p><code>{setup.secret}</code></p>
              <Field label="2. Enter the 6-digit code it shows"><input inputMode="numeric" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value)} autoFocus /></Field><button className="btn primary">Turn on</button></form>}
      </Card>
    </>
  );
}
