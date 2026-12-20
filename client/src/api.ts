export class ApiError extends Error { constructor(public status: number, public code: string, message: string, public details?: any) { super(message); } }
export class NetworkError extends Error { constructor() { super("You appear to be offline."); } }

let token: string | null = localStorage.getItem("cats.token");
export const setToken = (t: string | null) => { token = t; t ? localStorage.setItem("cats.token", t) : localStorage.removeItem("cats.token"); };
export const getToken = () => token;
let onUnauthorised: () => void = () => {};
export const setUnauthorisedHandler = (f: () => void) => { onUnauthorised = f; };

export async function api<T = any>(path: string, opts: { method?: string; body?: any; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api" + path, {
      method: opts.method ?? "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...opts.headers },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
  } catch { throw new NetworkError(); }
  if (res.status === 401 && token && !path.startsWith("/auth/")) { setToken(null); onUnauthorised(); }
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("json") ? await res.json() : await res.text();
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "ERROR", data?.error?.message ?? "Request failed", data?.error?.details);
  return data as T;
}
export const qs = (o: Record<string, any>) => { const p = new URLSearchParams(); Object.entries(o).forEach(([k, v]) => v !== undefined && v !== "" && v !== null && p.set(k, String(v))); const s = p.toString(); return s ? "?" + s : ""; };

/** Formats CATS accepts for uploads. Checked here for fast feedback and again on the server (extension + file content). */
export const UPLOAD_FORMATS = ["pdf", "png", "jpg", "jpeg", "gif", "webp", "xlsx", "csv"];
export const ACCEPT = UPLOAD_FORMATS.map((e) => "." + e).join(",");
export function checkFile(f: File, allowed = UPLOAD_FORMATS, maxMb = 10): string | null {
  const ext = f.name.includes(".") ? f.name.split(".").pop()!.toLowerCase() : "";
  if (!allowed.includes(ext)) return `".${ext || "?"}" files are not accepted. Allowed: ${allowed.map((x) => x.toUpperCase()).join(", ")}.`;
  if (f.size === 0) return "The file is empty."; if (f.size > maxMb * 1048576) return `File is larger than ${maxMb} MB.`;
  return null;
}
export async function upload<T = any>(path: string, f: File, method = "POST"): Promise<T> {
  let res: Response;
  try { res = await fetch("/api" + path, { method, headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(f.name), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: f }); }
  catch { throw new NetworkError(); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "ERROR", data?.error?.message ?? "Upload failed", data?.error?.details);
  return data as T;
}
export async function download(path: string, fallbackName = "download") {
  const res = await fetch("/api" + path, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d?.error?.code ?? "ERROR", d?.error?.message ?? "Download failed"); }
  const cd = res.headers.get("content-disposition") ?? ""; const m = cd.match(/filename\*=UTF-8''([^;]+)/) ?? cd.match(/filename="([^"]+)"/);
  const url = URL.createObjectURL(await res.blob()); const a = document.createElement("a"); a.href = url; a.download = m ? decodeURIComponent(m[1]) : fallbackName; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
/** Opens an image or PDF in a new tab so it can be read without saving it first. Other file types are downloaded. */
export async function view(path: string) {
  const win = window.open("", "_blank");
  try {
    const res = await fetch("/api" + path + (path.includes("?") ? "&" : "?") + "inline=1", { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d?.error?.code ?? "ERROR", d?.error?.message ?? "Could not open the file"); }
    const type = res.headers.get("content-type") ?? ""; const blob = await res.blob();
    if (!/^image\/|application\/pdf/.test(type)) { win?.close(); return download(path); }
    const url = URL.createObjectURL(blob); if (win) win.location.href = url; else window.open(url, "_blank"); setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { win?.close(); throw e; }
}
export const downloadCsv = (query: Record<string, any>) => download("/assets/export" + qs({ ...query, format: "csv" }));

/** Resumable upload (OFF-012): sends 256 KB pieces, remembers progress, and carries on after a dropped connection or a page reload. */
export async function uploadResumable(assetId: string, f: File, purpose: "asset" | "evidence", onProgress?: (pct: number) => void): Promise<{ fileId: string; name: string; size: number }> {
  const key = `cats.upload.${assetId}.${purpose}.${f.name}.${f.size}.${f.lastModified}`; let id: string | null = null; let chunkSize = 262144;
  try { id = localStorage.getItem(key); } catch { /* storage unavailable */ }
  let st: any = null; if (id) { try { st = await api<any>(`/uploads/${id}`); if (st.status !== "open") st = null; } catch { st = null; } }
  if (!st) { const c = await api<any>("/uploads", { method: "POST", body: { assetId, purpose, name: f.name, size: f.size } }); id = c.id; try { localStorage.setItem(key, c.id); } catch { /* ignore */ } st = await api<any>(`/uploads/${id}`); }
  chunkSize = st.chunkSize; const have = new Set<number>(st.received); const n = st.chunks; onProgress?.(Math.round((have.size / n) * 100));
  for (let i = 0; i < n; i++) {
    if (have.has(i)) continue; const part = f.slice(i * chunkSize, Math.min(f.size, (i + 1) * chunkSize)); let ok = false;
    for (let t = 0; t < 4 && !ok; t++) {
      try { const res = await fetch(`/api/uploads/${id}/chunks/${i}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: part });
        if (res.ok) ok = true; else if (res.status >= 400 && res.status < 500) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d?.error?.code ?? "ERROR", d?.error?.message ?? "Upload failed"); } }
      catch (e) { if (e instanceof ApiError) throw e; await new Promise((r) => setTimeout(r, 800 * (t + 1))); }
    }
    if (!ok) throw new Error(`Connection lost at ${Math.round((i / n) * 100)}%. Choose the same file again to carry on from there.`);
    have.add(i); onProgress?.(Math.round((have.size / n) * 100));
  }
  const done = await api<any>(`/uploads/${id}/complete`, { method: "POST" }); try { localStorage.removeItem(key); } catch { /* ignore */ }
  return done;
}
