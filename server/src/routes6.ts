import express, { type Express, type Request, type Response, type Router } from "express";
import { z } from "zod";
import type { Db } from "./db.js";
import type { AuthUser } from "./access.js";
import * as B from "./batch12.js";
import { loadUser } from "./scan.js";
import * as D from "./delegations.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => any;
const chunkBody = express.raw({ type: () => true, limit: "400kb" });
let kicking = false;
/** Runs queued exports soon after they are requested (the hourly scan also picks up anything left). */
export function kickExports(db: Db) {
  if (kicking || process.env.NODE_ENV === "test") return; kicking = true;
  setTimeout(() => { db.tx((q) => B.runExportJobs(q, loadUser)).catch((e) => console.error("export worker", e)).finally(() => { kicking = false; }); }, 200);
}

export function registerPublicBatch6(app: Express, db: Db, wrap: W) {
  app.get("/api/exports/download/:token", wrap(async (req, res) => {
    const f = await db.tx((q) => B.downloadByToken(q, req.params.token));
    res.setHeader("Content-Type", f.mime); res.setHeader("Content-Disposition", `attachment; filename="${String(f.name).replace(/[^\w.\- ]/g, "_")}"`); res.setHeader("Cache-Control", "no-store"); res.send(f.data); return undefined;
  }));
}

export function registerBatch6(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser) {
  const u = user; const tx = <T>(fn: (q: any) => Promise<T>) => db.tx(fn);
  // resumable uploads
  api.post("/uploads", wrap(async (req, res) => { const i = z.object({ assetId: z.string().uuid(), purpose: z.enum(["asset", "evidence"]).optional(), name: z.string().min(1).max(200), size: z.number().int().positive(), sha256: z.string().optional() }).parse(req.body); const r = await tx((q) => B.createUpload(q, u(req), i)); res.status(201); return r; }));
  api.get("/uploads/:id", wrap(async (req) => B.uploadStatus(db, u(req), req.params.id)));
  api.put("/uploads/:id/chunks/:idx", chunkBody, wrap(async (req) => tx((q) => B.putChunk(q, u(req), req.params.id, Number(req.params.idx), Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)))));
  api.post("/uploads/:id/complete", wrap(async (req, res) => { const r = await tx((q) => B.completeUpload(q, u(req), req.params.id)); res.status(r.alreadyDone ? 200 : 201); return r; }));
  api.delete("/uploads/:id", wrap(async (req) => tx((q) => B.abortUpload(q, u(req), req.params.id))));
  // async exports
  api.post("/exports", wrap(async (req, res) => { const i = z.object({ reportId: z.string().min(1).max(60), params: z.record(z.string(), z.any()).optional(), format: z.string().optional() }).parse(req.body); const r = await tx((q) => B.requestExport(q, u(req), i)); kickExports(db); res.status(202); return r; }));
  api.get("/exports", wrap(async (req) => B.listExports(db, u(req))));
  api.post("/exports/:id/link", wrap(async (req) => tx((q) => B.newExportLink(q, u(req), req.params.id))));
  // feature flags + sync health
  api.get("/admin/flags", wrap(async (req) => B.listFlags(db, u(req))));
  api.put("/admin/flags/:key", wrap(async (req) => { const i = z.object({ enabled: z.boolean(), countryIds: z.array(z.string().uuid()).max(50).optional(), roles: z.array(z.string()).max(10).optional() }).parse(req.body); return tx((q) => B.setFlag(q, u(req), req.params.key, i)); }));
  api.get("/admin/sync-health", wrap(async (req) => B.syncHealth(db, u(req), Number(req.query.days ?? 7))));
  // delegated cover (IAM-009)
  api.get("/delegations", wrap(async (req) => D.listDelegations(db, u(req))));
  api.get("/delegations/candidates", wrap(async (req) => D.coverCandidates(db, u(req))));
  api.post("/delegations", wrap(async (req, res) => { const r = await tx((q) => D.createDelegation(q, u(req), req.body)); res.status(201); return r; }));
  api.delete("/delegations/:id", wrap(async (req) => tx((q) => D.revokeDelegation(q, u(req), req.params.id))));
}
