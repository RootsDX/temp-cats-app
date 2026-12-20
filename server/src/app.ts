import * as P25 from "./platform25.js";
import { registry, buildSpec, renderDocs, API_KEY_READ } from "./openapi.js";
import { issueToken, clientStillValid, OAuthError } from "./oauth.js";
import { balanceOf } from "./units.js";
import { regionalFor } from "./orgplus.js";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import cors from "cors";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { z } from "zod";
import type { Db } from "./db.js";
import { permissionSnapshot, ROLE_LABELS, scopeFor, descendants, require_, type AuthUser } from "./access.js";
import { HttpError, bad, forbidden, notFound } from "./errors.js";
import * as A from "./assets.js";
import * as T from "./transfers.js";
import * as E from "./evidence.js";
import * as S from "./sync.js";
import { dashboard } from "./dashboard.js";
import { analytics } from "./analytics.js";
import { runAlertScan } from "./alerts.js";
import { audit } from "./audit.js";
import { publicBranding, registerBatch2 } from "./routes2.js";
import { registerBatch3 } from "./routes3.js";
import { registerBatch4 } from "./routes4.js";
import { registerBatch5, registerPublicAuth } from "./routes5.js";
import { registerScim } from "./scim.js";
import { registerBatch6, registerPublicBatch6 } from "./routes6.js";
import { registerBatch7 } from "./routes7.js";
import { registerBatch8 } from "./routes8.js";
import { ensureLicenceCategories, optionalTypes, OPTIONAL_TYPES } from "./licstatus.js";
import { registerBatch9 } from "./routes9.js";
import { resolveIdentity, assistantEnabled } from "./clients.js";
import { VISIBLE as CAT_VISIBLE } from "./categories.js";
import { readSetting } from "./settings.js";
import { flagsFor } from "./batch12.js";
import { registerSso } from "./sso.js";
import { registerSaml, samlEnabled } from "./saml.js";
import * as Sec from "./security.js";
import { resolveApiKey } from "./integrations.js";

export const JWT_SECRET = process.env.JWT_SECRET ?? "dev-only-secret-change-me";
const wrap = (fn: (req: Request, res: Response) => Promise<any>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).then((r) => { if (r !== undefined && !res.headersSent) res.json(r); }).catch(next);

const csvCell = (v: any) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export function createApp(db: Db) {
  const app = express();
  app.disable("x-powered-by");
  // Pictures may come from this site, inline data, and the few brand hosts below (a client's logo and the RootsDX mark). Add more with CSP_IMG_HOSTS.
  const imgHosts = ["https://heirsenergies.com", "https://www.heirsenergies.com", "https://www.rootsdx.africa", ...(process.env.CSP_IMG_HOSTS ?? "").split(/[ ,]+/).filter((h) => /^https:\/\/[a-z0-9.-]+$/i.test(h))];
  app.use(helmet({ contentSecurityPolicy: { useDefaults: true, directives: { "img-src": ["'self'", "data:", ...imgHosts] } } }));
  app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") ?? true }));
  app.use(express.json({ limit: "2mb", type: ["application/json", "application/scim+json"] }));

  if (process.env.TRUST_PROXY) app.set("trust proxy", process.env.TRUST_PROXY === "true" ? 1 : Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
  // Lightweight request metrics for monitoring (Prometheus text format at /api/metrics, protected by METRICS_TOKEN)
  const started = Date.now(); const counts = new Map<string, number>(); const buckets = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]; const hist = new Array(buckets.length + 1).fill(0); let durSum = 0, durN = 0;
  app.use((req, res, next) => { const t = process.hrtime.bigint(); res.on("finish", () => { const sec = Number(process.hrtime.bigint() - t) / 1e9; if (!req.path.startsWith("/api/")) return; const k = `${req.method}|${Math.floor(res.statusCode / 100)}xx`; counts.set(k, (counts.get(k) ?? 0) + 1); durSum += sec; durN++; hist[buckets.findIndex((b) => sec <= b) === -1 ? buckets.length : buckets.findIndex((b) => sec <= b)]++; }); next(); });
  app.use((req, res, next) => { const id = /^[\w.-]{8,64}$/.test(String(req.headers["x-request-id"] ?? "")) ? String(req.headers["x-request-id"]) : crypto.randomUUID(); (req as any).requestId = id; res.setHeader("X-Request-Id", id); next(); });
  app.get("/api/version", (_req, res) => res.json({ name: "CATS", version: process.env.npm_package_version ?? "1.0.0", build: process.env.BUILD_SHA ?? null, node: process.version }));
  app.post("/api/oauth/token", express.urlencoded({ extended: false, limit: "10kb" }), async (req, res) => {
    res.set("Cache-Control", "no-store");
    try { res.json(await issueToken(db, JWT_SECRET, req)); } catch (e: any) { if (e instanceof OAuthError) { if (e.status === 401) res.set("WWW-Authenticate", "Basic"); return void res.status(e.status).json({ error: e.code, error_description: e.description }); } console.error(e); res.status(500).json({ error: "server_error" }); }
  });
  app.get("/api/openapi.json", (_req, res) => res.json(buildSpec(process.env.BUILD_SHA?.slice(0, 7) ?? "1.0")));
  app.get("/api/docs", (_req, res) => res.type("html").send(renderDocs(buildSpec(process.env.BUILD_SHA?.slice(0, 7) ?? "1.0"))));
  app.get("/api/health", (_req, res) => res.json({ ok: true, time: new Date().toISOString() })); // liveness: the process is up
  app.get("/api/ready", async (_req, res) => { try { await db.query("SELECT 1"); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); } }); // readiness: the database answers
  app.get("/api/metrics", async (req, res) => {
    const tok = process.env.METRICS_TOKEN; if (!tok || req.headers.authorization !== `Bearer ${tok}`) return res.status(tok ? 401 : 404).end();
    const L: string[] = ["# TYPE cats_up gauge", "cats_up 1", "# TYPE cats_uptime_seconds gauge", `cats_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`, "# TYPE cats_http_requests_total counter"];
    for (const [k, v] of counts) { const [m, c] = k.split("|"); L.push(`cats_http_requests_total{method="${m}",status="${c}"} ${v}`); }
    L.push("# TYPE cats_http_request_duration_seconds histogram"); let cum = 0; buckets.forEach((b, i) => { cum += hist[i]; L.push(`cats_http_request_duration_seconds_bucket{le="${b}"} ${cum}`); }); cum += hist[buckets.length];
    L.push(`cats_http_request_duration_seconds_bucket{le="+Inf"} ${cum}`, `cats_http_request_duration_seconds_sum ${durSum.toFixed(4)}`, `cats_http_request_duration_seconds_count ${durN}`);
    try {
      const r = (await db.query<any>(`SELECT (SELECT count(*) FROM alerts WHERE state<>'resolved')::int AS open_alerts, (SELECT count(*) FROM notifications WHERE state='failed')::int AS failed_notifications, (SELECT count(*) FROM webhook_deliveries WHERE state IN ('pending','failed'))::int AS pending_webhooks, (SELECT count(*) FROM sync_transactions WHERE state IN ('conflict','failed'))::int AS sync_problems`)).rows[0];
      L.push("# TYPE cats_open_alerts gauge", `cats_open_alerts ${r.open_alerts}`, "# TYPE cats_failed_notifications gauge", `cats_failed_notifications ${r.failed_notifications}`, "# TYPE cats_pending_webhooks gauge", `cats_pending_webhooks ${r.pending_webhooks}`, "# TYPE cats_sync_problems gauge", `cats_sync_problems ${r.sync_problems}`);
    } catch { L.push("cats_db_up 0"); }
    res.type("text/plain; version=0.0.4").send(L.join("\n") + "\n");
  });

  const issue = async (u: any, o: { sso: boolean }) => { const s = await Sec.createSession(db, u.id); return { token: jwt.sign({ sub: u.id, tv: u.token_version, sid: s.id, ...(o.sso ? { sso: true } : {}) }, JWT_SECRET, { expiresIn: `${s.hours}h` }), wipe: !!u.wipe_requested }; };
  app.post("/api/auth/login", wrap(async (req) => {
    const { email, password } = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
    const key = email.toLowerCase();
    const f = (await db.query<any>(`SELECT failures, until > now() AS locked FROM login_throttle WHERE key=$1`, [key])).rows[0]; // shared in the database so every server applies the same lockout
    if (f && f.failures >= 5 && f.locked) throw new HttpError(429, "Too many failed attempts. Try again in a few minutes.", "SEC-002");
    const u = (await db.query<any>(`SELECT * FROM users WHERE lower(email)=$1`, [key])).rows[0];
    const ok = u && u.status === "active" && (await bcrypt.compare(password, u.password_hash));
    if (!ok) {
      await db.query(`INSERT INTO login_throttle (key, failures, until) VALUES ($1,1, now() + interval '15 minutes') ON CONFLICT (key) DO UPDATE SET failures = CASE WHEN login_throttle.until > now() THEN login_throttle.failures + 1 ELSE 1 END, until = now() + interval '15 minutes'`, [key]);
      await audit(db, null, { objectType: "auth", action: "auth.login_failed", after: { email: key } });
      throw new HttpError(401, "Invalid email or password.", "SEC-003"); // identical message: no account enumeration
    }
    if (f) await db.query(`DELETE FROM login_throttle WHERE key=$1`, [key]);
    if (u.mfa_enabled) return { mfaRequired: true, mfaToken: jwt.sign({ sub: u.id, purpose: "mfa" }, JWT_SECRET, { expiresIn: "5m" }) };
    await audit(db, { id: u.id, email: u.email }, { objectType: "auth", objectId: u.id, action: "auth.login" });
    return issue(u, { sso: false });
  }));

  publicBranding(app, db, wrap);
  registerPublicAuth(app, db, wrap, JWT_SECRET, issue);
  registerSso(app, db, wrap, JWT_SECRET, issue);
  registerSaml(app, db, wrap, JWT_SECRET, issue);
  registerPublicBatch6(app, db, wrap);
  registerScim(app, db);
  // ---- authentication ----
  // API clients (keys) are limited per minute so one integration cannot starve the others (FR-INT-010)
  const rate = new Map<string, { n: number; at: number }>(); const API_LIMIT = Number(process.env.API_RATE_LIMIT_PER_MIN) || 300;
  const apiRateLimit = async (id: string) => { const now = Date.now(); const r = rate.get(id); if (!r || now - r.at >= 60_000) { rate.set(id, { n: 1, at: now }); return; } if (++r.n > API_LIMIT) throw new HttpError(429, `Rate limit of ${API_LIMIT} requests a minute reached. Retry shortly.`, "INT-429"); };
  const authenticate = async (req: Request) => {
    const h = req.headers.authorization; const apiKey = req.header("x-api-key"); let payload: any;
    if (apiKey) { const k = await resolveApiKey(db, apiKey); if (!k) throw new HttpError(401, "Invalid or expired API key.", "SEC-004"); payload = { sub: k.userId, svc: true }; (req as any).apiKey = k; }
    else {
      if (!h?.startsWith("Bearer ")) throw new HttpError(401, "Sign in required.", "SEC-004");
      try { payload = jwt.verify(h.slice(7), JWT_SECRET); } catch { throw new HttpError(401, "Session expired. Sign in again.", "SEC-004"); }
      if (payload.purpose) throw new HttpError(401, "Session no longer valid.", "SEC-004");
      if (payload.oc && !(await clientStillValid(db, payload.oc))) throw new HttpError(401, "This client has been revoked or has expired.", "SEC-004");
    }
    const u = (await db.query<any>(`SELECT id, email, name, status, token_version, must_change_password, mfa_enabled, is_service FROM users WHERE id=$1`, [payload.sub])).rows[0];
    if (!u || u.status !== "active" || (!payload.svc && u.token_version !== payload.tv)) throw new HttpError(401, "Session no longer valid.", "SEC-004");
    const idn = await resolveIdentity(db, u.id, payload.cid); const asg = idn.assignments;
    if (idn.clientStatus === "suspended" && !idn.isSystem) throw new HttpError(403, "This client is suspended. Contact the platform administrator.", "SEC-006");
    if (!payload.svc) await Sec.touchSession(db, payload.sid, u.id); else await apiRateLimit(u.id);
    (req as any).sid = payload.sid;
    (req as any).user = { id: u.id, email: u.email, name: u.name, assignments: asg, clientId: idn.clientId, isSystem: idn.isSystem } as AuthUser; (req as any).portal = idn.clientId ? { id: idn.clientId, name: idn.clientName, slug: idn.clientSlug, sector: idn.sector } : null;
    (req as any).mustChange = u.must_change_password;
    (req as any).viaApiKey = !!payload.svc;
    (req as any).mfaSetup = !payload.svc && !payload.sso && await Sec.mfaSetupRequired(db, u.mfa_enabled, asg.map((a: any) => a.role), idn.clientId);
  };
  const auth = (req: Request, res: Response, next: NextFunction) => authenticate(req).then(() => next(), next);
  const user = (req: Request) => (req as any).user as AuthUser;
  const api = express.Router(); registry.length = 0; // one app per process in production; tests build many
  for (const m of ["get", "post", "put", "patch", "delete"] as const) { const orig = (api as any)[m].bind(api); (api as any)[m] = (path: any, ...h: any[]) => { if (typeof path === "string" && h.length) registry.push({ method: m, path, authed: true }); return orig(path, ...h); }; }
  api.use(auth);
  // Idempotency-Key on write calls: a retry with the same key gets the first answer back instead of doing the work twice (FR-INT-003)
  api.use((req, res, next) => {
    const k = req.header("idempotency-key"); if (!k || !["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
    if (!/^[\w.:-]{8,100}$/.test(k)) return next(new HttpError(400, "Idempotency-Key must be 8 to 100 letters, digits or - _ . :", "VAL-001"));
    const key = `http:${req.method}:${req.originalUrl}:${k}`; const uid = (req as any).user.id;
    db.query<any>(`SELECT status, body FROM idempotency_keys WHERE key=$1 AND user_id=$2`, [key, uid]).then((r) => {
      if (r.rows[0]) { res.setHeader("Idempotent-Replay", "true"); return void res.status(r.rows[0].status).json(r.rows[0].body); }
      const json = res.json.bind(res); res.json = (body: any) => { if (res.statusCode < 500) void db.query(`INSERT INTO idempotency_keys (key,user_id,status,body) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING`, [key, uid, res.statusCode, JSON.stringify(body ?? null)]).catch(() => {}); return json(body); };
      next();
    }, next);
  });
  // API keys are read-only and limited to data endpoints
  api.use((req, _res, next) => { const k = (req as any).apiKey; if ((req as any).viaApiKey && k?.kind === "ingest") return req.method === "POST" && /^\/ingest\/(assets|chemicals|readings)$/.test(req.path) ? ((req as any).keyOk = true, next()) : next(new HttpError(403, "This key can only send assets, chemicals and readings to /ingest.", "SEC-008")); if ((req as any).viaApiKey && k?.kind === "directory") return req.method === "POST" && req.path === "/ingest/users" ? ((req as any).keyOk = true, next()) : next(new HttpError(403, "This key can only provision users.", "SEC-008")); next(); });
  api.use((req, _res, next) => { if ((req as any).viaApiKey && !(req as any).keyOk && (req.method !== "GET" || !API_KEY_READ.test(req.path) || /^\/reports\/(schedules|saved|runs)/.test(req.path))) return next(new HttpError(403, "API keys can only read assets, reports, categories and the organisation tree.", "SEC-008")); next(); });
  api.use((req, _res, next) => { if ((req as any).mfaSetup && !["/me", "/auth/mfa/status", "/auth/mfa/begin", "/auth/mfa/enable", "/auth/wipe-ack", "/admin/security"].includes(req.path)) return next(new HttpError(403, "Your role requires two-factor sign-in. Set it up to continue.", "SEC-006")); next(); });
  api.use((req, _res, next) => { if ((req as any).mustChange && !["/me", "/auth/change-password"].includes(req.path)) return next(new HttpError(403, "You must change your temporary password before continuing.", "SEC-005")); next(); });
  api.use((req, res, next) => { // keep the CATS Assistant's index current after any change to records
    if (req.method !== "GET" && req.method !== "OPTIONS" && /^\/(assets|chemicals|licences|licences-requests|import|bulk|uploads|files|ingest|evidence|transfers|approvals|folder-import|units)\b/.test(req.path)) res.on("finish", () => { if (res.statusCode < 400) P25.scheduleIndexRefresh(db, (req as any).user?.clientId); });
    next();
  });

  // Idempotency-Key replay for mutating calls
  api.use(async (req, res, next) => {
    const key = req.header("Idempotency-Key");
    if (!key || !["POST", "PUT", "PATCH"].includes(req.method)) return next();
    try {
      const k = `${req.method} ${req.path} ${key}`.slice(0, 250);
      const hit = (await db.query<any>(`SELECT status, body FROM idempotency_keys WHERE key=$1 AND user_id=$2`, [k, user(req).id])).rows[0];
      if (hit) { res.setHeader("Idempotent-Replay", "true"); return res.status(hit.status).json(hit.body); }
      const json = res.json.bind(res);
      res.json = (body: any) => { if (res.statusCode < 500) db.query(`INSERT INTO idempotency_keys (key, user_id, status, body) VALUES ($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING`, [k, user(req).id, res.statusCode, JSON.stringify(body ?? null)]).catch(() => {}); return json(body); };
      next();
    } catch (e) { next(e); }
  });

  api.post("/auth/logout", wrap(async (req) => { await Sec.endSession(db, (req as any).sid, user(req).id); return { ok: true }; }));
  api.get("/me", wrap(async (req) => {
    const u = user(req);
    const units = (await db.query<any>(`SELECT id, name, type FROM org_units WHERE id = ANY($1::uuid[])`, [u.assignments.map((a) => a.scopeUnitId)])).rows;
    return { id: u.id, email: u.email, name: u.name, mustChangePassword: !!(req as any).mustChange, mfaSetupRequired: !!(req as any).mfaSetup, assignments: u.assignments.map((a) => ({ ...a, roleLabel: ROLE_LABELS[a.role], scopeName: units.find((x) => x.id === a.scopeUnitId)?.name })), isSystem: !!u.isSystem, portal: (req as any).portal ?? null, themeColor: ((await readSetting(db, "branding", u.clientId)).value as any)?.themeColor ?? null, assistant: await assistantEnabled(db, u.clientId), permissions: permissionSnapshot(u), regional: await regionalFor(db, u), flags: await flagsFor(db, u) };
  }));
  api.get("/categories", wrap(async (req) => { await ensureLicenceCategories(db); const opt = await optionalTypes(db, user(req).clientId); const rows = (await db.query<any>(`SELECT c.id, c.name, c.fields, c.requires_expiry AS "requiresExpiry" FROM categories c WHERE ${CAT_VISIBLE} ORDER BY c.name`, [user(req).clientId ?? null])).rows; return rows.filter((c: any) => !(c.id in OPTIONAL_TYPES) || (opt as any)[c.id]); }));
  api.get("/org", wrap(async (req) => {
    const scope = [...(await scopeFor(db, user(req), "asset.view"))];
    return (await db.query<any>(`SELECT id, type, name, code, parent_id AS "parentId", country_id AS "countryId" FROM org_units WHERE id = ANY($1::uuid[]) ORDER BY name`, [scope])).rows;
  }));
  api.get("/users", wrap(async (req) => {
    const scope = [...(await scopeFor(db, user(req), "asset.view"))];
    const unit = req.query.unitId ? String(req.query.unitId) : null;
    // people with an assignment whose scope covers the unit (i.e. who can legitimately own / hold assets there)
    return (await db.query<any>(
      `WITH RECURSIVE up AS (SELECT id, parent_id FROM org_units WHERE id = ANY($1::uuid[]) UNION SELECT o.id, o.parent_id FROM org_units o JOIN up ON o.id=up.parent_id)
       SELECT DISTINCT u.id, u.name, u.email FROM users u JOIN role_assignments ra ON ra.user_id=u.id
       WHERE u.status='active' AND NOT u.is_service AND (ra.scope_unit_id IN (SELECT id FROM up) OR ra.scope_unit_id = ANY($2::uuid[])) ORDER BY u.name`, [unit ? [unit] : scope, scope])).rows;
  }));
  api.get("/analytics", wrap(async (req) => { const f = req.query as any; return analytics(db, user(req), { unitId: typeof f.unitId === "string" && /^[0-9a-f-]{36}$/i.test(f.unitId) ? f.unitId : undefined, category: typeof f.category === "string" ? f.category : undefined, risk: typeof f.risk === "string" ? f.risk : undefined, months: Number(f.months) || undefined }); }));
  api.get("/dashboard", wrap(async (req) => dashboard(db, user(req))));

  // ---- assets ----
  registerBatch2(api, db, wrap, user); // exports, files, admin, import, branding
  registerBatch3(api, db, wrap, user); // notifications, maintenance, chemicals, categories
  registerBatch5(api, db, wrap, user);
  registerBatch6(api, db, wrap, user);
  registerBatch7(api, db, wrap, user);
  registerBatch8(api, db, wrap, user, JWT_SECRET);
  registerBatch9(api, db, wrap, user);
  registerBatch4(api, db, wrap, user); // reports, audit export, bulk actions, retention, platform
  api.get("/assets", wrap(async (req) => A.listAssets(db, user(req), req.query)));
  api.post("/assets", wrap(async (req, res) => { const a = await db.tx((q) => A.createAsset(q, user(req), req.body)); res.status(201); return a; }));
  api.get("/assets/by-no/:no", wrap(async (req) => {
    const id = (await db.query<any>(`SELECT id FROM assets WHERE upper(asset_no)=upper($1)`, [req.params.no])).rows[0]?.id;
    if (!id) throw notFound("Asset not found");
    return A.getAsset(db, user(req), id);
  }));
  api.get("/assets/:id", wrap(async (req) => A.getAsset(db, user(req), req.params.id)));
  api.patch("/assets/:id", wrap(async (req) => {
    const v = req.header("If-Match") ?? req.body.version; const { version: _v, ...rest } = req.body;
    return db.tx((q) => A.updateAsset(q, user(req), req.params.id, rest, v === undefined ? undefined : Number(v)));
  }));
  api.post("/assets/:id/transition", wrap(async (req) => {
    const { action, reason } = z.object({ action: z.string(), reason: z.string().optional() }).parse(req.body);
    return db.tx((q) => A.transition(q, user(req), req.params.id, action, reason));
  }));
  api.post("/assets/:id/retire", wrap(async (req, res) => { const r = await db.tx((q) => A.requestApproval(q, user(req), req.params.id, "retire", String(req.body.reason ?? ""))); res.status(201); return r; }));
  api.get("/assets/:id/custody", wrap(async (req) => T.custodyHistory(db, user(req), req.params.id)));
  api.get("/assets/:id/audit", wrap(async (req) => {
    await A.getAsset(db, user(req), req.params.id);
    return (await db.query<any>(`SELECT id, at, actor_email AS "actorEmail", source, action, reason, before, after FROM audit_events WHERE (object_type='asset' AND object_id=$1::text) OR (object_type='evidence' AND object_id IN (SELECT id::text FROM evidence WHERE asset_id=$1::uuid)) ORDER BY id DESC LIMIT 200`, [req.params.id])).rows;
  }));
  api.get("/assets/:id/evidence", wrap(async (req) => E.listEvidence(db, user(req), req.params.id)));
  api.post("/assets/:id/evidence", wrap(async (req, res) => { const r = await db.tx((q) => E.addEvidence(q, user(req), req.params.id, req.body)); res.status(201); return r; }));
  api.post("/assets/:id/exceptions", wrap(async (req, res) => { const r = await db.tx((q) => E.createException(q, user(req), req.params.id, req.body)); res.status(201); return r; }));
  api.get("/assets/:id/work", wrap(async (req) => {
    const asset = await A.getAsset(db, user(req), req.params.id);
    return { balance: asset.category === "chemical" ? await balanceOf(db, req.params.id) : null, baseUnit: asset.attrs?.unit ?? null, work: (await db.query<any>(`SELECT w.id, w.kind, w.outcome, w.condition, w.notes, w.performed_at AS "performedAt", to_char(w.next_due,'YYYY-MM-DD') AS "nextDue", u.name AS "performedBy" FROM work_records w JOIN users u ON u.id=w.performed_by WHERE w.asset_id=$1 ORDER BY w.performed_at DESC`, [req.params.id])).rows,
             ledger: (await db.query<any>(`SELECT c.id, c.type, c.quantity::float AS quantity, c.unit, c.reason, c.at, u.name AS "user" FROM chemical_transactions c JOIN users u ON u.id=c.user_id WHERE c.asset_id=$1 ORDER BY c.at DESC`, [req.params.id])).rows };
  }));

  // ---- approvals & transfers ----
  api.get("/approvals", wrap(async (req) => A.pendingApprovals(db, user(req))));
  api.post("/approvals/requests/:id", wrap(async (req) => { const { decision, comment } = z.object({ decision: z.enum(["approve", "reject"]), comment: z.string().optional() }).parse(req.body); return db.tx((q) => A.decideApproval(q, user(req), req.params.id, decision, comment)); }));
  api.get("/transfers", wrap(async (req) => T.listTransfers(db, user(req), req.query.assetId as string | undefined)));
  api.post("/assets/:id/transfers", wrap(async (req, res) => { const r = await db.tx((q) => T.requestTransfer(q, user(req), req.params.id, req.body)); res.status(201); return r; }));
  api.post("/transfers/:id/decision", wrap(async (req) => { const { decision, comment } = z.object({ decision: z.enum(["approve", "reject"]), comment: z.string().optional() }).parse(req.body); return db.tx((q) => T.decideTransfer(q, user(req), req.params.id, decision, comment)); }));
  api.post("/transfers/:id/dispatch", wrap(async (req) => db.tx((q) => T.dispatchTransfer(q, user(req), req.params.id))));
  api.post("/transfers/:id/receive", wrap(async (req) => db.tx((q) => T.receiveTransfer(q, user(req), req.params.id, req.body.condition, req.body.notes))));

  // ---- evidence, exceptions, alerts ----
  api.post("/evidence/:id/review", wrap(async (req) => { const { decision, reason } = z.object({ decision: z.enum(["verify", "reject"]), reason: z.string().optional() }).parse(req.body); return db.tx((q) => E.verifyEvidence(q, user(req), req.params.id, decision, reason)); }));
  api.post("/exceptions/:id/close", wrap(async (req) => db.tx((q) => E.closeException(q, user(req), req.params.id, req.body.note))));
  api.get("/alerts", wrap(async (req) => E.listAlerts(db, user(req), req.query)));
  api.post("/alerts/:id/ack", wrap(async (req) => db.tx((q) => E.ackAlert(q, user(req), req.params.id))));
  api.post("/alerts/scan", wrap(async (req) => {
    if (!user(req).assignments.some((a) => ["global_admin"].includes(a.role))) throw forbidden();
    const today = typeof req.body?.today === "string" ? req.body.today : new Date().toISOString().slice(0, 10);
    return db.tx((q) => runAlertScan(q, today));
  }));

  // ---- sync ----
  api.post("/sync/batch", wrap(async (req) => ({ results: await S.processBatch(db, user(req), { ...S.SyncBatch.parse(req.body), userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300) }) })));
  api.get("/sync", wrap(async (req) => S.listSync(db, user(req), req.query.all === "true" && user(req).assignments.some((a) => ["global_admin", "country_admin", "dept_admin"].includes(a.role)))));
  api.post("/sync/:id/resolve", wrap(async (req) => { const { resolution } = z.object({ resolution: z.enum(["use_mine", "use_server", "discard"]) }).parse(req.body); return S.resolveSync(db, user(req), req.params.id, resolution); }));

  // ---- audit ----
  api.get("/audit", wrap(async (req) => {
    const scope = [...(await scopeFor(db, user(req), "audit.view"))];
    if (!scope.length) throw forbidden("Audit access is not part of your role.");
    const { action, actor, from, to } = req.query as Record<string, string>;
    const r = await db.query<any>(
      `SELECT id, at, actor_email AS "actorEmail", source, object_type AS "objectType", object_id AS "objectId", action, reason, before, after FROM audit_events
       WHERE (unit_id = ANY($1::uuid[]) OR unit_id IS NULL AND $6::boolean AND actor_id IN (SELECT ra.user_id FROM role_assignments ra JOIN org_units ou ON ou.id=ra.scope_unit_id WHERE ou.client_id IS NOT DISTINCT FROM $7::uuid)) AND ($2::text IS NULL OR action ILIKE $2) AND ($3::text IS NULL OR actor_email ILIKE $3)
         AND ($4::date IS NULL OR at >= $4::date) AND ($5::date IS NULL OR at < $5::date + 1) ORDER BY id DESC LIMIT 300`,
      [scope, action ? `%${action}%` : null, actor ? `%${actor}%` : null, from ?? null, to ?? null, user(req).assignments.some((a) => a.role === "global_admin" || a.role === "auditor"), user(req).clientId ?? null]);
    return r.rows;
  }));

  app.use("/api", api);
  app.use("/api", (_req, _res, next) => next(notFound("Unknown endpoint")));

  const denied = new Map<string, number>();
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError && err.status === 403 && (_req as any).user) { const k = `${(_req as any).user.id}|${_req.method}|${_req.path}`; const t = denied.get(k) ?? 0; if (Date.now() - t > 60_000) { denied.set(k, Date.now()); if (denied.size > 5000) denied.clear(); void audit(db, (_req as any).user, { objectType: "auth", action: "auth.permission_denied", after: { method: _req.method, path: _req.originalUrl.split("?")[0], requestId: (_req as any).requestId } }).catch(() => {}); } }
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    if (err?.name === "ZodError") return res.status(400).json({ error: { code: "VALIDATION", message: err.issues.map((i: any) => `${i.path.join(".") || "request"}: ${i.message}`).join("; "), details: err.issues } });
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: { code: "VALIDATION", message: "Malformed JSON" } });
    if (err?.type === "entity.too.large") return res.status(413).json({ error: { code: "FIL-003", message: "The request is too large." } });
    console.error(err);
    res.status(500).json({ error: { code: "SERVER", message: "Something went wrong on the server." } });
  });
  return app;
}
