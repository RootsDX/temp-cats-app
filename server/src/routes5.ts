import { samlEnabled } from "./saml.js";
import { recoveryStatus } from "./recovery.js";
import type { Express, Request, Response, Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import type { Db } from "./db.js";
import type { AuthUser } from "./access.js";
import * as Sec from "./security.js";
import * as I from "./integrations.js";
import { HttpError, forbidden } from "./errors.js";
import { audit } from "./audit.js";
import { scannerStatus } from "./virus.js";
import { scopeFor } from "./access.js";
import { checkStorage, storageMode } from "./s3.js";
import { migrateFilesToObjectStorage } from "./files.js";
import { folderImportConfig } from "./folderimport.js";
import * as Fu from "./fusion.js";
import * as OA from "./oauth.js";
import * as SL from "./storagelimits.js";
import { listUnits } from "./units.js";
import * as SP from "./spares.js";
import * as A2 from "./alerts2.js";
import * as OP from "./orgplus.js";
import * as C2 from "./compliance2.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => any;
/** Public endpoints: no session yet. */
export function registerPublicAuth(app: Express, db: Db, wrap: W, secret: string, issue: (u: any, o: { sso: boolean }) => any) {
  app.post("/api/auth/forgot", wrap(async (req) => db.tx((q) => Sec.forgotPassword(q, z.object({ email: z.string().email() }).parse(req.body).email))));
  app.post("/api/auth/set-password", wrap(async (req) => { const i = z.object({ token: z.string().min(20).max(100), password: z.string().min(1).max(200) }).parse(req.body); return db.tx((q) => Sec.setPasswordWithToken(q, i.token, i.password)); }));
  app.post("/api/auth/mfa/verify", wrap(async (req) => {
    const i = z.object({ mfaToken: z.string(), code: z.string().min(6).max(20) }).parse(req.body); let p: any;
    try { p = jwt.verify(i.mfaToken, secret); } catch { throw new HttpError(401, "The sign-in timed out. Enter your password again.", "SEC-004"); }
    if (p.purpose !== "mfa") throw new HttpError(401, "Invalid sign-in step.", "SEC-004");
    Sec.throttle(`mfa:${p.sub}`, 5, 15 * 60_000);
    const u = (await db.query<any>(`SELECT * FROM users WHERE id=$1 AND status='active'`, [p.sub])).rows[0];
    if (!u || !(await db.tx((q) => Sec.checkSecondFactor(q, u.id, i.code)))) { await audit(db, null, { objectType: "auth", action: "auth.mfa_failed", after: { email: u?.email } }); throw new HttpError(401, "That code is not right.", "SEC-009"); }
    Sec.clearThrottle(`mfa:${p.sub}`); await audit(db, { id: u.id, email: u.email }, { objectType: "auth", objectId: u.id, action: "auth.login", after: { method: "password+mfa" } });
    return issue(u, { sso: false });
  }));
}

export function registerBatch5(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser) {
  const u = user; const tx = <T>(fn: (q: any) => Promise<T>) => db.tx(fn);
  const isGlobal = (req: Request) => u(req).assignments.some((a) => a.role === "global_admin");
  const global = (req: Request) => { if (!isGlobal(req)) throw forbidden("Only a Global Admin can do this."); };
  const canManageUsers = (req: Request) => { if (!u(req).assignments.some((a) => ["global_admin", "country_admin", "dept_admin"].includes(a.role))) throw forbidden(); };

  /** Compact list of every asset the person may see, for the offline lookup on their device. */
  api.get("/assets-index", wrap(async (req) => {
    const scope = [...(await scopeFor(db, u(req), "asset.view"))];
    const rows = (await db.query<any>(`SELECT a.id, a.asset_no AS "assetNo", a.name, a.category, ou.name AS unit, a.lifecycle, a.risk, a.compliance, to_char(a.expiry_date,'YYYY-MM-DD') AS "expiryDate", a.version FROM assets a JOIN org_units ou ON ou.id=a.org_unit_id WHERE a.org_unit_id = ANY($1::uuid[]) AND a.lifecycle <> 'archived' ORDER BY a.asset_no LIMIT 20000`, [scope])).rows;
    return { generatedAt: new Date().toISOString(), rows };
  }));
  api.get("/auth/mfa/status", wrap(async (req) => Sec.mfaStatus(db, u(req))));
  api.post("/auth/mfa/begin", wrap(async (req) => tx((q) => Sec.mfaBegin(q, u(req)))));
  api.post("/auth/mfa/enable", wrap(async (req) => tx((q) => Sec.mfaEnable(q, u(req), z.object({ code: z.string().min(6).max(8) }).parse(req.body).code))));
  api.post("/auth/mfa/disable", wrap(async (req) => { const i = z.object({ password: z.string(), code: z.string().min(6).max(20) }).parse(req.body); return tx((q) => Sec.mfaDisable(q, u(req), i.password, i.code)); }));
  api.post("/auth/wipe-ack", wrap(async (req) => tx((q) => Sec.ackWipe(q, u(req)))));

  api.post("/admin/users/:id/send-link", wrap(async (req) => { canManageUsers(req); const kind = z.object({ kind: z.enum(["invite", "reset"]) }).parse(req.body).kind; return tx(async (q) => { await (await import("./admin.js")).assertCanManage(q, u(req), req.params.id); return Sec.issueLink(q, u(req), req.params.id, kind); }); }));
  api.post("/admin/users/:id/mfa-reset", wrap(async (req) => { canManageUsers(req); return tx((q) => Sec.adminResetMfa(q, u(req), req.params.id)); }));
  api.post("/admin/users/:id/wipe", wrap(async (req) => { canManageUsers(req); return tx((q) => Sec.requestWipe(q, u(req), req.params.id)); }));
  api.get("/admin/recovery", wrap(async (req) => { global(req); return recoveryStatus(db); }));
  api.get("/admin/security", wrap(async (req) => { global(req); return { policy: await Sec.getPolicy(db, u(req).clientId), scanner: scannerStatus(), saml: samlEnabled(), sso: !!(process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET), smtp: !!process.env.SMTP_URL, fusion: !!Fu.fusionConfig(), folderImport: (() => { const c = folderImportConfig(); return c ? { dir: c.dir, as: c.as, policy: c.policy } : null; })(), publicUrl: process.env.PUBLIC_URL ?? null }; }));
  api.put("/admin/security", wrap(async (req) => { global(req); return tx((q) => Sec.savePolicy(q, u(req), req.body)); }));

  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  api.get("/assets/:id/exemptions", wrap(async (req) => C2.listExemptions(db, u(req), req.params.id)));
  api.post("/assets/:id/exemptions", wrap(async (req, res) => { const r = await tx((q) => C2.requestExemption(q, u(req), req.params.id, req.body)); res.status(201); return r; }));
  api.post("/exemptions/:id/decision", wrap(async (req) => { const b = z.object({ decision: z.enum(["approve", "reject"]), comment: z.string().max(500).optional() }).parse(req.body); return tx((q) => C2.decideExemption(q, u(req), req.params.id, b.decision, b.comment)); }));
  api.post("/exceptions/:id/submit", wrap(async (req) => tx((q) => C2.submitCorrective(q, u(req), req.params.id, String(req.body?.note ?? "")))));
  api.post("/exceptions/:id/review", wrap(async (req) => { const b = z.object({ decision: z.enum(["close", "reopen"]), note: z.string().max(500).optional() }).parse(req.body); return tx((q) => C2.reviewCorrective(q, u(req), req.params.id, b.decision, b.note)); }));
  api.get("/assets/:id/renewals", wrap(async (req) => C2.listRenewals(db, u(req), req.params.id)));
  api.post("/assets/:id/renew", wrap(async (req) => tx((q) => C2.renewAsset(q, u(req), req.params.id, req.body))));
  api.post("/assets/:id/flag-movement", wrap(async (req, res) => { const r = await tx((q) => C2.flagMovement(q, u(req), req.params.id, req.body)); res.status(201); return r; }));
  api.post("/assets/:id/legal-hold", wrap(async (req) => tx((q) => C2.setLegalHold(q, u(req), req.params.id, req.body))));
  // ---- countries, regional settings, overlays, saved views (batch 9) ----
  api.get("/admin/countries", wrap(async (req) => OP.listCountries(db, u(req))));
  api.post("/admin/countries", wrap(async (req, res) => { const r = await tx((q) => OP.createCountry(q, u(req), req.body)); res.status(201); return r; }));
  api.put("/admin/countries/:id/settings", wrap(async (req) => tx((q) => OP.saveCountrySettings(q, u(req), req.params.id, req.body))));
  api.get("/admin/countries/:id/overlays", wrap(async (req) => OP.listOverlays(db, u(req), req.params.id)));
  api.put("/admin/countries/:id/overlays/:cat", wrap(async (req) => tx((q) => OP.saveOverlay(q, u(req), req.params.id, req.params.cat, req.body))));
  api.delete("/admin/countries/:id/overlays/:cat", wrap(async (req) => tx((q) => OP.deleteOverlay(q, u(req), req.params.id, req.params.cat))));
  api.get("/category-overlays", wrap(async (req) => OP.overlaysForUser(db, u(req))));
  api.get("/views", wrap(async (req) => OP.listViews(db, u(req), String(req.query.screen ?? "assets"))));
  api.post("/views", wrap(async (req, res) => { const r = await tx((q) => OP.saveView(q, u(req), req.body)); res.status(201); return r; }));
  api.delete("/views/:id", wrap(async (req) => tx((q) => OP.deleteView(q, u(req), req.params.id))));
  api.post("/alerts/:id/snooze", wrap(async (req) => tx((q) => A2.snoozeAlert(q, u(req), req.params.id, req.body))));
  api.post("/alerts/:id/unsnooze", wrap(async (req) => tx((q) => A2.unsnoozeAlert(q, u(req), req.params.id))));
  api.post("/alerts/:id/assign", wrap(async (req) => tx((q) => A2.assignAlert(q, u(req), req.params.id, req.body))));
  api.post("/alerts/digest-now", wrap(async (req) => { if (!u(req).assignments.some((a) => a.role === "global_admin")) throw forbidden(); return tx((q) => A2.runDigests(q, new Date().toISOString().slice(0, 10), true)); }));
  api.get("/spares", wrap(async (req) => SP.listParts(db, u(req), req.query)));
  api.post("/spares", wrap(async (req, res) => { const r = await tx((q) => SP.createPart(q, u(req), req.body)); res.status(201); return r; }));
  api.patch("/spares/:id", wrap(async (req) => tx((q) => SP.updatePart(q, u(req), req.params.id, req.body))));
  api.post("/spares/:id/move", wrap(async (req) => tx((q) => SP.moveStock(q, u(req), req.params.id, req.body))));
  api.get("/spares/:id/movements", wrap(async (req) => SP.movements(db, u(req), req.params.id)));
  api.get("/assets/:id/spares", wrap(async (req) => SP.assetSpares(db, u(req), req.params.id)));
  api.post("/assets/:id/spares", wrap(async (req) => tx((q) => SP.linkSpare(q, u(req), req.params.id, req.body))));
  api.put("/assets/:id/warranty", wrap(async (req) => tx((q) => SP.setWarranty(q, u(req), req.params.id, req.body))));
  api.get("/units", wrap(async () => listUnits()));
  api.get("/chemicals/storage-limits", wrap(async (req) => SL.listLimits(db, u(req))));
  api.put("/admin/storage-limits", wrap(async (req) => tx((q) => SL.saveLimit(q, u(req), req.body))));
  api.delete("/admin/storage-limits/:id", wrap(async (req) => tx((q) => SL.deleteLimit(q, u(req), req.params.id))));
  api.get("/admin/oauth-clients", wrap(async (req) => OA.listClients(db, u(req))));
  api.post("/admin/oauth-clients", wrap(async (req, res) => { const r = await tx((q) => OA.createClient(q, u(req), req.body)); res.status(201); return r; }));
  api.delete("/admin/oauth-clients/:id", wrap(async (req) => tx((q) => OA.revokeClient(q, u(req), req.params.id))));
  api.get("/calendar", wrap(async (req) => { const from = day.parse(req.query.from ?? new Date().toISOString().slice(0, 10)); const to = day.parse(req.query.to ?? new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10)); return C2.calendar(db, u(req), from, to); }));
  const fusionState = async (cid?: string | null) => ({ connected: !!Fu.fusionConfig(), baseUrl: process.env.FUSION_BASE_URL ?? null, scheduleHours: Fu.fusionConfig()?.syncHours ?? 0, mapping: await Fu.getMapping(db, cid), last: await Fu.lastSync(db, cid) });
  api.get("/admin/fusion", wrap(async (req) => { global(req); return fusionState(u(req).clientId); }));
  api.put("/admin/fusion/mapping", wrap(async (req) => { global(req); return Fu.saveMapping(db, u(req), req.body); }));
  api.post("/admin/fusion/preview", wrap(async (req) => { global(req); const k = z.object({ kind: z.enum(["assets", "users"]) }).parse(req.body).kind; return Fu.preview(db, k, u(req).clientId); }));
  api.post("/admin/fusion/sync", wrap(async (req) => { global(req); const k = z.object({ kind: z.enum(["assets", "users"]) }).parse(req.body).kind; return Fu.sync(db, u(req), k, { onNewUsers: (emails) => Fu.inviteUsers(db, u(req), emails) }); }));
  api.get("/admin/storage", wrap(async (req) => { global(req); const c = (await db.query<any>(`SELECT count(*) FILTER (WHERE storage='db')::int AS db, count(*) FILTER (WHERE storage='s3')::int AS s3 FROM files`)).rows[0]; return { ...(await checkStorage()), files: c }; }));
  api.post("/admin/storage/migrate", wrap(async (req) => { global(req); if (storageMode() !== "s3") throw new HttpError(400, "Object storage is not configured.", "VAL-001"); const r = await migrateFilesToObjectStorage(db, 100); await audit(db, u(req), { objectType: "platform", action: "storage.migrated", after: r }); return r; }));
  api.get("/admin/api-keys", wrap(async (req) => I.listApiKeys(db, u(req))));
  api.post("/admin/api-keys", wrap(async (req, res) => { const r = await tx((q) => I.createApiKey(q, u(req), req.body)); res.status(201); return r; }));
  api.delete("/admin/api-keys/:id", wrap(async (req) => tx((q) => I.revokeApiKey(q, u(req), req.params.id))));
  api.get("/admin/webhooks", wrap(async (req) => I.listWebhooks(db, u(req))));
  api.post("/admin/webhooks", wrap(async (req, res) => { const r = await tx((q) => I.createWebhook(q, u(req), req.body)); res.status(201); return r; }));
  api.get("/admin/webhooks/deliveries", wrap(async (req) => I.listDeliveries(db, u(req))));
  api.post("/admin/webhooks/deliveries/:id/retry", wrap(async (req) => I.retryDelivery(db, u(req), req.params.id)));
  api.patch("/admin/webhooks/:id", wrap(async (req) => tx((q) => I.setWebhookActive(q, u(req), req.params.id, z.object({ active: z.boolean() }).parse(req.body).active))));
  api.post("/admin/webhooks/:id/test", wrap(async (req) => I.testWebhook(db, u(req), req.params.id)));
  api.delete("/admin/webhooks/:id", wrap(async (req) => tx((q) => I.deleteWebhook(q, u(req), req.params.id))));
}
