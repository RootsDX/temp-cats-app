import crypto from "node:crypto";
import { deleteObject, getObject, putObject, storageMode } from "./s3.js";
import type { Queryable } from "./db.js";
import { bad, HttpError } from "./errors.js";

/** Only these formats are accepted anywhere in CATS (documents, images, spreadsheets). Everything else is rejected. */
export const FORMATS: Record<string, { mime: string; kind: "pdf" | "image" | "excel" | "csv" }> = {
  pdf: { mime: "application/pdf", kind: "pdf" },
  png: { mime: "image/png", kind: "image" }, jpg: { mime: "image/jpeg", kind: "image" }, jpeg: { mime: "image/jpeg", kind: "image" },
  gif: { mime: "image/gif", kind: "image" }, webp: { mime: "image/webp", kind: "image" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "excel" },
  csv: { mime: "text/csv", kind: "csv" },
};
export const ICON_FORMATS = ["png", "jpg", "jpeg", "gif", "webp", "ico"]; // favicon may additionally be .ico
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_LIST = "PDF, PNG, JPG/JPEG, GIF, WEBP, XLSX, CSV";

/** Content sniffing: the file's bytes must match its extension. A renamed .exe or .svg never passes. */
export function sniff(buf: Buffer): string | null {
  const h = (n: number) => buf.subarray(0, n);
  if (buf.length < 4) return null;
  if (h(5).toString("latin1") === "%PDF-") return "pdf";
  if (h(8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (h(3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpg";
  if (["GIF87a", "GIF89a"].includes(h(6).toString("latin1"))) return "gif";
  if (h(4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (h(4).equals(Buffer.from([0, 0, 1, 0]))) return "ico";
  if (h(4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return buf.includes("xl/workbook.xml") ? "xlsx" : "zip";
  if (!buf.subarray(0, Math.min(buf.length, 8192)).includes(0)) { // text, must be valid UTF-8 to count as CSV
    try { new TextDecoder("utf-8", { fatal: true }).decode(buf); return "csv"; } catch { return null; }
  }
  return null;
}

export interface Checked { name: string; ext: string; mime: string; size: number; kind: string }
export function validateFile(name: string | undefined, buf: Buffer, allowed: string[] = Object.keys(FORMATS)): Checked {
  const clean = (name ?? "").replace(/[\\/\0]/g, "").replace(/[^\p{L}\p{N} ._()-]/gu, "_").slice(-150).trim();
  const ext = clean.includes(".") ? clean.split(".").pop()!.toLowerCase() : "";
  const fail = (m: string) => new HttpError(415, `${m} Allowed formats: ${allowed.map((x) => x.toUpperCase()).join(", ")}.`, "FIL-001");
  if (!clean) throw bad("A file name is required.");
  if (!buf.length) throw new HttpError(400, "The file is empty.", "FIL-002");
  if (buf.length > MAX_FILE_BYTES) throw new HttpError(413, `File is larger than ${MAX_FILE_BYTES / 1048576} MB.`, "FIL-003");
  if (!allowed.includes(ext)) throw fail(`".${ext || "(none)"}" files are not accepted.`);
  const real = sniff(buf);
  const same = real === ext || (real === "jpg" && ext === "jpeg");
  if (!same) throw fail(`The content of "${clean}" does not match a .${ext} file.`);
  const mime = ext === "ico" ? "image/x-icon" : FORMATS[ext].mime;
  return { name: clean, ext, mime, size: buf.length, kind: ext === "ico" ? "image" : FORMATS[ext].kind };
}

export async function storeFile(q: Queryable, c: Checked, buf: Buffer, o: { purpose: string; assetId?: string | null; orgUnitId?: string | null; userId: string }) {
  const sha = crypto.createHash("sha256").update(buf).digest("hex"); const id = crypto.randomUUID(); const useS3 = storageMode() === "s3";
  if (useS3) await putObject(`files/${id}`, buf); // written first: if the database insert later fails, the stray object is harmless
  await q.query(`INSERT INTO files (id,purpose,name,ext,mime,size,sha256,data,asset_id,org_unit_id,created_by,storage) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, o.purpose, c.name, c.ext, c.mime, c.size, sha, useS3 ? Buffer.alloc(0) : buf, o.assetId ?? null, o.orgUnitId ?? null, o.userId, useS3 ? "s3" : "db"]);
  return id;
}
export async function loadFile(q: Queryable, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = (await q.query<any>(`SELECT id, purpose, name, ext, mime, size, sha256, storage, data, asset_id AS "assetId", org_unit_id AS "orgUnitId" FROM files WHERE id=$1`, [id])).rows[0]; if (!r) return null;
  const data = r.storage === "s3" ? await getObject(`files/${r.id}`) : Buffer.from(r.data);
  if (crypto.createHash("sha256").update(data).digest("hex") !== r.sha256) throw new Error("Stored file failed its integrity check.");
  return { ...r, data };
}
/** Moves files kept in the database into object storage, a batch at a time. Safe to repeat. */
export async function migrateFilesToObjectStorage(q: Queryable, limit = 100) {
  if (storageMode() !== "s3") throw new Error("Object storage is not configured.");
  const rows = (await q.query<any>(`SELECT id, data, sha256 FROM files WHERE storage='db' ORDER BY created_at LIMIT $1`, [limit])).rows; let moved = 0;
  for (const r of rows) { const b = Buffer.from(r.data); if (crypto.createHash("sha256").update(b).digest("hex") !== r.sha256) continue; await putObject(`files/${r.id}`, b); await q.query(`UPDATE files SET storage='s3', data=$2 WHERE id=$1`, [r.id, Buffer.alloc(0)]); moved++; }
  const left = Number((await q.query<any>(`SELECT count(*)::int AS n FROM files WHERE storage='db'`)).rows[0].n); return { moved, remaining: left };
}
/** Removes a file record and, when it lives in object storage, the object too (best effort). */
export async function removeFile(q: Queryable, id: string) {
  if ((await q.query<any>(`SELECT 1 FROM files f JOIN assets a ON a.id=f.asset_id WHERE f.id=$1 AND a.legal_hold`, [id])).rows[0]) throw new Error("This file belongs to an asset under legal hold and cannot be deleted."); const r = (await q.query<any>(`DELETE FROM files WHERE id=$1 RETURNING storage`, [id])).rows[0]; if (r?.storage === "s3") await deleteObject(`files/${id}`).catch(() => {}); }
