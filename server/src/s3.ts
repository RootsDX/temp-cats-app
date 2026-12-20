import crypto from "node:crypto";

/** Minimal S3-compatible client (AWS S3, MinIO, Ceph, Cloudflare R2, Azure via gateway). Signature Version 4, no SDK needed. */
const hmac = (k: crypto.BinaryLike | crypto.KeyObject, d: string) => crypto.createHmac("sha256", k).update(d).digest();
const hex = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest("hex");
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export interface S3Config { endpoint: string; bucket: string; region: string; accessKey: string; secretKey: string; pathStyle: boolean }
export const s3Config = (): S3Config | null => {
  const e = process.env; if (!e.S3_BUCKET || !e.S3_ACCESS_KEY || !e.S3_SECRET_KEY) return null;
  const endpoint = (e.S3_ENDPOINT ?? `https://s3.${e.S3_REGION ?? "us-east-1"}.amazonaws.com`).replace(/\/$/, "");
  return { endpoint, bucket: e.S3_BUCKET, region: e.S3_REGION ?? "us-east-1", accessKey: e.S3_ACCESS_KEY, secretKey: e.S3_SECRET_KEY, pathStyle: e.S3_PATH_STYLE ? e.S3_PATH_STYLE === "true" : !!e.S3_ENDPOINT };
};
export const storageMode = () => (s3Config() ? "s3" : "db");

/** Builds the Authorization header for the given request. `headers` must include host, x-amz-content-sha256 and x-amz-date. Exported so it can be checked against AWS's published test vector. */
export function authorize(c: { accessKey: string; secretKey: string; region: string }, method: string, path: string, query: string, headers: Record<string, string>, payloadHash: string) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()])); const names = Object.keys(h).sort();
  const canonical = [method, path, query, names.map((n) => `${n}:${h[n]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const date = h["x-amz-date"].slice(0, 8); const scope = `${date}/${c.region}/s3/aws4_request`;
  const sts = ["AWS4-HMAC-SHA256", h["x-amz-date"], scope, hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac("AWS4" + c.secretKey, date), c.region), "s3"), "aws4_request");
  return `AWS4-HMAC-SHA256 Credential=${c.accessKey}/${scope}, SignedHeaders=${names.join(";")}, Signature=${crypto.createHmac("sha256", key).update(sts).digest("hex")}`;
}

async function call(c: S3Config, method: "PUT" | "GET" | "DELETE" | "HEAD", key: string, body?: Buffer) {
  const base = new URL(c.endpoint); const objPath = "/" + key.split("/").map(enc).join("/");
  const host = c.pathStyle ? base.host : `${c.bucket}.${base.host}`; const path = (c.pathStyle ? `/${enc(c.bucket)}` : "") + objPath;
  const payloadHash = hex(body ?? ""); const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const headers: Record<string, string> = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const auth = authorize(c, method, path, "", headers, payloadHash);
  const res = await fetch(`${base.protocol}//${host}${path}`, { method, headers: { ...headers, Authorization: auth, ...(body ? { "Content-Length": String(body.length) } : {}) }, body: body as any, signal: AbortSignal.timeout(30000) });
  return res;
}
export async function putObject(key: string, body: Buffer) { const c = s3Config()!; const r = await call(c, "PUT", key, body); if (!r.ok) throw new Error(`Object storage refused the upload (HTTP ${r.status}).`); }
export async function getObject(key: string) { const c = s3Config()!; const r = await call(c, "GET", key); if (!r.ok) throw new Error(`Object storage could not return the file (HTTP ${r.status}).`); return Buffer.from(await r.arrayBuffer()); }
export async function deleteObject(key: string) { const c = s3Config()!; await call(c, "DELETE", key); }
export async function checkStorage() { const c = s3Config(); if (!c) return { mode: "db" as const, ok: true }; try { const k = `health/${crypto.randomUUID()}`; await putObject(k, Buffer.from("ok")); await getObject(k); await deleteObject(k); return { mode: "s3" as const, ok: true, endpoint: c.endpoint, bucket: c.bucket }; } catch (e: any) { return { mode: "s3" as const, ok: false, error: e.message, bucket: c.bucket }; } }
