import { z } from "zod";
import type { Request, Response, Router } from "express";
import type { Db } from "./db.js";
import { ROLE_ACTIONS, ROLE_LABELS, type AuthUser } from "./access.js";
import { forbidden } from "./errors.js";
import * as C from "./clients.js";
import { assistantChat, assistantLibrary, assistantStatus } from "./assistant.js";
import { audit } from "./audit.js";
import * as L from "./licences.js";
import * as N from "./ingest.js";
import { getAsset } from "./assets.js";
import * as F from "./finance.js";
import * as P from "./platform25.js";
import * as LLM from "./llm.js";
import { optionalTypes, setOptionalTypes, OPTIONAL_TYPES, ensureLicenceCategories } from "./licstatus.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => any;

const PERM_TEXT: Record<string, string> = {
  "asset.view": "See assets in their scope", "asset.create": "Register new assets", "asset.edit": "Edit asset details", "asset.submit": "Submit assets for review", "asset.approve": "Approve or reject submitted assets and retirements", "asset.transition": "Suspend, retire, archive or reactivate assets",
  "transfer.initiate": "Request a transfer to another unit", "transfer.approve": "Approve or reject transfers", "transfer.receive": "Confirm receipt of a transferred asset", "evidence.upload": "Upload evidence and documents", "evidence.verify": "Verify evidence", "exception.manage": "Record compliance exceptions",
  "alert.ack": "Acknowledge alerts", "audit.view": "Read the audit log", "export": "Export data and reports", "user.manage": "Add and manage users and their roles", "sync.resolve": "Resolve sync conflicts", "config.manage": "Change settings, categories and alert rules", "work.record": "Record inspections and work", "chem.record": "Record chemical movements", "alert.scan": "Run the alert scan", "maintenance.manage": "Plan and complete maintenance", "licence.manage": "Ask for a licence to be reviewed or uploaded again",
};
const ROLE_TEXT: Record<string, { summary: string; typical: string }> = {
  global_admin: { summary: "Runs the whole company in CATS: every country, unit and asset.", typical: "Head of asset integrity, company IT or compliance lead" },
  country_admin: { summary: "Runs one country: its units, people and assets.", typical: "Country operations or compliance manager" },
  dept_admin: { summary: "Runs a department or site: day-to-day assets, people and approvals in that unit.", typical: "Department head, site manager" },
  custodian: { summary: "Looks after assets day to day: registers them, records inspections and maintenance, receives transfers.", typical: "Technician, store keeper, shift supervisor" },
  compliance: { summary: "Checks that licences, certificates and inspections are valid, and verifies evidence.", typical: "HSE or quality officer" },
  approver: { summary: "Decides on assets and transfers that others submit. Cannot approve their own work.", typical: "Manager or engineer with sign-off authority" },
  auditor: { summary: "Reads everything in scope and the audit log. Cannot change anything.", typical: "Internal or external auditor" },
};
const PRESENCE = z.enum(["online", "away", "busy", "offline"]);

export function registerBatch9(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser) {
  const u = user; const tx = <T>(fn: (q: any) => Promise<T>) => db.tx(fn);
  // Money: summaries, value report, fines, depreciation defaults. All optional for the people entering data.
  api.get("/assets/summary", wrap(async (req) => F.assetsSummary(db, u(req), req.query)));
  api.get("/chemicals/summary", wrap(async (req) => F.chemicalsSummary(db, u(req), req.query)));
  api.get("/analytics/value", wrap(async (req) => F.valueReport(db, u(req), req.query)));
  api.get("/assets/:id/finance", wrap(async (req) => F.assetFinance(db, u(req), req.params.id)));
  api.get("/assets/:id/fines", wrap(async (req) => F.listFines(db, u(req), req.params.id)));
  api.post("/assets/:id/fines", wrap(async (req, res) => { const r = await tx((q) => F.addFine(q, u(req), req.params.id, req.body)); res.status(201); return r; }));
  api.patch("/assets/:id/fines/:fid", wrap(async (req) => tx((q) => F.updateFine(q, u(req), req.params.id, req.params.fid, req.body))));
  api.delete("/assets/:id/fines/:fid", wrap(async (req) => tx((q) => F.deleteFine(q, u(req), req.params.id, req.params.fid))));
  api.get("/admin/depreciation", wrap(async (req) => F.depreciationDefaults(db, u(req).clientId)));
  api.put("/admin/depreciation", wrap(async (req) => tx((q) => F.saveDepreciationDefaults(q, u(req), req.body))));
  // Licence workflow
  api.get("/licences", wrap(async (req) => L.listRequests(db, u(req), req.query)));
  api.get("/licences/summary", wrap(async (req) => L.summary(db, u(req))));
  api.post("/licences", wrap(async (req, res) => { const r = await tx((q) => L.createRequest(q, u(req), req.body)); res.status(201); return r; }));
  api.get("/licences/:id", wrap(async (req) => L.getRequest(db, u(req), req.params.id)));
  api.post("/licences/:id/decision", wrap(async (req) => tx((q) => L.decide(q, u(req), req.params.id, req.body))));
  api.put("/licences/:id/evaluation", wrap(async (req) => tx((q) => L.setEvaluation(q, u(req), req.params.id, req.body))));
  api.post("/licences/:id/upload", wrap(async (req) => tx((q) => L.recordUpload(q, u(req), req.params.id, req.body))));
  api.post("/licences/:id/review", wrap(async (req) => tx((q) => L.review(q, u(req), req.params.id, req.body))));
  api.post("/licences/:id/reopen", wrap(async (req) => tx((q) => L.requestAgain(q, u(req), req.params.id, req.body))));
  api.post("/licences/:id/cancel", wrap(async (req) => tx((q) => L.cancel(q, u(req), req.params.id))));
  api.post("/licences/run-daily", wrap(async (req) => { if (!u(req).assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can run this."); return tx((q) => L.runLicenceJobs(q, new Date().toISOString().slice(0, 10))); }));
  // Other systems push data in (IoT, ERP, CMMS). Keys of kind "ingest" may call only these.
  const ctxOf = (req: any) => ({ key: req.apiKey ? { id: req.apiKey.id, scopeUnitId: req.apiKey.scopeUnitId, defaultRole: req.apiKey.defaultRole } : null });
  api.post("/ingest/assets", wrap(async (req) => N.ingestAssets(db, u(req), ctxOf(req), req.body)));
  api.post("/ingest/chemicals", wrap(async (req) => N.ingestChemicals(db, u(req), ctxOf(req), req.body)));
  api.post("/ingest/users", wrap(async (req) => N.ingestUsers(db, u(req), ctxOf(req), req.body)));
  api.post("/ingest/readings", wrap(async (req) => N.ingestReadings(db, u(req), ctxOf(req), req.body)));
  api.get("/assets/:id/readings", wrap(async (req) => { await getAsset(db, u(req), req.params.id); return N.listReadings(db, req.params.id); }));
  api.get("/admin/ingest-runs", wrap(async (req) => N.ingestHistory(db, u(req))));
  // Optional asset types the Global Admin can switch on
  api.get("/admin/optional-types", wrap(async (req) => { await ensureLicenceCategories(db); const o = await optionalTypes(db, u(req).clientId); return Object.entries(OPTIONAL_TYPES).map(([id, name]) => ({ id, name, enabled: (o as any)[id] })); }));
  api.put("/admin/optional-types", wrap(async (req) => { const x = u(req); if (!x.clientId || !x.assignments.some((a) => a.role === "global_admin")) throw forbidden("Only a Global Admin can switch asset types on or off.");
    const v = z.object({ rent: z.boolean(), drivers_licence: z.boolean() }).parse(req.body); await tx(async (q) => { await setOptionalTypes(q, x.clientId!, v); await audit(q, x, { objectType: "setting", objectId: x.clientId!, action: "optional_types.changed", after: v }); }); return v; }));
  // System Admin: switch the assistant on or off for a client
  api.put("/system/clients/:id/assistant", wrap(async (req) => tx((q) => C.setClientAssistant(q, u(req), req.params.id, z.object({ enabled: z.boolean() }).parse(req.body).enabled))));
  // Assistant
  api.get("/fx", wrap(async (req) => P.getRates(db, u(req))));
  api.put("/admin/fx", wrap(async (req) => tx((q) => P.saveRates(q, u(req), req.body))));
  api.post("/admin/assistant/refresh", wrap(async (req) => tx((q) => P.manualRefresh(q, u(req)))));
  api.get("/admin/assistant/llm", wrap(async (req) => LLM.getLlm(db, u(req))));
  api.put("/admin/assistant/llm", wrap(async (req) => tx((q) => LLM.saveLlm(q, u(req), req.body))));
  api.delete("/admin/assistant/llm", wrap(async (req) => tx((q) => LLM.removeLlm(q, u(req)))));
  api.post("/admin/assistant/llm/test", wrap(async (req) => LLM.testLlm(db, u(req))));
  api.get("/assistant/status", wrap(async (req) => assistantStatus(db, u(req))));
  api.get("/assistant/library", wrap(async (req) => assistantLibrary(db, u(req))));
  api.post("/assistant/chat", wrap(async (req) => { const m = z.object({ message: z.string().trim().min(1).max(500) }).parse(req.body); const r = await assistantChat(db, u(req), m.message); return r; }));
  // Role library: what each role means, who holds it here, and what it allows
  api.get("/admin/role-library", wrap(async (req) => {
    const me = u(req); if (!me.assignments.some((a) => ROLE_ACTIONS[a.role]?.includes("user.manage"))) throw forbidden("Only people who manage users can open the role library.");
    const counts = (await db.query<any>(`SELECT ra.role, count(DISTINCT ra.user_id)::int AS n FROM role_assignments ra JOIN org_units o ON o.id=ra.scope_unit_id JOIN users us ON us.id=ra.user_id WHERE o.client_id IS NOT DISTINCT FROM $1 AND us.status='active' GROUP BY 1`, [me.clientId ?? null])).rows;
    const roles = Object.keys(ROLE_ACTIONS).filter((r) => r !== "system_admin").map((r) => ({ id: r, label: ROLE_LABELS[r], ...ROLE_TEXT[r], people: counts.find((c) => c.role === r)?.n ?? 0, permissions: ROLE_ACTIONS[r].map((p) => ({ id: p, label: PERM_TEXT[p] ?? p })) }));
    return { roles, permissions: Object.entries(PERM_TEXT).map(([id, label]) => ({ id, label })) };
  }));
  // Presence: online by default at sign-in; people may switch to away, busy or appear offline
  api.get("/alerts/count", wrap(async (req) => { const u = user(req); const r = (await db.query<any>(`SELECT count(*)::int AS n FROM alerts WHERE state='new' AND (recipient_id=$1 OR assignee_id=$1) AND (snoozed_until IS NULL OR snoozed_until < now())`, [u.id])).rows[0]; return { new: r.n as number }; }));
  api.put("/me/presence", wrap(async (req) => { const me = u(req); const s = PRESENCE.parse(req.body?.status); await db.query(`INSERT INTO app_settings (key,value,updated_by) VALUES ($1,$2::jsonb,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [`presence:${me.id}`, JSON.stringify({ status: s }), me.id]); return { status: s }; }));
  api.get("/presence", wrap(async (req) => {
    const me = u(req);
    const rows = (await db.query<any>(`SELECT substr(s.key,10) AS id, s.value->>'status' AS status FROM app_settings s WHERE s.key LIKE 'presence:%' AND s.updated_at > now() - interval '12 hours'
      AND EXISTS (SELECT 1 FROM role_assignments ra JOIN org_units o ON o.id=ra.scope_unit_id WHERE ra.user_id::text = substr(s.key,10) AND o.client_id IS NOT DISTINCT FROM $1)`, [me.clientId ?? null])).rows;
    return Object.fromEntries(rows.map((r) => [r.id, r.status]));
  }));
  void audit;
}
