import type { Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "./db.js";
import { type AuthUser, scopeFor } from "./access.js";
import * as N from "./notify.js";
import * as M from "./maintenance.js";
import * as C from "./chemicals.js";
import * as K from "./categories.js";
import { runFullScan } from "./scan.js";
import { enqueueEmail } from "./notify.js";
import { forbidden } from "./errors.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => import("express").RequestHandler;
export function registerBatch3(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser) {
  const u = user, tx = <T>(fn: (q: any) => Promise<T>) => db.tx(fn);
  const globalOnly = (req: Request) => { if (!u(req).assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can do this."); };

  // notifications & alert rules
  api.get("/me/notifications", wrap(async (req) => ({ ...(await N.getPrefs(db, u(req).id)), providers: N.providers() })));
  api.put("/me/notifications", wrap(async (req) => tx((q) => N.savePrefs(q, u(req), req.body))));
  api.get("/admin/alert-settings", wrap(async (req) => { globalOnly(req); return { settings: await N.getAlertSettings(db, u(req).clientId), providers: N.providers() }; }));
  api.put("/admin/alert-settings", wrap(async (req) => tx((q) => N.saveAlertSettings(q, u(req), req.body))));
  api.get("/admin/outbox", wrap(async (req) => { globalOnly(req); return N.listOutbox(db, req.query); }));
  api.post("/admin/outbox/dispatch", wrap(async (req) => { globalOnly(req); return N.dispatchPending(db, 500); }));
  api.post("/admin/outbox/:id/retry", wrap(async (req) => { globalOnly(req); return tx((q) => N.retryNotification(q, u(req), req.params.id)); }));
  api.post("/admin/outbox/test", wrap(async (req) => { globalOnly(req); await enqueueEmail(db, u(req).email, "CATS test message", "If you can read this, email delivery is working.", u(req).id); return N.dispatchPending(db); }));

  // maintenance
  api.get("/maintenance/plans", wrap(async (req) => M.listPlans(db, u(req), req.query.assetId as string | undefined)));
  api.post("/assets/:id/plans", wrap(async (req, res) => { const r = await tx((q) => M.createPlan(q, u(req), req.params.id, req.body)); res.status(201); return r; }));
  api.patch("/maintenance/plans/:id", wrap(async (req) => tx((q) => M.updatePlan(q, u(req), req.params.id, req.body))));
  api.get("/work-orders", wrap(async (req) => M.listWorkOrders(db, u(req), req.query)));
  api.post("/assets/:id/work-orders", wrap(async (req, res) => { const r = await tx((q) => M.createWorkOrder(q, u(req), req.params.id, req.body)); res.status(201); return r; }));
  api.post("/work-orders/:id/start", wrap(async (req) => tx((q) => M.startWo(q, u(req), req.params.id))));
  api.post("/work-orders/:id/complete", wrap(async (req) => tx((q) => M.completeWo(q, u(req), req.params.id, req.body))));
  api.post("/work-orders/:id/cancel", wrap(async (req) => tx((q) => M.cancelWo(q, u(req), req.params.id, req.body?.reason))));

  // chemicals
  api.get("/chemicals/stock", wrap(async (req) => C.stockOverview(db, u(req))));
  api.get("/chemicals/conflicts", wrap(async (req) => C.storageConflicts(db, u(req))));
  api.get("/chemicals/disposals", wrap(async (req) => C.listDisposals(db, u(req), req.query.assetId as string | undefined)));
  api.post("/assets/:id/disposals", wrap(async (req, res) => { const r = await tx((q) => C.requestDisposal(q, u(req), req.params.id, req.body)); res.status(201); return r; }));
  api.post("/assets/:id/chem-retire", wrap(async (req, res) => { const r = await tx((q) => C.chemRetire(q, u(req), req.params.id, String(req.body?.reason ?? ""))); res.status(201); return r; }));
  api.post("/disposals/:id/decision", wrap(async (req) => { const b = z.object({ decision: z.enum(["approve", "reject"]), comment: z.string().optional() }).parse(req.body); return tx((q) => C.decideDisposal(q, u(req), req.params.id, b.decision, b.comment)); }));
  api.post("/disposals/:id/complete", wrap(async (req) => tx((q) => C.completeDisposal(q, u(req), req.params.id, req.body?.manifestRef))));

  // categories
  api.get("/admin/categories", wrap(async (req) => { globalOnly(req); return K.listCategories(db, u(req)); }));
  api.post("/admin/categories", wrap(async (req, res) => { const r = await tx((q) => K.createCategory(q, u(req), req.body)); res.status(201); return r; }));
  api.put("/admin/categories/:id", wrap(async (req) => tx((q) => K.updateCategory(q, u(req), req.params.id, req.body))));

  api.post("/alerts/scan-all", wrap(async (req) => { globalOnly(req); const today = typeof req.body?.today === "string" ? req.body.today : new Date().toISOString().slice(0, 10); return tx((q) => runFullScan(q, today)); }));
  void scopeFor;
}
