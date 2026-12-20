import { useEffect, useRef, useState } from "react";
import { api, checkFile, upload } from "../api";
import { useApp } from "../ctx";
import { Card, Field } from "../ui";
import { refreshPlatform, usePlatform, type BadgeCfg } from "../Brand";

const FORMATS = ["png", "jpg", "jpeg", "gif", "webp"];
function BadgeEditor({ slot, title, where }: { slot: "side" | "footer"; title: string; where: string }) {
  const { toast } = useApp(); const pf = usePlatform(); const cfg: BadgeCfg = pf[slot]; const src = slot === "side" ? pf.sideSrc : pf.footerSrc;
  const [text, setText] = useState(cfg.text); const file = useRef<HTMLInputElement>(null); const [busy, setBusy] = useState(false);
  useEffect(() => setText(cfg.text), [cfg.text]);
  const patch = async (body: any, ok: string) => { try { await api("/system/platform-brand", { method: "PATCH", body: { [slot]: body } }); await refreshPlatform(); toast(ok); } catch (e: any) { toast(e.message, "err"); } };
  const send = async (f?: File | null) => { if (!f) return; const err = checkFile(f, FORMATS, 2); if (err) return toast(err, "err"); setBusy(true); try { await upload(`/system/platform-brand/badge-${slot}`, f, "PUT"); await refreshPlatform(); toast("Logo updated."); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(false); } };
  return <Card title={title}>
    <p className="muted">{where} {cfg.enabled ? "Showing now." : "Currently hidden."}</p>
    <div className="preview" style={{ opacity: cfg.enabled ? 1 : 0.4 }}>{cfg.text && <small className="muted" style={{ display: "block" }}>{cfg.text}</small>}<img src={src} alt={`${title} logo`} style={{ height: 34, width: "auto", maxWidth: "100%", objectFit: "contain" }} /></div>
    <form className="form inline" onSubmit={(e) => { e.preventDefault(); void patch({ text }, "Text saved."); }}>
      <Field label="Text above the logo"><input value={text} maxLength={40} onChange={(e) => setText(e.target.value)} placeholder="Powered by" /></Field><button className="btn">Save text</button></form>
    <div className="row" style={{ marginTop: 10, flexWrap: "wrap", gap: 8 }}>
      <input ref={file} type="file" accept=".png,.jpg,.jpeg,.gif,.webp" hidden onChange={(e) => { void send(e.target.files?.[0]); e.target.value = ""; }} />
      <button className="btn" disabled={busy} onClick={() => file.current?.click()}>{busy ? "Uploading…" : "Change logo"}</button>
      {cfg.hasLogo && <button className="btn" onClick={async () => { try { await api(`/system/platform-brand/${slot}`, { method: "DELETE" }); await refreshPlatform(); toast("Logo reset to RootsDX."); } catch (e: any) { toast(e.message, "err"); } }}>Reset logo</button>}
      <button className={`btn ${cfg.enabled ? "danger" : "primary"}`} onClick={() => patch({ enabled: !cfg.enabled }, cfg.enabled ? "Badge deactivated." : "Badge reactivated.")}>{cfg.enabled ? "Deactivate" : "Reactivate"}</button></div>
  </Card>;
}
/** System Admin only: replace the RootsDX logo, icon, name and link everywhere in the product (sign-in page, menu and "Powered by"). */
export default function PlatformIdentity() {
  const { toast } = useApp(); const pf = usePlatform(); const [name, setName] = useState(pf.name); const [url, setUrl] = useState(pf.url); const [busy, setBusy] = useState("");
  useEffect(() => { setName(pf.name); setUrl(pf.url); }, [pf.name, pf.url]);
  const logoIn = useRef<HTMLInputElement>(null), iconIn = useRef<HTMLInputElement>(null);
  const send = async (kind: "logo" | "icon", f?: File | null) => {
    if (!f) return; const err = checkFile(f, FORMATS, 2); if (err) return toast(err, "err");
    setBusy(kind); try { await upload(`/system/platform-brand/${kind}`, f, "PUT"); await refreshPlatform(); toast(`${kind === "logo" ? "Logo" : "Icon"} updated everywhere.`); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(""); }
  };
  const reset = async (kind: "logo" | "icon") => { try { await api(`/system/platform-brand/${kind}`, { method: "DELETE" }); await refreshPlatform(); toast("Reset to the RootsDX default."); } catch (e: any) { toast(e.message, "err"); } };
  const saveText = async (e: React.FormEvent) => { e.preventDefault(); try { await api("/system/platform-brand", { method: "PATCH", body: { name, url } }); await refreshPlatform(); toast("Saved."); } catch (x: any) { toast(x.message, "err"); } };
  return <>
    <p className="muted">These replace the RootsDX identity for every client: the menu, the sign-in footer and the “Powered by” badge. Clients still upload their own logo under Branding.</p>
    <div className="grid2">
      <Card title="Product logo (menu)">
        <div className="preview"><img src={pf.logoSrc} alt="Current product logo" style={{ maxHeight: 56, maxWidth: "100%", objectFit: "contain" }} /></div>
        <p className="muted">PNG, JPG, GIF or WEBP up to 2 MB. A wide logo of about 3:1 on a transparent background works best.</p>
        <div className="row"><input ref={logoIn} type="file" accept=".png,.jpg,.jpeg,.gif,.webp" hidden onChange={(e) => { void send("logo", e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn primary" disabled={busy === "logo"} onClick={() => logoIn.current?.click()}>{busy === "logo" ? "Uploading…" : "Upload logo"}</button>{pf.hasLogo && <button className="btn" onClick={() => reset("logo")}>Reset to RootsDX</button>}</div></Card>
      <Card title="Product icon (collapsed menu)">
        <div className="preview">{pf.iconSrc ? <img src={pf.iconSrc} alt="Current product icon" width={48} height={48} style={{ objectFit: "contain" }} /> : <span className="muted">No icon set: the badge shows the name only.</span>}</div>
        <p className="muted">A square image of at least 64 by 64 pixels, shown at the top of the collapsed menu.</p>
        <div className="row"><input ref={iconIn} type="file" accept=".png,.jpg,.jpeg,.gif,.webp" hidden onChange={(e) => { void send("icon", e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn primary" disabled={busy === "icon"} onClick={() => iconIn.current?.click()}>{busy === "icon" ? "Uploading…" : "Upload icon"}</button>{pf.hasIcon && <button className="btn" onClick={() => reset("icon")}>Reset to RootsDX</button>}</div></Card>
    </div>
    <h3 style={{ margin: "20px 0 8px" }}>“Powered by” badges</h3>
    <div className="grid2">
      <BadgeEditor slot="side" title="Menu badge (bottom left)" where="Shown at the bottom left of the menu on every client page and in the System console. It is not shown on the sign-in screen." />
    </div>
    <div style={{ height: 16 }} />
    <Card title="Name and link in “Powered by”">
      <form className="form inline" onSubmit={saveText}>
        <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={60} required /></Field>
        <Field label="Web address"><input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" required style={{ minWidth: 260 }} /></Field>
        <button className="btn primary">Save</button></form>
    </Card>
  </>;
}
