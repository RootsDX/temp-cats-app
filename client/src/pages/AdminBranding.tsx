import { useEffect, useRef, useState } from "react";
import { api, checkFile, upload } from "../api";
import { useApp } from "../ctx";
import { Card, Field } from "../ui";
import { SWATCHES, applyThemeColour, isHex } from "../colour";

const LOGO = ["png", "jpg", "jpeg", "gif", "webp"], ICON = [...LOGO, "ico"];

export default function AdminBranding() {
  const { brand, refreshBrand, refreshMe, me, toast } = useApp(); const saved = me?.themeColor ?? ""; const [colour, setColour] = useState(saved); const [hex, setHex] = useState(saved);
  useEffect(() => { setColour(saved); setHex(saved); }, [saved]);
  const pick = (c: string) => { setColour(c); setHex(c); applyThemeColour(c || null); }; // preview straight away
  const saveColour = async (value: string | null) => { try { await api("/admin/branding", { method: "PATCH", body: { themeColor: value } }); await refreshMe(); await refreshBrand(); toast(value ? "Theme colour saved." : "Theme colour reset to the default."); } catch (e: any) { toast(e.message, "err"); } }; const [name, setName] = useState(brand.appName); const [busy, setBusy] = useState("");
  useEffect(() => setName(brand.appName), [brand.appName]);
  const badge = brand.badge ?? { enabled: true, text: null, hasLogo: false }; const [btext, setBtext] = useState(badge.text ?? ""); useEffect(() => setBtext(badge.text ?? ""), [badge.text]);
  const badgeIn = useRef<HTMLInputElement>(null);
  const patchBadge = async (b: any, ok: string) => { try { await api("/admin/branding", { method: "PATCH", body: { badge: b } }); await refreshBrand(); toast(ok); } catch (e: any) { toast(e.message, "err"); } };
  const send = async (kind: "logo" | "favicon" | "badge", file?: File | null) => {
    if (!file) return; const err = checkFile(file, kind === "favicon" ? ICON : LOGO, 2); if (err) return toast(err, "err");
    setBusy(kind); try { await upload(`/admin/branding/${kind}`, file, "PUT"); await refreshBrand(); toast(`${kind === "logo" ? "Logo" : kind === "badge" ? "Badge logo" : "Favicon"} updated.`); } catch (e: any) { toast(e.message, "err"); } finally { setBusy(""); }
  };
  const reset = async (kind: "logo" | "favicon" | "badge") => { try { await api(`/admin/branding/${kind}`, { method: "DELETE" }); await refreshBrand(); toast("Reset to default."); } catch (e: any) { toast(e.message, "err"); } };
  const v = encodeURIComponent(brand.version ?? "");
  const logoIn = useRef<HTMLInputElement>(null), favIn = useRef<HTMLInputElement>(null);
  return (
    <>
      <h2>Branding and settings{me?.portal ? <> <small className="muted">for {me.portal.name}</small></> : null}</h2>
      <div className="grid2">
        <Card title="Application logo">
          <div className="preview dark">{brand.logoUrl ? <img src={brand.logoUrl} alt="Current logo" onError={(e) => { (e.target as HTMLImageElement).replaceWith(Object.assign(document.createElement("span"), { textContent: "Logo could not be loaded from its web address" })); }} /> : brand.hasLogo ? <img src={`/api/branding/logo?v=${v}${brand.portal ? `&portal=${brand.portal}` : ""}`} alt="Current logo" /> : <span>No logo uploaded: the RootsDX identity is shown</span>}</div>
          <p className="muted">Shown in the sidebar and sign-in page. PNG, JPG, GIF or WEBP, up to 2 MB. A transparent PNG or a wide logo of about 3:1 works best.</p>
          <div className="row"><input ref={logoIn} type="file" accept=".png,.jpg,.jpeg,.gif,.webp" hidden onChange={(e) => { void send("logo", e.target.files?.[0]); e.target.value = ""; }} />
            <button className="btn primary" disabled={busy === "logo"} onClick={() => logoIn.current?.click()}>{busy === "logo" ? "Uploading…" : "Upload logo"}</button>{brand.hasLogo && <button className="btn" onClick={() => reset("logo")}>Reset to default</button>}</div></Card>
        <Card title="Favicon (browser tab icon)">
          <div className="preview">{brand.faviconUrl && !brand.hasFavicon ? <img src={brand.faviconUrl} alt="Current favicon" width={48} height={48} style={{ borderRadius: 10 }} /> : brand.hasFavicon ? <img src={`/api/branding/favicon?v=${v}`} alt="Current favicon" width={48} height={48} /> : <img src="/brand/rootsdx-favicon.png" alt="Default favicon" width={48} height={48} />}</div>
          <p className="muted">PNG, ICO, JPG, GIF or WEBP, up to 2 MB. Square images of at least 64×64 px look best. Browsers may take a moment to refresh the tab icon.</p>
          <div className="row"><input ref={favIn} type="file" accept=".png,.ico,.jpg,.jpeg,.gif,.webp" hidden onChange={(e) => { void send("favicon", e.target.files?.[0]); e.target.value = ""; }} />
            <button className="btn primary" disabled={busy === "favicon"} onClick={() => favIn.current?.click()}>{busy === "favicon" ? "Uploading…" : "Upload favicon"}</button>{brand.hasFavicon && <button className="btn" onClick={() => reset("favicon")}>Reset to default</button>}</div></Card>
      </div>
      <Card title="“Powered by” badge (bottom left of the menu)">
        <p className="muted">Only the System Admin can change this, for this client. {badge.enabled ? "Showing now." : "Currently hidden."} Leave the text empty and the logo unchanged to use the platform default.</p>
        <div className="preview" style={{ opacity: badge.enabled ? 1 : 0.4 }}>{(badge.text ?? "Powered by") && <small className="muted" style={{ display: "block" }}>{badge.text ?? "Powered by"}</small>}<img src={badge.hasLogo ? `/api/branding/badge?v=${v}${brand.portal ? `&portal=${encodeURIComponent(brand.portal)}` : ""}` : "/brand/rootsdx-badge.png"} alt="Powered by logo" style={{ height: 34, width: "auto", maxWidth: "100%", objectFit: "contain" }} /></div>
        <form className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "end" }} onSubmit={(e) => { e.preventDefault(); void patchBadge({ text: btext.trim() || null }, "Text saved."); }}>
          <Field label="Text above the logo"><input value={btext} onChange={(e) => setBtext(e.target.value)} maxLength={40} placeholder="Powered by" /></Field><button className="btn">Save text</button></form>
        <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: "wrap" }}>
          <input ref={badgeIn} type="file" accept=".png,.jpg,.jpeg,.gif,.webp" hidden onChange={(e) => { void send("badge", e.target.files?.[0]); e.target.value = ""; }} />
          <button className="btn" disabled={busy === "badge"} onClick={() => badgeIn.current?.click()}>{busy === "badge" ? "Uploading…" : "Change logo"}</button>
          {badge.hasLogo && <button className="btn" onClick={() => reset("badge")}>Reset logo</button>}
          <button className={`btn ${badge.enabled ? "danger" : "primary"}`} onClick={() => patchBadge({ enabled: !badge.enabled }, badge.enabled ? "Badge deactivated." : "Badge reactivated.")}>{badge.enabled ? "Deactivate" : "Reactivate"}</button></div>
      </Card>
      <Card title="Theme colour">
        <p className="muted">Pick the colour of buttons, links and highlights for everyone in your environment. Choose one of the {SWATCHES.length} colours below or enter any colour of your own. The colour is adjusted slightly where needed so text stays easy to read in both the dark and light themes.</p>
        <div className="swatches" role="group" aria-label="Theme colours">{SWATCHES.map(([n, h]) => <button key={h} type="button" className="swatch" style={{ background: h }} title={`${n} ${h}`} aria-label={n} aria-pressed={colour.toUpperCase() === h} onClick={() => pick(h)} />)}</div>
        <div className="row" style={{ alignItems: "end", gap: 12, flexWrap: "wrap" }}>
          <Field label="Any colour"><input type="color" value={isHex(colour) ? colour : "#0b6e94"} onChange={(e) => pick(e.target.value.toUpperCase())} aria-label="Pick any colour" style={{ width: 64, height: 40, padding: 2 }} /></Field>
          <Field label="Hex code"><input value={hex} onChange={(e) => { setHex(e.target.value); if (isHex(e.target.value)) pick(e.target.value.toUpperCase()); }} placeholder="#1A73E8" maxLength={7} style={{ width: 120 }} /></Field>
          <button className="btn primary" disabled={!isHex(colour) || colour.toUpperCase() === saved.toUpperCase()} onClick={() => void saveColour(colour)}>Save colour</button>
          <button className="btn" onClick={() => { pick(""); void saveColour(null); }}>Use default colour</button>
          <button className="btn primary" type="button" tabIndex={-1} aria-hidden>Preview button</button>
        </div>
      </Card>
      <Card title="Application name (optional)"><form className="row" onSubmit={async (e) => { e.preventDefault(); try { await api("/admin/branding", { method: "PATCH", body: { appName: name } }); await refreshBrand(); toast(name.trim() ? "Name updated." : "Application name cleared. The default, CATS, is used."); } catch (x: any) { toast(x.message, "err"); } }}>
        <Field label="Shown in the browser tab" hint="Leave blank to use the default, CATS"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="CATS" /></Field><button className="btn primary" style={{ alignSelf: "end" }}>Save</button></form></Card>
      <p className="muted">SVG images are not accepted because they can carry scripts. Branding is managed by the System Admin for each client; every change is recorded in the audit log.</p>
    </>
  );
}
