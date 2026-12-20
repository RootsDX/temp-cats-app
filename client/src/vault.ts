/**
 * Passcode vault for offline data.
 * - The passcode never leaves the device. PBKDF2-SHA256 turns it into an AES-256-GCM key.
 * - The key lives in memory and in sessionStorage (so a page reload does not ask again, but closing the tab does).
 * - Everything stored for offline use (cached pages of data, queued changes, the lookup index) is sealed with it.
 */
const enc = new TextEncoder(), dec = new TextDecoder();
const ITER = 250_000; const CHECK = "cats-vault-ok";
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer : b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const metaKey = (uid: string) => `cats.vault.${uid}`;
let key: CryptoKey | null = null; let owner: string | null = null; const subs = new Set<() => void>();
export const onVaultChange = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const emit = () => subs.forEach((f) => f());

export class LockedError extends Error { constructor() { super("Offline data is locked. Enter your passcode."); } }
export const vaultExists = (uid: string) => !!localStorage.getItem(metaKey(uid));
export const isUnlocked = (uid: string) => key !== null && owner === uid;

async function derive(pass: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt: salt as BufferSource, iterations: ITER, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}
async function seal(k: CryptoKey, v: unknown) { const iv = crypto.getRandomValues(new Uint8Array(12)); const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, enc.encode(JSON.stringify(v))); return `${b64(iv)}.${b64(ct)}`; }
async function open(k: CryptoKey, s: string) { const [iv, ct] = s.split("."); return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) as BufferSource }, k, unb64(ct) as BufferSource))); }
const hold = async (uid: string, k: CryptoKey) => { key = k; owner = uid; sessionStorage.setItem("cats.vk", JSON.stringify({ uid, k: b64(await crypto.subtle.exportKey("raw", k)) })); emit(); };

export function strengthProblem(p: string) { if (p.length < 8) return "Use at least 8 characters."; if (/^(.)\1+$/.test(p) || ["password", "12345678", "passcode"].includes(p.toLowerCase())) return "Choose something harder to guess."; return null; }
export async function createVault(uid: string, pass: string) {
  const p = strengthProblem(pass); if (p) throw new Error(p);
  const salt = crypto.getRandomValues(new Uint8Array(16)); const k = await derive(pass, salt);
  localStorage.setItem(metaKey(uid), JSON.stringify({ v: 1, salt: b64(salt), check: await seal(k, CHECK) })); await hold(uid, k);
}
export async function unlockVault(uid: string, pass: string) {
  const m = JSON.parse(localStorage.getItem(metaKey(uid)) ?? "null"); if (!m) throw new Error("No offline passcode on this device.");
  const k = await derive(pass, unb64(m.salt)); let ok = false; try { ok = (await open(k, m.check)) === CHECK; } catch { /* wrong key */ }
  if (!ok) throw new Error("That passcode is not right."); await hold(uid, k);
}
/** Restores the key after a page reload within the same tab. */
export async function restoreVault(uid: string) {
  if (isUnlocked(uid)) return true; const raw = sessionStorage.getItem("cats.vk"); if (!raw) return false;
  try { const s = JSON.parse(raw); if (s.uid !== uid) return false; key = await crypto.subtle.importKey("raw", unb64(s.k) as BufferSource, "AES-GCM", true, ["encrypt", "decrypt"]); owner = uid; emit(); return true; } catch { return false; }
}
export function lockVault() { key = null; owner = null; sessionStorage.removeItem("cats.vk"); emit(); }
export function destroyVault(uid?: string) { lockVault(); if (uid) localStorage.removeItem(metaKey(uid)); else Object.keys(localStorage).filter((k) => k.startsWith("cats.vault.")).forEach((k) => localStorage.removeItem(k)); emit(); }
export const sealValue = async (v: unknown) => { if (!key) throw new LockedError(); return seal(key, v); };
export const openValue = async <T = any>(s: string): Promise<T> => { if (!key) throw new LockedError(); return open(key, s); };
