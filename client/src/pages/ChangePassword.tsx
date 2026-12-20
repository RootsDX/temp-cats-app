import { useState } from "react";
import { api, setToken } from "../api";
import { useApp } from "../ctx";
import { Field } from "../ui";

export default function ChangePassword() {
  const { me, logout, refreshMe, toast, login } = useApp(); const [f, setF] = useState({ current: "", next: "", again: "" }); const [err, setErr] = useState("");
  const rules = [[f.next.length >= 10, "At least 10 characters"], [/[a-z]/.test(f.next) && /[A-Z]/.test(f.next), "Upper and lower case"], [/\d/.test(f.next), "A number"], [f.next === f.again && f.next !== "", "Both entries match"]] as [boolean, string][];
  return (
    <div className="login"><form onSubmit={async (e) => { e.preventDefault(); setErr("");
      try { await api("/auth/change-password", { method: "POST", body: { current: f.current, next: f.next } }); setToken(null); await login(me!.email, f.next); await refreshMe(); toast("Password changed."); } catch (x: any) { setErr(x.message); } }}>
      <h1>Set a new password</h1><p>{me?.mustChangePassword ? "Your account uses a temporary password. Choose your own to continue." : "Change your password."}</p>
      <Field label="Current (temporary) password"><input type="password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required autoFocus /></Field>
      <Field label="New password"><input type="password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required /></Field>
      <Field label="Repeat new password"><input type="password" value={f.again} onChange={(e) => setF({ ...f, again: e.target.value })} required /></Field>
      <ul className="rules">{rules.map(([ok, t]) => <li key={t} className={ok ? "ok" : ""}>{ok ? "✓" : "○"} {t}</li>)}</ul>
      {err && <div className="banner bad" role="alert">{err}</div>}
      <button className="btn primary" disabled={!rules.every((r) => r[0])}>Save password</button><button type="button" className="link" onClick={logout}>Sign out</button>
    </form></div>
  );
}
