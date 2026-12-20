import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useApp } from "../ctx";
import { cachedGet, getQueued, isLocalAsset, submitOrQueue, txOfLocal, updateQueued } from "../offline";
import { Card, Field, Stale, label } from "../ui";

const LIC_CATS = ["licence", "rent", "drivers_licence"];
const numOrNull = (v: any) => (v === "" || v === null || v === undefined || isNaN(Number(v)) ? null : Number(v));
const CONDITIONS = ["unknown", "operational", "restricted", "under_maintenance", "out_of_service", "damaged"];

export default function AssetForm() {
  const { id } = useParams(); const local = isLocalAsset(id); const editing = !!id && !local; const nav = useNavigate(); const { me, toast } = useApp();
  const [cats, setCats] = useState<any[]>([]); const [org, setOrg] = useState<any[]>([]); const [users, setUsers] = useState<any[]>([]); const [stale, setStale] = useState<string>();
  const [orig, setOrig] = useState<any>(null); const [spf] = useSearchParams(); const presetCat = spf.get("category") ?? "";
  const [f, setF] = useState<any>({ name: "", category: presetCat, orgUnitId: "", ownerId: "", custodianId: "", location: "", risk: "medium", expiryDate: "", condition: "unknown", riskRationale: "", attrs: {}, reason: "", cost: "", acquiredOn: "", depMethod: "", depYears: "", depRate: "" });
  const [errs, setErrs] = useState<string[]>([]); const [dups, setDups] = useState<any[]>([]); const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));

  useEffect(() => {
    (async () => {
      const [c, o, ov] = await Promise.all([cachedGet<any[]>("/categories", me!.id), cachedGet<any[]>("/org", me!.id), cachedGet<any[]>("/category-overlays", me!.id).catch(() => ({ data: [] as any[] }))]);
      setOverlays(ov.data); setCats(c.data); setOrg(o.data); setStale(c.stale ?? o.stale);
      if (local) {
        const t = await getQueued(txOfLocal(id!)); if (!t || t.action !== "asset.create") throw new Error("This offline asset has already been uploaded or removed.");
        if (t.state === "syncing") throw new Error("This asset is uploading right now. Try again in a moment.");
        const p = t.payload; setF({ ...f, ...p, ownerId: p.ownerId ?? "", custodianId: p.custodianId ?? "", location: p.location ?? "", expiryDate: p.expiryDate ?? "", riskRationale: p.riskRationale ?? "", attrs: p.attrs ?? {}, reason: "" });
      }
      if (editing) { const a = (await cachedGet<any>(`/assets/${id}`, me!.id)).data; setOrig(a); setF({ ...a, ownerId: a.ownerId ?? "", custodianId: a.custodianId ?? "", location: a.location ?? "", expiryDate: a.expiryDate ?? "", riskRationale: a.attrs?.riskRationale ?? "", reason: "", cost: a.cost ?? "", acquiredOn: a.acquiredOn ?? "", depMethod: a.depMethod ?? "", depYears: a.depYears ?? "", depRate: a.depRate ?? "" }); }
    })().catch((e) => setErrs([e.message]));
  }, [id, me]); // eslint-disable-line
  useEffect(() => { if (f.orgUnitId) cachedGet<any[]>(`/users?unitId=${f.orgUnitId}`, me!.id).then((r) => setUsers(r.data)).catch(() => setUsers([])); }, [f.orgUnitId, me]);

  const [overlays, setOverlays] = useState<any[]>([]);
  const cat = useMemo(() => { // country overlay: extra fields for the selected unit's country (ORG-005)
    const base = cats.find((c) => c.id === f.category); if (!base) return base;
    const cid = org.find((u) => u.id === f.orgUnitId)?.countryId; const ov = overlays.find((o) => o.countryId === cid && o.categoryId === base.id);
    return ov ? { ...base, fields: [...base.fields, ...ov.extraFields.filter((x: any) => !base.fields.some((b: any) => b.key === x.key))] } : base;
  }, [cats, f.category, f.orgUnitId, org, overlays]);
  const units = useMemo(() => org.filter((u) => ["department", "unit", "facility", "site", "business_unit"].includes(u.type)), [org]);
  const needsReason = editing && orig && (f.expiryDate !== (orig.expiryDate ?? "") || (f.ownerId || null) !== orig.ownerId || f.risk !== orig.risk);

  const payload = (submit: boolean, confirmDuplicate = false) => ({
    name: f.name, category: f.category, orgUnitId: f.orgUnitId, ownerId: f.ownerId || null, custodianId: f.custodianId || null, location: f.location || null, risk: f.risk,
    expiryDate: f.expiryDate || null, condition: f.condition, attrs: f.attrs ?? {}, riskRationale: f.riskRationale || null, submit, confirmDuplicate,
    cost: numOrNull(f.cost), acquiredOn: f.acquiredOn || null, depMethod: f.depMethod || null, depYears: f.depMethod ? numOrNull(f.depYears) : null, depRate: f.depMethod ? numOrNull(f.depRate) : null,
  });
  const clientChecks = (submit: boolean) => {
    const e: string[] = [];
    if (f.name.trim().length < 2) e.push("Name is required.");
    if (!f.category) e.push("Choose a category."); if (!f.orgUnitId) e.push("Choose an organisational unit.");
    if (submit || editing) { if (cat?.requiresExpiry && !f.expiryDate) e.push("Expiry date is required for this category."); if (!f.ownerId && (submit || orig?.lifecycle !== "draft")) e.push("An owner is required.");
      cat?.fields.filter((x: any) => x.required && !f.attrs?.[x.key]).forEach((x: any) => e.push(`${x.label} is required.`)); }
    if (["high", "critical"].includes(f.risk) && submit && !f.riskRationale) e.push("Risk rationale is required for High / Critical assets.");
    if (needsReason && !f.reason) e.push("Give a reason for changing owner, risk or expiry date.");
    return e;
  };

  async function save(submit: boolean, confirmDuplicate = false) {
    const e = clientChecks(submit); setErrs(e); if (e.length) return window.scrollTo({ top: 0, behavior: "smooth" });
    setBusy(true); setDups([]);
    try {
      if (local) {
        const t = await getQueued(txOfLocal(id!)); if (!t || t.state === "syncing") throw new Error("This asset has just been uploaded or is uploading. Open it from the asset list instead.");
        await updateQueued(t.clientTxId, { payload: payload(submit, false), label: `Create ${f.name}`, state: "pending", error: undefined, conflict: undefined });
        toast("Changes saved on this device. They will upload with the asset."); nav("/sync");
      } else if (!editing) {
        const body = payload(submit, confirmDuplicate);
        const r = await submitOrQueue(me!.id, () => api<any>("/assets", { method: "POST", body }), { action: "asset.create", payload: body, label: `Create ${f.name}` });
        if (r.queued) { toast("Saved on this device. It will sync when you are back online."); nav("/sync"); } else { toast(`Registered ${r.result.assetNo}.`); nav(`/assets/${r.result.id}`, presetCat === "chemical" ? { state: { from: "chemicals" } } : undefined); }
      } else {
        const keys = ["name", "location", "risk", "expiryDate", "condition", "ownerId", "custodianId"] as const;
        const changes: any = {}, base: any = {};
        for (const k of keys) { const nv = (f[k] === "" ? null : f[k]); if (JSON.stringify(nv) !== JSON.stringify(orig[k] ?? null)) { changes[k] = nv; base[k] = orig[k] ?? null; } }
        const fin: Record<string, any> = { cost: numOrNull(f.cost), acquiredOn: f.acquiredOn || null, depMethod: f.depMethod || null, depYears: f.depMethod ? numOrNull(f.depYears) : null, depRate: f.depMethod ? numOrNull(f.depRate) : null };
        for (const k of Object.keys(fin)) if (JSON.stringify(fin[k]) !== JSON.stringify(orig[k] ?? null)) { changes[k] = fin[k]; base[k] = orig[k] ?? null; }
        if (JSON.stringify(f.attrs) !== JSON.stringify(orig.attrs)) { changes.attrs = f.attrs; base.attrs = orig.attrs; }
        if (!Object.keys(changes).length) { toast("No changes to save."); return nav(`/assets/${id}`); }
        const r = await submitOrQueue(me!.id, () => api<any>(`/assets/${id}`, { method: "PATCH", body: { ...changes, reason: f.reason || undefined, version: orig.version } }),
          { action: "asset.update", entityId: id, payload: { assetId: id, changes, base, reason: f.reason || undefined }, label: `Update ${orig.name}` });
        if (r.queued) { toast("Saved on this device. It will sync when you are back online."); nav("/sync"); } else { toast("Changes saved."); nav(`/assets/${id}`); }
      }
    } catch (x: any) {
      if (x instanceof ApiError && x.code === "VAL-003") setDups(x.details?.duplicates ?? []);
      else if (x instanceof ApiError && x.status === 409 && editing) setErrs([x.message + " Reload the asset and re-apply your edit."]);
      else setErrs([x.message]);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally { setBusy(false); }
  }

  const retired = editing && ["retired", "archived"].includes(orig?.lifecycle);
  return (
    <>
      <h2>{editing ? `Edit ${orig?.assetNo ?? ""}` : local ? "Edit asset waiting to upload" : "Register asset"}</h2><Stale at={stale} />
      {retired && <div className="banner bad">Retired and archived assets are read-only.</div>}
      {errs.length > 0 && <div className="banner bad" role="alert"><b>Please fix:</b><ul>{errs.map((e) => <li key={e}>{e}</li>)}</ul></div>}
      {dups.length > 0 && <div className="banner warn" role="alert"><b>Possible duplicate:</b> {dups.map((d) => <Link key={d.id} to={`/assets/${d.id}`}>{d.assetNo} {d.name}</Link>)} already uses this identifier.
        <div className="row"><button className="btn" onClick={() => save(false, true)}>Create anyway</button></div></div>}
      <Card title="Basics"><div className="form">
        <Field label="Asset name *"><input value={f.name} onChange={(e) => set("name", e.target.value)} maxLength={150} /></Field>
        <Field label="Category *"><select value={f.category} disabled={editing} onChange={(e) => setF((p: any) => ({ ...p, category: e.target.value, attrs: {} }))}><option value="">Select…</option>{cats.filter((c) => editing || !LIC_CATS.includes(c.id)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Organisational unit *" hint={editing ? "Use a transfer to move an asset to another unit." : undefined}><select value={f.orgUnitId} disabled={editing} onChange={(e) => set("orgUnitId", e.target.value)}><option value="">Select…</option>{units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Location"><input value={f.location} onChange={(e) => set("location", e.target.value)} placeholder="Building / bay / room" /></Field>
        <Field label="Owner"><select value={f.ownerId} onChange={(e) => set("ownerId", e.target.value)}><option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Custodian"><select value={f.custodianId} onChange={(e) => set("custodianId", e.target.value)}><option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <Field label="Risk"><select value={f.risk} onChange={(e) => set("risk", e.target.value)}>{["low", "medium", "high", "critical"].map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></Field>
        <Field label="Condition"><select value={f.condition} onChange={(e) => set("condition", e.target.value)}>{CONDITIONS.map((r) => <option key={r} value={r}>{label(r)}</option>)}</select></Field>
        <Field label={`Expiry date${cat?.requiresExpiry ? " *" : ""}`}><input type="date" value={f.expiryDate} onChange={(e) => set("expiryDate", e.target.value)} /></Field>
        {["high", "critical"].includes(f.risk) && <Field label="Risk rationale *"><input value={f.riskRationale} onChange={(e) => set("riskRationale", e.target.value)} /></Field>}
      </div></Card>
      {cat && <Card title={`${cat.name} details`}><div className="form">{cat.fields.map((x: any) =>
        <Field key={x.key} label={`${x.label}${x.required ? " *" : ""}`}>{x.type === "select"
          ? <select value={f.attrs?.[x.key] ?? ""} onChange={(e) => set("attrs", { ...f.attrs, [x.key]: e.target.value })}><option value="">Choose…</option>{(x.options ?? []).map((o: string) => <option key={o} value={o}>{label(o)}</option>)}</select>
          : <input type={x.type === "number" ? "number" : x.type === "date" ? "date" : "text"} step={x.type === "number" ? "any" : undefined} value={f.attrs?.[x.key] ?? ""} onChange={(e) => set("attrs", { ...f.attrs, [x.key]: x.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value })} />}</Field>)}</div></Card>}
      {cat && !LIC_CATS.includes(cat.id) && <Card title="Cost and depreciation (optional)"><div className="form">
        <Field label={cat.id === "chemical" ? "Cost per unit" : "Cost"} hint="Leave blank if you do not want to track value."><input type="number" min="0" step="any" value={f.cost} onChange={(e) => set("cost", e.target.value)} /></Field>
        {cat.id !== "chemical" && <>
          <Field label="Date acquired"><input type="date" value={f.acquiredOn} onChange={(e) => set("acquiredOn", e.target.value)} /></Field>
          <Field label="Depreciation" hint="Optional. Without it the asset is carried at cost, or at your category default."><select value={f.depMethod} onChange={(e) => set("depMethod", e.target.value)}><option value="">None, use the category default</option><option value="straight_line">Straight-line</option><option value="reducing_balance">Reducing balance</option></select></Field>
          {f.depMethod && <><Field label="Life in years"><input type="number" min="0.5" step="any" value={f.depYears} onChange={(e) => set("depYears", e.target.value)} /></Field>
            <Field label="Or percentage per year" hint="If you fill in both, the percentage is used."><input type="number" min="0.1" max="100" step="any" value={f.depRate} onChange={(e) => set("depRate", e.target.value)} /></Field></>}</>}
      </div></Card>}
      {needsReason && <Card title="Reason for change"><Field label="Why are you changing owner, risk or expiry? *"><input value={f.reason} onChange={(e) => set("reason", e.target.value)} /></Field></Card>}
      <div className="row stickybar">
        <Link className="btn" to={editing ? `/assets/${id}` : local ? "/sync" : "/assets"}>Cancel</Link>
        {!retired && (editing ? <button className="btn primary" disabled={busy} onClick={() => save(false)}>Save changes</button> : <>
          <button className="btn" disabled={busy} onClick={() => save(false)}>Save draft</button><button className="btn primary" disabled={busy} onClick={() => save(true)}>Submit for review</button></>)}
      </div>
    </>
  );
}
