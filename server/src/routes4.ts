import type { Request, Response, Router } from "express";
import { z } from "zod";
import type { Db } from "./db.js";
import { scopeFor, type AuthUser } from "./access.js";
import * as R from "./reports.js";
import * as B from "./bulk.js";
import * as P from "./platform.js";
import { asFormat, render } from "./tabular.js";
import { audit } from "./audit.js";
import { forbidden } from "./errors.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => import("express").RequestHandler;
export function registerBatch4(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser) {
  const u = user, tx = <T>(fn: (q: any) => Promise<T>) => db.tx(fn);
  const globalOnly = (req: Request) => { if (!u(req).assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can do this."); };
  const today = () => new Date().toISOString().slice(0, 10);

  // report library (static paths first)
  api.get("/reports", wrap(async (req) => ({ reports: R.libraryList(), saved: await R.listSaved(db, u(req)), canDownload: (await scopeFor(db, u(req), "export")).size > 0 })));
  api.get("/reports/saved", wrap(async (req) => R.listSaved(db, u(req))));
  api.post("/reports/saved", wrap(async (req, res) => { const r = await R.saveFilter(db, u(req), req.body); res.status(201); return r; }));
  api.delete("/reports/saved/:id", wrap(async (req) => R.deleteSaved(db, u(req), req.params.id)));
  api.get("/reports/schedules", wrap(async (req) => R.listSchedules(db, u(req))));
  api.post("/reports/schedules", wrap(async (req, res) => { const r = await tx((q) => R.createSchedule(q, u(req), req.body, today())); res.status(201); return r; }));
  api.patch("/reports/schedules/:id", wrap(async (req) => R.toggleSchedule(db, u(req), req.params.id, z.object({ active: z.boolean() }).parse(req.body).active)));
  api.delete("/reports/schedules/:id", wrap(async (req) => R.deleteSchedule(db, u(req), req.params.id)));
  api.get("/reports/runs", wrap(async (req) => R.listRuns(db, u(req))));
  api.get("/reports/:id/download", wrap(async (req, res) => {
    const out = await tx((q) => R.renderReport(q, u(req), req.params.id, req.query, asFormat(req.query.format)));
    res.setHeader("Content-Type", out.mime); res.setHeader("Content-Disposition", `attachment; filename="cats-${req.params.id}.${out.ext}"`); res.send(out.body); return undefined;
  }));
  api.get("/reports/:id", wrap(async (req) => R.runReport(db, u(req), req.params.id, req.query)));

  // audit-log export (same filters as the audit screen)
  api.get("/audit/export", wrap(async (req, res) => {
    const me = u(req); const scope = [...(await scopeFor(db, me, "audit.view"))];
    if (!scope.length || !(await scopeFor(db, me, "export")).size) throw forbidden("Audit export needs audit and download permissions.");
    const { action, actor, from, to } = req.query as Record<string, string>; const fmt = asFormat(req.query.format);
    const rows = (await db.query<any>(`SELECT to_char(at,'YYYY-MM-DD HH24:MI:SS') AS at, actor_email AS "actorEmail", source, object_type AS "objectType", object_id AS "objectId", action, reason, before::text AS before, after::text AS after FROM audit_events
       WHERE (unit_id = ANY($1::uuid[]) OR unit_id IS NULL AND $6::boolean AND actor_id IN (SELECT ra.user_id FROM role_assignments ra JOIN org_units ou ON ou.id=ra.scope_unit_id WHERE ou.client_id IS NOT DISTINCT FROM $7::uuid)) AND ($2::text IS NULL OR action ILIKE $2) AND ($3::text IS NULL OR actor_email ILIKE $3)
         AND ($4::date IS NULL OR at >= $4::date) AND ($5::date IS NULL OR at < $5::date + 1) ORDER BY id DESC LIMIT 5000`,
      [scope, action ? `%${action}%` : null, actor ? `%${actor}%` : null, from || null, to || null, me.assignments.some((a) => a.role === "global_admin" || a.role === "auditor"), me.clientId ?? null])).rows;
    await audit(db, me, { objectType: "export", action: `export.audit.${fmt}`, after: { rows: rows.length } });
    const out = await render(fmt, "CATS audit log", [{ key: "at", header: "When", width: 20 }, { key: "actorEmail", header: "Who", width: 26 }, { key: "source", header: "Source" }, { key: "objectType", header: "Object" }, { key: "objectId", header: "Object id", width: 24 }, { key: "action", header: "Action", width: 26 }, { key: "reason", header: "Reason", width: 30 }, { key: "before", header: "Before", width: 36 }, { key: "after", header: "After", width: 36 }], rows);
    res.setHeader("Content-Type", out.mime); res.setHeader("Content-Disposition", `attachment; filename="cats-audit-log.${out.ext}"`); res.send(out.body); return undefined;
  }));

  // bulk actions and decommission
  const atomic = async (fn: (q: any) => Promise<any>) => { try { return await tx(fn); } catch (e) { if (e instanceof B.Stop) return { ...B.summarise(e.results, true), rolledBack: true }; throw e; } }; // a failed all-or-nothing run rolls the whole transaction back
  api.post("/bulk/transfer", wrap(async (req) => atomic((q) => B.bulkTransfer(q, u(req), req.body))));
  api.post("/bulk/edit", wrap(async (req) => atomic((q) => B.bulkEdit(q, u(req), req.body))));
  api.get("/assets/:id/decommission", wrap(async (req) => ({ record: await B.getDecommission(db, u(req), req.params.id), methods: B.DECOMMISSION_METHODS })));
  api.post("/assets/:id/decommission", wrap(async (req, res) => { const r = await tx((q) => B.recordDecommission(q, u(req), req.params.id, req.body)); res.status(201); return r; }));

  // platform administration
  api.get("/admin/health", wrap(async (req) => { globalOnly(req); return P.health(db, u(req).clientId); }));
  api.get("/admin/retention", wrap(async (req) => { globalOnly(req); return P.getRetention(db, u(req).clientId); }));
  api.put("/admin/retention", wrap(async (req) => { globalOnly(req); return tx((q) => P.saveRetention(q, u(req), req.body)); }));
  api.post("/admin/retention/apply", wrap(async (req) => { globalOnly(req); const dry = req.body?.dryRun !== false; return tx((q) => P.applyRetention(q, u(req), dry)); }));
  api.get("/admin/backup", wrap(async (req, res) => { globalOnly(req); const gz = await tx((q) => P.createBackup(q, u(req))); res.setHeader("Content-Type", "application/gzip"); res.setHeader("Content-Disposition", `attachment; filename="cats-backup-${today()}.json.gz"`); res.send(gz); return undefined; }));
}
