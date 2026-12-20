import { openDB, type DBSchema } from "idb";
import { api, ApiError, NetworkError } from "./api";
import { LockedError, isUnlocked, openValue, sealValue } from "./vault";

export type Action = "asset.create" | "asset.update" | "work.record" | "chem.transaction";
export type LocalState = "pending" | "syncing" | "quarantined" | "failed" | "conflict" | "synced";
export interface QueuedTx { clientTxId: string; action: Action; entityId?: string; payload: any; createdAt: string; state: LocalState; error?: string; conflict?: any; label: string; userId: string }

/** What is actually stored: sensitive parts are sealed with the device passcode. Older plain records (from before encryption) are still readable and are sealed by migratePlain(). */
type StoredTx = Pick<QueuedTx, "clientTxId" | "action" | "entityId" | "createdAt" | "state" | "userId"> & { sealed?: string } & Partial<Pick<QueuedTx, "payload" | "label" | "error" | "conflict">>;
interface Schema extends DBSchema {
  queue: { key: string; value: StoredTx };
  cache: { key: string; value: { key: string; at: string; data?: any; sealed?: string } };
}
const dbp = openDB<Schema>("cats-offline", 1, { upgrade(d) { d.createObjectStore("queue", { keyPath: "clientTxId" }); d.createObjectStore("cache", { keyPath: "key" }); } });

const sealTx = async (t: QueuedTx): Promise<StoredTx> => ({ clientTxId: t.clientTxId, action: t.action, entityId: t.entityId, createdAt: t.createdAt, state: t.state, userId: t.userId, sealed: await sealValue({ payload: t.payload, label: t.label, error: t.error, conflict: t.conflict }) });
const openTx = async (s: StoredTx): Promise<QueuedTx> => s.sealed ? { ...s, ...(await openValue(s.sealed)) } as QueuedTx : (s as QueuedTx);
const ready = (userId?: string) => (userId ? isUnlocked(userId) : true);

export async function cacheSet(key: string, data: any) { try { const uid = key.split(":")[0]; if (!isUnlocked(uid)) return; await (await dbp).put("cache", { key, at: new Date().toISOString(), sealed: await sealValue(data) }); } catch { /* quota or locked */ } }
export async function cacheGet<T = any>(key: string): Promise<{ at: string; data: T } | undefined> {
  const r = await (await dbp).get("cache", key); if (!r) return undefined;
  try { return { at: r.at, data: r.sealed ? await openValue<T>(r.sealed) : (r.data as T) }; } catch { return undefined; }
}
export async function clearLocal() { const d = await dbp; await d.clear("cache"); await d.clear("queue"); }
/** Seals anything saved before encryption existed. Called once after the passcode is created. */
export async function migratePlain(userId: string) {
  const d = await dbp;
  for (const t of await d.getAll("queue")) if (!t.sealed && t.userId === userId) await d.put("queue", await sealTx(t as QueuedTx));
  for (const c of await d.getAll("cache")) if (!c.sealed && c.key.startsWith(userId + ":")) await d.put("cache", { key: c.key, at: c.at, sealed: await sealValue(c.data) });
}

/** Network-first read with transparent fall-back to the last good copy. `stale` tells the UI the data may be old. */
export async function cachedGet<T>(path: string, userId: string): Promise<{ data: T; stale?: string }> {
  const key = `${userId}:${path}`;
  try { const data = await api<T>(path); void cacheSet(key, data); return { data }; }
  catch (e) {
    if (e instanceof NetworkError) { const c = await cacheGet<T>(key); if (c) return { data: c.data, stale: c.at }; }
    throw e;
  }
}

const listeners = new Set<() => void>();
export const onQueueChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const emit = () => listeners.forEach((f) => f());

export async function listQueue(userId: string): Promise<QueuedTx[]> { if (!ready(userId)) return []; const rows = (await (await dbp).getAll("queue")).filter((t) => t.userId === userId); return (await Promise.all(rows.map(openTx))).sort((a, b) => a.createdAt.localeCompare(b.createdAt)); }
/** Changes waiting on the device even while it is locked (only counts, no content). */
export async function pendingCountRaw(userId: string) { return (await (await dbp).getAll("queue")).filter((t) => t.userId === userId && t.state !== "synced").length; }
export async function pendingCount(userId: string) { return pendingCountRaw(userId); }

export async function enqueue(userId: string, tx: Omit<QueuedTx, "clientTxId" | "createdAt" | "state" | "userId">) {
  const full: QueuedTx = { ...tx, clientTxId: crypto.randomUUID(), createdAt: new Date().toISOString(), state: "pending", userId };
  if (!isUnlocked(userId)) throw new LockedError();
  await (await dbp).put("queue", await sealTx(full)); emit(); return full;
}
export async function removeFromQueue(id: string) { await (await dbp).delete("queue", id); emit(); }
export async function updateQueued(id: string, patch: Partial<QueuedTx>) { const d = await dbp; const t = await d.get("queue", id); if (t) { if (!isUnlocked(t.userId)) throw new LockedError(); await d.put("queue", await sealTx({ ...(await openTx(t)), ...patch })); emit(); } }
export async function getQueued(id: string) { const t = await (await dbp).get("queue", id); return t && isUnlocked(t.userId) ? openTx(t) : undefined; }
/** Offline-created assets have no server id yet; this id lets the app open and edit them before they sync. */
export const localAssetId = (txId: string) => `local-${txId}`;
export const isLocalAsset = (id?: string) => !!id && id.startsWith("local-");
export const txOfLocal = (id: string) => id.slice(6);

let flushing = false;
/** Send queued transactions in order. Idempotent: the server de-duplicates on clientTxId, so a retry after a lost response is safe. */
export async function flush(userId: string): Promise<{ sent: number }> {
  if (flushing || !ready(userId)) return { sent: 0 };
  flushing = true;
  try {
    const todo = (await listQueue(userId)).filter((t) => t.state === "pending" || t.state === "syncing");
    if (!todo.length) return { sent: 0 };
    for (const t of todo) await updateQueued(t.clientTxId, { state: "syncing" });
    let results: any[];
    try {
      const r = await api<{ results: any[] }>("/sync/batch", { method: "POST", body: { deviceId: deviceId(), transactions: todo.map((t) => ({ clientTxId: t.clientTxId, action: t.action, entityId: t.entityId, payload: t.payload, createdAt: t.createdAt })) } });
      results = r.results;
    } catch (e) {
      for (const t of todo) await updateQueued(t.clientTxId, { state: "pending" });
      if (e instanceof NetworkError) return { sent: 0 };
      throw e;
    }
    for (const r of results) {
      if (r.state === "synced" || r.state === "resolved" || r.state === "discarded") await removeFromQueue(r.clientTxId);
      else await updateQueued(r.clientTxId, { state: r.state, error: r.error, conflict: r.conflict });
    }
    return { sent: results.filter((r) => r.state === "synced").length };
  } finally { flushing = false; }
}
function deviceId() { let d = localStorage.getItem("cats.device"); if (!d) { d = crypto.randomUUID(); localStorage.setItem("cats.device", d); } return d; }

/** Try online first; if the network is unavailable, queue the change and tell the caller it was saved locally. */
export async function submitOrQueue<T>(userId: string, online: () => Promise<T>, tx: Parameters<typeof enqueue>[1]): Promise<{ queued: false; result: T } | { queued: true }> {
  if (navigator.onLine) {
    try { return { queued: false, result: await online() }; }
    catch (e) { if (!(e instanceof NetworkError)) throw e; }
  }
  await enqueue(userId, tx);
  return { queued: true };
}
export { ApiError };

/** Compact copy of every asset the person may see, so scanning and look-up still work with no signal. Refreshed at most every 6 hours. */
export async function refreshIndex(userId: string, force = false) {
  if (!isUnlocked(userId)) return;
  const have = await cacheGet<any>(`${userId}:index`); if (!force && have && Date.now() - new Date(have.at).getTime() < 6 * 3600_000) return;
  try {
    const r = await api<{ rows: any[]; generatedAt: string }>("/assets-index"); await cacheSet(`${userId}:index`, r);
    // reference data the registration form needs, so a new asset can be registered with no signal
    await cachedGet("/categories", userId); const org = (await cachedGet<any[]>("/org", userId)).data;
    for (const u of org.filter((x) => ["department", "unit", "facility", "site", "business_unit"].includes(x.type)).slice(0, 60)) await cachedGet(`/users?unitId=${u.id}`, userId).catch(() => {});
  } catch { /* offline: keep what we have */ }
}
export async function lookupIndex(userId: string, term: string) {
  const idx = await cacheGet<{ rows: any[]; generatedAt: string }>(`${userId}:index`); if (!idx) return { rows: [] as any[], at: undefined as string | undefined };
  const t = term.trim().toLowerCase(); return { rows: idx.data.rows.filter((r) => r.assetNo.toLowerCase() === t || (t.length >= 3 && (r.name.toLowerCase().includes(t) || r.assetNo.toLowerCase().includes(t)))).slice(0, 25), at: idx.data.generatedAt };
}
