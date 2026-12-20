import express, { type Request, type Response, type Router } from "express";
import { z } from "zod";
import type { Db } from "./db.js";
import { scopeFor, require_, type AuthUser } from "./access.js";
import * as Admin from "./admin.js";
import * as Imp from "./imports.js";
import * as A from "./assets.js";
import { assertClean } from "./virus.js";
import { ALLOWED_LIST, ICON_FORMATS, loadFile, removeFile, storeFile, validateFile } from "./files.js";
import { asFormat, labelsPdf, qrPng, render, type Col } from "./tabular.js";
import { audit } from "./audit.js";
import * as PB from "./platformbrand.js";
import { bad, forbidden, notFound, HttpError } from "./errors.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => express.RequestHandler;
const raw = express.raw({ type: () => true, limit: "11mb" });
const fileName = (req: Request) => { try { return decodeURIComponent(String(req.header("X-File-Name") ?? "")); } catch { return ""; } };
const body = (req: Request) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
const baseUrl = (req: Request) => process.env.PUBLIC_URL ?? `${req.protocol}://${req.get("host")}`;
const send = (res: Response, out: { body: Buffer; mime: string; ext: string }, name: string) => { res.setHeader("Content-Type", out.mime); res.setHeader("Content-Disposition", `attachment; filename="${name}.${out.ext}"`); res.send(out.body); };

export const ASSET_COLS: Col[] = [
  { key: "assetNo", header: "Asset no.", width: 16 }, { key: "name", header: "Name", width: 30 }, { key: "category", header: "Category", width: 12 }, { key: "orgUnitName", header: "Unit", width: 20 },
  { key: "ownerName", header: "Owner", width: 18 }, { key: "custodianName", header: "Custodian", width: 18 }, { key: "location", header: "Location", width: 18 }, { key: "risk", header: "Risk", width: 9 },
  { key: "lifecycle", header: "Lifecycle", width: 13 }, { key: "condition", header: "Condition", width: 14 }, { key: "compliance", header: "Compliance", width: 13 }, { key: "evidenceState", header: "Evidence", width: 13 }, { key: "expiryDate", header: "Expiry", width: 12 },
];
async function allAssets(db: Db, u: AuthUser, f: any, cap = 5000) {
  const out: any[] = []; for (let p = 1; out.length < cap; p++) { const r = await A.listAssets(db, u, { ...f, page: p, pageSize: 100 }); out.push(...r.rows); if (out.length >= r.total || !r.rows.length) break; }
  return out.slice(0, cap);
}

export function publicBranding(app: express.Express, db: Db, wrap: W) {
  const portalId = async (slug: unknown) => { if (typeof slug === "string" && slug) return (await db.query<any>(`SELECT id FROM clients WHERE slug=$1`, [slug])).rows[0]?.id ?? null; return null; }; // the sign-in page shows the RootsDX product identity unless a client portal link (?portal=slug) is used
  app.get("/api/branding", wrap(async (req) => { const b = await Admin.getBranding(db, await portalId(req.query.portal)); return { appName: b.appName || "CATS", hasLogo: !!b.logoFileId, hasFavicon: !!b.faviconFileId, logoUrl: b.logoUrl, faviconUrl: b.faviconUrl, themeColor: b.themeColor, badge: { enabled: b.badge?.enabled !== false, text: b.badge?.text ?? null, hasLogo: !!b.badge?.logoFileId }, version: b.updatedAt ?? null }; }));
  app.get("/api/platform-brand", wrap(async () => PB.publicPlatform(await PB.getPlatformBrand(db))));
  for (const slot of ["side", "footer"] as const)
    app.get(`/api/platform-brand/badge/${slot}`, async (_req, res, next) => {
      try { const id = (await PB.getPlatformBrand(db))[slot].logoFileId; const f = id ? await loadFile(db, id) : null; if (!f) return res.status(404).end();
        res.setHeader("Content-Type", f.mime); res.setHeader("Cache-Control", "public, max-age=300"); res.setHeader("Content-Disposition", "inline"); res.send(f.data);
      } catch (e) { next(e); }
    });
  for (const [path, key] of [["logo", "logoFileId"], ["icon", "iconFileId"]] as const)
    app.get(`/api/platform-brand/${path}`, async (_req, res, next) => {
      try {
        const id = (await PB.getPlatformBrand(db))[key]; const f = id ? await loadFile(db, id) : null; if (!f) return res.status(404).end();
        res.setHeader("Content-Type", f.mime); res.setHeader("Cache-Control", "public, max-age=300"); res.setHeader("Content-Disposition", "inline"); res.send(f.data);
      } catch (e) { next(e); }
    });
  app.get("/api/branding/badge", async (req, res, next) => {
    try { const id = (await Admin.getBranding(db, await portalId(req.query.portal))).badge?.logoFileId; const f = id ? await loadFile(db, id) : null; if (!f) return res.status(404).end();
      res.setHeader("Content-Type", f.mime); res.setHeader("Cache-Control", "public, max-age=300"); res.setHeader("Content-Disposition", "inline"); res.send(f.data);
    } catch (e) { next(e); }
  });
  for (const [path, key] of [["logo", "logoFileId"], ["favicon", "faviconFileId"]] as const)
    app.get(`/api/branding/${path}`, async (_req, res, next) => {
      try {
        const id = (await Admin.getBranding(db, await portalId(_req.query.portal)))[key]; const f = id ? await loadFile(db, id) : null;
        if (!f) return res.status(404).end();
        res.setHeader("Content-Type", f.mime); res.setHeader("Cache-Control", "public, max-age=300"); res.setHeader("Content-Disposition", "inline"); res.send(f.data);
      } catch (e) { next(e); }
    });
}

export function registerBatch2(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser) {
  // ---- self-service ----
  api.post("/auth/change-password", wrap(async (req) => {
    const { current, next } = z.object({ current: z.string(), next: z.string() }).parse(req.body);
    const r = await db.tx((q) => Admin.changeOwnPassword(q, user(req), current, next));
    return { ok: true, ...r, relogin: true };
  }));

  // ---- user administration ----
  api.get("/admin/roles", wrap(async (req) => Admin.grantable(user(req)).map((r) => ({ id: r }))));
  api.get("/admin/users", wrap(async (req) => Admin.listUsers(db, user(req), req.query)));
  api.get("/admin/users/export", wrap(async (req, res) => {
    const rows = (await Admin.listUsers(db, user(req), req.query)).map((r: any) => ({ ...r, roleText: r.roles.map((x: any) => `${x.roleLabel} @ ${x.scopeName}`).join("; ") }));
    await audit(db, user(req), { objectType: "export", action: "export.users", after: { rows: rows.length } });
    send(res, await render(asFormat(req.query.format), "CATS users", [{ key: "name", header: "Name", width: 24 }, { key: "email", header: "Email", width: 30 }, { key: "status", header: "Status", width: 10 }, { key: "roleText", header: "Roles", width: 50 }], rows), "cats-users");
  }));
  api.post("/admin/users", wrap(async (req, res) => { const r = await db.tx((q) => Admin.createUser(q, user(req), req.body)); res.status(201); return r; }));
  api.patch("/admin/users/:id", wrap(async (req) => db.tx((q) => Admin.updateUser(q, user(req), req.params.id, req.body))));
  api.post("/admin/users/:id/roles", wrap(async (req) => db.tx((q) => Admin.addRole(q, user(req), req.params.id, req.body))));
  api.delete("/admin/users/:id/roles/:rid", wrap(async (req) => db.tx((q) => Admin.removeRole(q, user(req), req.params.id, req.params.rid))));
  api.post("/admin/users/:id/reset-password", wrap(async (req) => db.tx((q) => Admin.resetPassword(q, user(req), req.params.id))));

  // ---- organisation ----
  api.get("/admin/org", wrap(async (req) => Admin.listOrgAdmin(db, user(req))));
  api.post("/admin/org", wrap(async (req, res) => { const r = await db.tx((q) => Admin.createUnit(q, user(req), req.body)); res.status(201); return r; }));
  api.get("/admin/org-types", wrap(async (req) => Admin.listOrgTypes(db, user(req))));
  api.post("/admin/org-types", wrap(async (req, res) => { const r = await db.tx((q) => Admin.createOrgType(q, user(req), req.body)); res.status(201); return r; }));
  api.patch("/admin/org-types/:id", wrap(async (req) => db.tx((q) => Admin.updateOrgType(q, user(req), req.params.id, req.body))));
  api.delete("/admin/org-types/:id", wrap(async (req) => db.tx((q) => Admin.deleteOrgType(q, user(req), req.params.id))));
  api.patch("/admin/org/:id", wrap(async (req) => db.tx((q) => Admin.updateUnit(q, user(req), req.params.id, req.body))));

  // ---- branding (logo / favicon upload) ----
  const brand = (kind: "logo" | "favicon" | "badge") => wrap(async (req) => {
    const u = user(req); if (!u.isSystem || !u.clientId) throw forbidden("Only the System Admin, working inside a client, can change branding.");
    const buf = body(req); const allowed = kind !== "favicon" ? ICON_FORMATS.filter((x) => x !== "ico") : ICON_FORMATS;
    const chk = validateFile(fileName(req), buf, allowed); await assertClean(buf);
    if (buf.length > 2 * 1024 * 1024) throw new HttpError(413, "Branding images must be 2 MB or smaller.", "FIL-003");
    return db.tx(async (q) => {
      const cur = await Admin.getBranding(q, u.clientId); const old = kind === "logo" ? cur.logoFileId : kind === "badge" ? cur.badge?.logoFileId : cur.faviconFileId;
      const id = await storeFile(q, chk, buf, { purpose: kind === "badge" ? "logo" : kind, userId: u.id });
      const next = await Admin.saveBranding(q, u, kind === "logo" ? { logoFileId: id } : kind === "badge" ? ({ badge: { logoFileId: id } } as any) : { faviconFileId: id });
      if (old) await removeFile(q, old);
      return { ok: true, ...next };
    });
  });
  api.put("/admin/branding/logo", raw, brand("logo")); api.put("/admin/branding/favicon", raw, brand("favicon")); api.put("/admin/branding/badge", raw, brand("badge"));
  api.delete("/admin/branding/:kind", wrap(async (req) => db.tx(async (q) => {
    if (req.params.kind === "badge") { const c0 = await Admin.getBranding(q, user(req).clientId); const n0 = await Admin.saveBranding(q, user(req), { badge: { logoFileId: null } } as any); if (c0.badge?.logoFileId) await removeFile(q, c0.badge.logoFileId); return n0; }
    const k = req.params.kind === "logo" ? "logoFileId" : req.params.kind === "favicon" ? "faviconFileId" : null; if (!k) throw notFound();
    const cur = await Admin.getBranding(q, user(req).clientId); const next = await Admin.saveBranding(q, user(req), { [k]: null } as any); if ((cur as any)[k]) await removeFile(q, (cur as any)[k]); return next;
  })));
  // ---- platform identity (System Admin only): replaces the RootsDX logo on the sign-in page, menu and "Powered by" ----
  const platformFile = (kind: "logo" | "icon" | PB.Slot) => wrap(async (req) => {
    const u = user(req); PB.needPlatformAdmin(u);
    const buf = body(req); const chk = validateFile(fileName(req), buf, ICON_FORMATS.filter((x) => x !== "ico")); await assertClean(buf);
    if (buf.length > 2 * 1024 * 1024) throw new HttpError(413, "Images must be 2 MB or smaller.", "FIL-003");
    return db.tx(async (q) => { const cur = await PB.getPlatformBrand(q); const old = kind === "logo" ? cur.logoFileId : kind === "icon" ? cur.iconFileId : cur[kind].logoFileId; const id = await storeFile(q, chk, buf, { purpose: kind === "icon" ? "favicon" : "logo", userId: u.id });
      const next = await PB.savePlatformBrand(q, u, kind === "logo" ? { logoFileId: id } : kind === "icon" ? { iconFileId: id } : ({ [kind]: { logoFileId: id } } as any)); if (old) await removeFile(q, old); return PB.publicPlatform(next); });
  });
  api.put("/system/platform-brand/logo", raw, platformFile("logo")); api.put("/system/platform-brand/icon", raw, platformFile("icon")); api.put("/system/platform-brand/badge-side", raw, platformFile("side")); api.put("/system/platform-brand/badge-footer", raw, platformFile("footer"));
  api.get("/system/platform-brand", wrap(async (req) => { PB.needPlatformAdmin(user(req)); return PB.publicPlatform(await PB.getPlatformBrand(db)); }));
  api.patch("/system/platform-brand", wrap(async (req) => db.tx(async (q) => { const b = z.object({ name: z.string().optional(), url: z.string().optional(), side: z.object({ enabled: z.boolean().optional(), text: z.string().optional() }).optional(), footer: z.object({ enabled: z.boolean().optional(), text: z.string().optional() }).optional() }).parse(req.body); return PB.publicPlatform(await PB.savePlatformBrand(q, user(req), b as any)); })));
  api.delete("/system/platform-brand/:kind", wrap(async (req) => { if (!["logo", "icon", "side", "footer"].includes(req.params.kind)) throw notFound(); return db.tx(async (q) => PB.publicPlatform(await PB.clearPlatformFile(q, user(req), req.params.kind as any))); }));
  api.patch("/admin/branding", wrap(async (req) => db.tx((q) => { const b = z.object({ appName: z.string().optional(), themeColor: z.string().nullable().optional(), badge: z.object({ enabled: z.boolean().optional(), text: z.string().nullable().optional() }).optional() }).parse(req.body); const p: any = {}; if (b.badge) p.badge = b.badge; if (b.appName !== undefined) p.appName = b.appName.trim(); if (b.themeColor !== undefined) p.themeColor = b.themeColor; return Admin.saveBranding(q, user(req), p); })));
  api.get("/admin/branding", wrap(async (req) => Admin.getBranding(db, user(req).clientId)));

  // ---- files: upload for an asset (evidence / photos / documents), list, download ----
  api.post("/assets/:id/upload", raw, wrap(async (req, res) => {
    const a = await A.getAsset(db, user(req), req.params.id);
    const purpose = req.query.purpose === "evidence" ? "evidence" : "asset";
    await require_(db, user(req), purpose === "evidence" ? "evidence.upload" : "asset.edit", a.orgUnitId);
    const chk = validateFile(fileName(req), body(req)); await assertClean(body(req));
    const id = await storeFile(db, chk, body(req), { purpose, assetId: a.id, orgUnitId: a.orgUnitId, userId: user(req).id });
    await audit(db, user(req), { objectType: "asset", objectId: a.id, unitId: a.orgUnitId, action: `file.uploaded`, after: { name: chk.name, size: chk.size, purpose } });
    res.status(201); return { fileId: id, name: chk.name, size: chk.size, kind: chk.kind };
  }));
  api.get("/assets/:id/files", wrap(async (req) => { await A.getAsset(db, user(req), req.params.id);
    return (await db.query<any>(`SELECT f.id, f.name, f.ext, f.mime, f.size, f.purpose, f.created_at AS "createdAt", u.name AS "by" FROM files f LEFT JOIN users u ON u.id=f.created_by WHERE f.asset_id=$1 AND f.purpose IN ('asset','evidence') ORDER BY f.created_at DESC`, [req.params.id])).rows; }));
  api.get("/files/:id", async (req, res, next) => {
    try {
      const f = await loadFile(db, req.params.id); if (!f) throw notFound("File not found");
      const u = user(req);
      if (f.assetId) { const a = await A.getAsset(db, u, f.assetId);
        if ((await db.query<any>(`SELECT 1 FROM evidence WHERE file_ref=$1 AND classification='restricted'`, [f.id])).rows[0] && !(await scopeFor(db, u, "evidence.verify")).has(a.orgUnitId)) throw forbidden("This evidence is restricted to compliance officers and administrators."); }
      else if (f.purpose === "report") { const b = (await db.query<any>(`SELECT created_by FROM files WHERE id=$1`, [f.id])).rows[0]; if (b.created_by !== u.id) throw notFound("File not found"); }
      else if (f.purpose === "import") { const b = (await db.query<any>(`SELECT created_by FROM files WHERE id=$1`, [f.id])).rows[0]; if (b.created_by !== u.id && !u.assignments.some((a) => ["global_admin", "country_admin"].includes(a.role))) throw notFound("File not found"); }
      else throw notFound("File not found");
      res.setHeader("Content-Type", f.mime); res.setHeader("Content-Disposition", `${(f.mime.startsWith("image/") || f.mime === "application/pdf") && req.query.inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`); res.send(f.data);
    } catch (e) { next(e); }
  });

  // ---- downloads: assets (csv/xlsx/pdf), QR labels (png / pdf sheet) ----
  const exportAssets = wrap(async (req, res) => {
    const u = user(req); if (!(await scopeFor(db, u, "export")).size) throw forbidden();
    const fmt = asFormat(req.params.fmt ?? req.query.format); const rows = await allAssets(db, u, req.query);
    await audit(db, u, { objectType: "export", action: `export.assets.${fmt}`, after: { rows: rows.length } });
    send(res, await render(fmt, "CATS asset register", ASSET_COLS, rows), "cats-assets"); return undefined;
  });
  api.get("/assets/export", exportAssets); api.get("/assets/export.:fmt", exportAssets);
  api.get("/assets/labels.pdf", wrap(async (req, res) => {
    const u = user(req); const ids = String(req.query.ids ?? "").split(",").filter(Boolean);
    const rows = (await allAssets(db, u, req.query, 300)).filter((a) => !ids.length || ids.includes(a.id));
    if (!rows.length) throw bad("No assets match; nothing to print."); res.setHeader("Content-Type", "application/pdf"); res.setHeader("Content-Disposition", 'attachment; filename="cats-qr-labels.pdf"');
    res.send(await labelsPdf(rows.map((a) => ({ id: a.id, assetNo: a.assetNo, name: a.name, unit: a.orgUnitName })), baseUrl(req))); return undefined;
  }));
  api.get("/assets/:id/label.png", wrap(async (req, res) => { const a = await A.getAsset(db, user(req), req.params.id); res.setHeader("Content-Type", "image/png"); res.setHeader("Content-Disposition", `attachment; filename="${a.assetNo}-qr.png"`); res.send(await qrPng(`${baseUrl(req)}/assets/${a.id}`)); return undefined; }));

  // ---- bulk import ----
  const ik = (req: Request) => { const k = req.params.kind; if (k !== "users" && k !== "assets" && k !== "org") throw notFound(); return k; };
  api.get("/import/template/:kind", wrap(async (req, res) => { const out = await Imp.template(db, ik(req), req.query.category as string | undefined, asFormat(req.query.format ?? "xlsx"), user(req).clientId); send(res, out, `cats-${req.params.kind}-template`); return undefined; }));
  api.get("/import/batches", wrap(async (req) => Imp.listBatches(db, user(req))));
  api.get("/import/batches/:id", wrap(async (req) => Imp.batchDetail(db, user(req), req.params.id)));
  api.get("/import/batches/:id/report", wrap(async (req, res) => {
    const b = await Imp.batchDetail(db, user(req), req.params.id);
    send(res, await render(asFormat(req.query.format), `Import ${b.file_name}`, [{ key: "row", header: "Row", width: 6 }, { key: "status", header: "Result", width: 8 }, { key: "ref", header: "Reference", width: 22 }, { key: "message", header: "Message", width: 70 }], b.results), `import-report-${b.id.slice(0, 8)}`); return undefined;
  }));
  api.post("/import/:kind", raw, wrap(async (req) => {
    const q = z.object({ mode: z.enum(["validate", "commit"]).default("validate"), policy: z.enum(["all_or_nothing", "skip_invalid"]).default("all_or_nothing"), submit: z.enum(["true", "false"]).default("false") }).parse(req.query);
    return Imp.runImport(db, user(req), ik(req), fileName(req), body(req), { mode: q.mode, policy: q.policy, submit: q.submit === "true" });
  }));
  api.get("/formats", wrap(async () => ({ allowed: ALLOWED_LIST, maxMb: 10 })));
}
