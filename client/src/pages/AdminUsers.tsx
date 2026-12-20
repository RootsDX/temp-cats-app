import { useCallback, useEffect, useState } from "react";
import { api, download, qs } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Empty, Field, label } from "../ui";

export default function AdminUsers() {
  const { me, toast } = useApp(); const [rows, setRows] = useState<any[] | null>(null); const [org, setOrg] = useState<any[]>([]); const [roles, setRoles] = useState<{ id: string }[]>([]);
  const [f, setF] = useState({ q: "", status: "", role: "" }); const [show, setShow] = useState(false); const [secret, setSecret] = useState<{ email: string; pw: string } | null>(null);
  const [nu, setNu] = useState({ email: "", name: "", role: "custodian", scopeUnitId: "" }); const [edit, setEdit] = useState<string | null>(null); const [add, setAdd] = useState({ role: "custodian", scopeUnitId: "" });
  const load = useCallback(() => api<any[]>("/admin/users" + qs(f)).then(setRows).catch((e) => toast(e.message, "err")), [f, toast]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { api<any[]>("/org").then(setOrg); api<any[]>("/admin/roles").then(setRoles); }, []);
  const run = async (fn: () => Promise<any>, ok: string) => { try { const r = await fn(); toast(ok); await load(); return r; } catch (e: any) { toast(e.message, "err"); } };
  const units = org;
  return (
    <>
      <div className="head"><h2>Users and roles</h2><div className="row">
        <ExportMenu onPick={(fmt) => download("/admin/users/export" + qs({ ...f, format: fmt })).catch((e) => toast(e.message, "err"))} />
        <button className="btn primary" onClick={() => setShow(!show)}>Add user</button></div></div>
      {secret && <div className="banner warn" role="alert"><b>Temporary password for {secret.email}:</b> <code>{secret.pw}</code> — shown once. The user must change it at first sign-in. <button className="link" onClick={() => { void navigator.clipboard?.writeText(secret.pw); toast("Copied."); }}>Copy</button> <button className="link" onClick={() => setSecret(null)}>Dismiss</button></div>}
      {show && <Card title="New user"><form className="form inline" onSubmit={async (e) => { e.preventDefault();
        const r = await run(() => api<any>("/admin/users", { method: "POST", body: { email: nu.email, name: nu.name, roles: [{ role: nu.role, scopeUnitId: nu.scopeUnitId }] } }), "User created."); if (r) { setSecret({ email: r.email, pw: r.temporaryPassword }); setShow(false); setNu({ ...nu, email: "", name: "" }); } }}>
        <Field label="Email *"><input type="email" required value={nu.email} onChange={(e) => setNu({ ...nu, email: e.target.value })} /></Field><Field label="Full name *"><input required minLength={2} value={nu.name} onChange={(e) => setNu({ ...nu, name: e.target.value })} /></Field>
        <Field label="Role *"><select value={nu.role} onChange={(e) => setNu({ ...nu, role: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{label(r.id)}</option>)}</select></Field>
        <Field label="Organisational scope *"><select required value={nu.scopeUnitId} onChange={(e) => setNu({ ...nu, scopeUnitId: e.target.value })}><option value="">Select…</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.type.replace("_", " ")})</option>)}</select></Field>
        <button className="btn primary">Create user</button></form></Card>}
      <div className="filters"><input placeholder="Search name or email…" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} aria-label="Search users" />
        <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status"><option value="">Any status</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="deactivated">Deactivated</option></select>
        <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} aria-label="Role"><option value="">Any role</option>{["global_admin", "country_admin", "dept_admin", "custodian", "compliance", "approver", "auditor"].map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></div>
      {!rows ? <p>Loading…</p> : rows.length === 0 ? <Empty>No users match.</Empty> : <div className="tablewrap"><table className="list"><thead><tr><th>User</th><th>Roles</th><th>Status</th><th /></tr></thead><tbody>{rows.map((u) => <>
        <tr key={u.id}><td><b>{u.name}</b><small>{u.email}</small></td><td>{u.roles.map((r: any) => <div key={r.id}>{r.roleLabel} <small style={{ display: "inline" }}>· {r.scopeName}</small></div>)}</td><td><Badge v={u.status} />{u.mustChangePassword && <small>temporary password</small>}</td>
          <td className="acts">{u.manageable ? <><button className="btn" onClick={() => setEdit(edit === u.id ? null : u.id)}>Roles</button>
            <details className="menu acts-menu" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.open = false; }}><summary className="btn">More</summary><div className="menu-items" onClick={(e) => { if ((e.target as HTMLElement).tagName === "BUTTON") (e.currentTarget.parentElement as HTMLDetailsElement).open = false; }}>
            <button className="btn" onClick={async () => { if (!confirm(`Reset the password for ${u.email}?`)) return; const r = await run(() => api<any>(`/admin/users/${u.id}/reset-password`, { method: "POST" }), "Password reset."); if (r) setSecret({ email: u.email, pw: r.temporaryPassword }); }}>Reset password</button>
            {u.status === "active" && <><button className="btn" title="Email a link so they can choose their own password" onClick={() => run(() => api(`/admin/users/${u.id}/send-link`, { method: "POST", body: { kind: "invite" } }), "Link emailed.")}>Email set-password link</button>
              <button className="btn" onClick={() => confirm(`Remove two-factor sign-in for ${u.name}? They will be signed out and can set it up again.`) && run(() => api(`/admin/users/${u.id}/mfa-reset`, { method: "POST", body: {} }), "Two-factor sign-in reset.")}>Reset 2FA</button>
              <button className="btn" title="Signs them out and erases offline data on their devices at next sign-in" onClick={() => confirm(`Erase offline data on ${u.name}'s devices? They are signed out now, and local data is cleared when they next sign in.`) && run(() => api(`/admin/users/${u.id}/wipe`, { method: "POST", body: {} }), "Wipe requested.")}>Wipe devices</button></>}
            </div></details>
            {u.status === "active" ? <button className="btn danger" onClick={() => confirm(`Deactivate ${u.name}? They will be signed out immediately.`) && run(() => api(`/admin/users/${u.id}`, { method: "PATCH", body: { status: "deactivated" } }), "User deactivated.")}>Deactivate</button>
              : <button className="btn" onClick={() => run(() => api(`/admin/users/${u.id}`, { method: "PATCH", body: { status: "active" } }), "User reactivated.")}>Reactivate</button>}</> : <small>{u.id === me!.id ? "You" : "Outside your scope"}</small>}</td></tr>
        {edit === u.id && <tr key={u.id + "e"}><td colSpan={4}><div className="row wrap">{u.roles.map((r: any) => <span key={r.id} className="chip">{r.roleLabel} · {r.scopeName} <button className="link" onClick={() => run(() => api(`/admin/users/${u.id}/roles/${r.id}`, { method: "DELETE" }), "Role removed.")} aria-label={`Remove ${r.roleLabel}`}>✕</button></span>)}
          <select value={add.role} onChange={(e) => setAdd({ ...add, role: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{label(r.id)}</option>)}</select>
          <select value={add.scopeUnitId} onChange={(e) => setAdd({ ...add, scopeUnitId: e.target.value })}><option value="">Scope…</option>{units.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <button className="btn primary" disabled={!add.scopeUnitId} onClick={() => run(() => api(`/admin/users/${u.id}/roles`, { method: "POST", body: add }), "Role added.")}>Add role</button></div></td></tr>}</>)}</tbody></table></div>}
      <p className="muted">You can only grant roles at or below your own level, within your organisational scope. Changes sign the affected user out so new permissions apply at once.</p>
    </>
  );
}

export function ExportMenu({ onPick, extra }: { onPick: (f: "csv" | "xlsx" | "pdf") => void; extra?: { label: string; run: () => void }[] }) {
  const [open, setOpen] = useState(false);
  return <div className="menu"><button className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} onBlur={() => setTimeout(() => setOpen(false), 150)}>Download ▾</button>
    {open && <div className="menu-items" role="menu">{(["csv", "xlsx", "pdf"] as const).map((x) => <button key={x} role="menuitem" onClick={() => { setOpen(false); onPick(x); }}>{{ csv: "CSV (.csv)", xlsx: "Excel (.xlsx)", pdf: "PDF (.pdf)" }[x]}</button>)}{extra?.map((e) => <button key={e.label} role="menuitem" onClick={() => { setOpen(false); e.run(); }}>{e.label}</button>)}</div>}</div>;
}
