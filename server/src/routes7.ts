import { z } from "zod";
import type { Request, Response, Router } from "express";
import type { Db } from "./db.js";
import type { AuthUser } from "./access.js";
import * as R from "./accessreview.js";
import * as I from "./industry.js";
import * as S from "./auditseal.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => any;
export function registerBatch7(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser) {
  const u = user; const tx = <T>(fn: (q: any) => Promise<T>) => db.tx(fn);
  api.get("/admin/access-reviews", wrap(async (req) => R.listReviews(db, u(req))));
  api.post("/admin/access-reviews", wrap(async (req, res) => { const r = await tx((q) => R.startReview(q, u(req), req.body)); res.status(201); return r; }));
  api.get("/admin/access-reviews/:id", wrap(async (req) => R.getReview(db, u(req), req.params.id)));
  api.put("/admin/access-reviews/:id/items/:itemId", wrap(async (req) => tx((q) => R.decide(q, u(req), req.params.id, req.params.itemId, req.body))));
  api.post("/admin/access-reviews/:id/close", wrap(async (req) => tx((q) => R.closeReview(q, u(req), req.params.id))));
  api.get("/admin/industry-packs", wrap(async (req) => I.listPacks(db, u(req))));
  api.post("/admin/industry-packs/:id/install", wrap(async (req) => tx((q) => I.installPack(q, u(req), req.params.id))));
  api.get("/admin/audit/integrity", wrap(async (req) => S.integrityReport(db, u(req))));
  api.post("/admin/audit/seal", wrap(async (req) => S.sealNow(db, u(req))));
}
