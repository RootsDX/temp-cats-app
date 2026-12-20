import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { readSetting, writeSetting } from "./settings.js";
import { audit } from "./audit.js";
import { forbidden, bad } from "./errors.js";
import { removeFile } from "./files.js";

/** The product identity shown on the sign-in page, in the menu and in "Powered by". Only the System Admin changes it; it applies to every client. */
export type Slot = "side" | "footer";
/** One "Powered by" badge: the bottom-left one in the menu, or the bottom-right one on the sign-in pages. */
export interface Badge { enabled: boolean; text: string; logoFileId: string | null }
export interface PlatformBrand { name: string; url: string; logoFileId: string | null; iconFileId: string | null; side: Badge; footer: Badge; updatedAt?: string }
const BADGE: Badge = { enabled: true, text: "Powered by", logoFileId: null };
export const DEFAULT_PLATFORM: PlatformBrand = { name: "RootsDX Consulting", url: "https://www.rootsdx.africa/", logoFileId: null, iconFileId: null, side: { ...BADGE }, footer: { ...BADGE } };
export async function getPlatformBrand(q: Queryable): Promise<PlatformBrand> {
  const r = await readSetting<any>(q, "platform_brand", null); const v = r.value ?? {}; return { ...DEFAULT_PLATFORM, ...v, side: { ...BADGE, ...(v.side ?? {}) }, footer: { ...BADGE, ...(v.footer ?? {}) }, updatedAt: r.updatedAt };
}
export function needPlatformAdmin(u: AuthUser) { if (!u.isSystem) throw forbidden("Only the System Admin can change the platform branding."); }
export async function savePlatformBrand(q: Queryable, u: AuthUser, patch: Partial<PlatformBrand>) {
  needPlatformAdmin(u); const cur = await getPlatformBrand(q); const next: PlatformBrand = { ...cur, ...patch, side: { ...cur.side, ...(patch.side ?? {}) }, footer: { ...cur.footer, ...(patch.footer ?? {}) } }; delete (next as any).updatedAt;
  for (const k of ["side", "footer"] as const) { next[k].text = String(next[k].text ?? "").trim().slice(0, 40); next[k].enabled = !!next[k].enabled; }
  next.name = (next.name ?? "").trim() || DEFAULT_PLATFORM.name; if (next.name.length < 2 || next.name.length > 60) throw bad("The product owner name must be 2 to 60 characters.");
  next.url = (next.url ?? "").trim() || DEFAULT_PLATFORM.url; if (!/^https:\/\/[^\s]+$/i.test(next.url)) throw bad("The web address must start with https://");
  await writeSetting(q, "platform_brand", null, next, u.id);
  await audit(q, u, { objectType: "settings", objectId: "platform_brand", action: "settings.platform_brand_changed", before: { name: cur.name, url: cur.url }, after: { name: next.name, url: next.url } } as any);
  return getPlatformBrand(q);
}
export async function clearPlatformFile(q: Queryable, u: AuthUser, kind: "logo" | "icon" | Slot) {
  const cur = await getPlatformBrand(q);
  if (kind === "side" || kind === "footer") { const old = cur[kind].logoFileId; const next = await savePlatformBrand(q, u, { [kind]: { logoFileId: null } } as any); if (old) await removeFile(q, old); return next; }
  const k = kind === "logo" ? "logoFileId" : "iconFileId"; const old = cur[k];
  const next = await savePlatformBrand(q, u, { [k]: null } as any); if (old) await removeFile(q, old); return next;
}
export const publicPlatform = (b: PlatformBrand) => ({ name: b.name, url: b.url, hasLogo: !!b.logoFileId, hasIcon: !!b.iconFileId, side: { enabled: b.side.enabled, text: b.side.text, hasLogo: !!b.side.logoFileId }, footer: { enabled: b.footer.enabled, text: b.footer.text, hasLogo: !!b.footer.logoFileId }, version: b.updatedAt ?? null });
