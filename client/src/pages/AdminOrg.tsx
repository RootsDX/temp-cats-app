import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useApp } from "../ctx";
import { Badge, Card, Field } from "../ui";
import Modal from "../components/Modal";
import RowMenu from "../components/RowMenu";

const tl = (t: string) => t.replace(/_/g, " ");

export default function AdminOrg() {
  const { toast, me } = useApp(); const isGA = !!me?.assignments.some((a) => a.role === "global_admin");
  const [rows, setRows] = useState<any[]>([]); const [types, setTypes] = useState<any[]>([]); const [f, setF] = useState({ parentId: "", type: "", name: "", code: "" });
  const [activate, setActivate] = useState<any>(null); const [code, setCode] = useState("");
  const [edit, setEdit] = useState<any>(null); const [nt, setNt] = useState({ label: "", below: "site" }); const [showTypes, setShowTypes] = useState(false);
  const load = useCallback(async () => { try { const [o, t] = await Promise.all([api<any[]>("/admin/org"), api<any[]>("/admin/org-types")]); setRows(o); setTypes(t); } catch (e: any) { toast(e.message, "err"); } }, [toast]);
  useEffect(() => { void load(); }, [load]);
  const lvl = (code: string) => types.find((t) => t.code === code)?.level ?? 0; const tlabel = (code: string) => types.find((t) => t.code === code)?.label ?? tl(code);
  const kids = useMemo(() => { const m: Record<string, any[]> = {}; rows.forEach((r) => (m[r.parentId ?? "root"] ??= []).push(r)); return m; }, [rows]);
  const roots = rows.filter((r) => !rows.some((x) => x.id === r.parentId));
  const typesUnder = (p: any) => p ? types.filter((t) => t.level > lvl(p.type) && !["global", "country"].includes(t.code)) : [];
  const parents = rows.filter((r) => r.status === "active" && typesUnder(r).length);
  const act = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); await load(); return true; } catch (e: any) { toast(e.message, "err"); return false; } };
  const descOf = (id: string): string[] => (kids[id] ?? []).flatMap((c) => [c.id, ...descOf(c.id)]);
  const Node = ({ n, depth }: { n: any; depth: number }) => <>
    <tr className={n.status !== "active" ? "dim" : ""}><td style={{ paddingLeft: 10 + depth * 22 }}><b>{n.name}</b></td><td>{tlabel(n.type)}</td><td><code>{n.code}</code></td><td>{n.assetCount}</td><td><Badge v={n.status} /></td>
      <td className="acts"><button className="btn" onClick={() => setEdit({ ...n, parentId: n.parentId ?? "" })}>Edit</button>
        {n.parentId && (n.status === "active" ? <RowMenu name={n.name} label="Deactivate" items={[
          { key: "s", label: "Suspend for now", run: () => confirm(`Suspend ${n.name} and everything under it? Nothing is lost. People lose access until you resume it.`) && act(() => api(`/admin/org/${n.id}`, { method: "PATCH", body: { status: "suspended" } }), "Suspended.") },
          { key: "d", label: "Deactivate for good", danger: true, run: () => confirm(`Deactivate ${n.name}? It must have no live assets or active units under it.`) && act(() => api(`/admin/org/${n.id}`, { method: "PATCH", body: { status: "inactive" } }), "Deactivated.") }]} /> : <button className="btn" onClick={() => { setCode(""); setActivate(n); }}>{n.status === "suspended" ? "Resume" : "Activate"}</button>)}</td></tr>
    {(kids[n.id] ?? []).map((c) => <Node key={c.id} n={c} depth={depth + 1} />)}</>;
  const fixed = edit && (!edit.parentId || edit.type === "country");
  const moveTargets = edit ? rows.filter((r) => r.status === "active" && r.id !== edit.id && !descOf(edit.id).includes(r.id) && typesUnder(r).some((t) => t.code === edit.type)) : [];
  const save = async () => {
    const body: any = { name: edit.name }; if (!fixed) { body.code = edit.code; body.type = edit.type; body.parentId = edit.parentId; }
    if (await act(() => api(`/admin/org/${edit.id}`, { method: "PATCH", body }), "Changes saved.")) setEdit(null);
  };
  return (
    <>
      <h2>Organisation structure</h2>
      <Card title="Add a unit" actions={isGA && <button className="btn" onClick={() => setShowTypes(true)}>Manage unit types</button>}><form className="form inline" onSubmit={(e) => { e.preventDefault(); void act(() => api("/admin/org", { method: "POST", body: f }), "Unit created."); }}>
        <Field label="Parent *"><select required value={f.parentId} onChange={(e) => { const p = rows.find((r) => r.id === e.target.value); setF({ ...f, parentId: e.target.value, type: typesUnder(p)[0]?.code ?? "" }); }}><option value="">Select…</option>{parents.map((r) => <option key={r.id} value={r.id}>{r.name} ({tlabel(r.type)})</option>)}</select></Field>
        <Field label="Type *"><select required value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{typesUnder(rows.find((r) => r.id === f.parentId)).map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
        <Field label="Name *"><input required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Code *" hint="Unique; used in bulk uploads"><input required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} maxLength={20} /></Field><button className="btn primary">Create</button></form></Card>
      <div className="tablewrap"><table className="list"><thead><tr><th>Unit</th><th>Type</th><th>Code</th><th>Assets</th><th>Status</th><th /></tr></thead><tbody>{roots.map((r) => <Node key={r.id} n={r} depth={0} />)}</tbody></table></div>
      <p className="muted">Countries are created by the System Admin. A unit with live assets or active child units cannot be deactivated; move or retire them first.</p>
      {activate && <Modal title={`${activate.status === "suspended" ? "Resume" : "Activate"} ${activate.name}?`} onClose={() => setActivate(null)} footer={<><button className="btn" onClick={() => setActivate(null)}>Cancel</button><button className="btn primary" disabled={!/^\d{6}$/.test(code.trim()) && code.trim().length < 8} onClick={async () => { if (await act(() => api(`/admin/org/${activate.id}`, { method: "PATCH", body: { status: "active", mfaCode: code.trim() } }), "Unit is active again.")) setActivate(null); }}>{activate.status === "suspended" ? "Resume unit" : "Activate unit"}</button></>}>
        <p>{activate.status === "suspended" ? <>This lifts the suspension on <b>{activate.name}</b> and everything under it.</> : <>This brings <b>{activate.name}</b> back into use.</>} People assigned to it can see and work in it again.</p>
        <Field label="Authentication code" hint="Enter the 6-digit code from your authenticator app. You can also use a recovery code."><input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" /></Field>
        <p className="muted">If you have not turned on two-factor sign-in, do that first under Security.</p></Modal>}
      {edit && <Modal title={`Edit ${edit.name}`} onClose={() => setEdit(null)} footer={<><button className="btn" onClick={() => setEdit(null)}>Cancel</button><button className="btn primary" onClick={save}>Save changes</button></>}>
        <div className="form"><Field label="Name *"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          {fixed ? <p className="muted">The code, type and position of the group root and of countries are managed by the System Admin.</p> : <>
            <Field label="Code *"><input value={edit.code} maxLength={20} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Type *"><select value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value })}>{types.filter((t) => !["global", "country"].includes(t.code)).map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
            <Field label="Sits under *" hint="Moving a unit moves everything beneath it. Its assets stay with it."><select value={edit.parentId} onChange={(e) => setEdit({ ...edit, parentId: e.target.value })}>{[rows.find((r) => r.id === edit.parentId), ...moveTargets.filter((r) => r.id !== edit.parentId)].filter(Boolean).map((r: any) => <option key={r.id} value={r.id}>{r.name} ({tlabel(r.type)})</option>)}</select></Field></>}
        </div></Modal>}
      {showTypes && <Modal title="Unit types" wide onClose={() => setShowTypes(false)} footer={<button className="btn primary" onClick={() => setShowTypes(false)}>Done</button>}>
        <p className="muted">Types run from the top of your structure down. A unit can only sit under a type that is higher in this list.</p>
        <table className="list"><thead><tr><th>Type</th><th>Kind</th><th>Units</th><th /></tr></thead><tbody>{types.map((t) => <tr key={t.code}><td><b>{t.label}</b></td><td>{t.custom ? "Your own" : "Standard"}</td><td>{t.inUse}</td>
          <td className="acts">{t.custom && <><button className="btn" onClick={() => { const l = prompt("New name for this type", t.label); if (l && l !== t.label) void act(() => api(`/admin/org-types/${t.id}`, { method: "PATCH", body: { label: l } }), "Type renamed."); }}>Rename</button>
            <button className="btn danger" disabled={t.inUse > 0} title={t.inUse ? "Units use this type" : ""} onClick={() => confirm(`Remove the ${t.label} type?`) && act(() => api(`/admin/org-types/${t.id}`, { method: "DELETE" }), "Type removed.")}>Remove</button></>}</td></tr>)}</tbody></table>
        <form className="form inline" style={{ marginTop: 14 }} onSubmit={(e) => { e.preventDefault(); void act(() => api("/admin/org-types", { method: "POST", body: nt }), "Type created.").then((ok) => ok && setNt({ label: "", below: "site" })); }}>
          <Field label="New type name *"><input required minLength={2} maxLength={40} value={nt.label} onChange={(e) => setNt({ ...nt, label: e.target.value })} placeholder="e.g. Plant, Warehouse, Line" /></Field>
          <Field label="Sits directly below *"><select value={nt.below} onChange={(e) => setNt({ ...nt, below: e.target.value })}>{types.filter((t) => t.code !== "site").map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field><button className="btn primary">Create type</button></form>
      </Modal>}
    </>
  );
}
