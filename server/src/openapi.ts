// INT-001: the API description is generated from the routes that are actually registered, so it cannot drift from the code.
// Summaries are written by hand for the routes integrators use most; every other route is listed with a derived summary.
export interface Route { method: string; path: string; authed: boolean }
export const registry: Route[] = [];
export const API_KEY_READ = /^\/(assets|reports|org|categories|me|dashboard|analytics|calendar)(\/|$)/;

import { MORE_SUMMARIES } from "./openapi_summaries.js";
const S: Record<string, string> = { ...MORE_SUMMARIES,
  "GET /me": "The signed-in person: roles, permissions and regional settings", "GET /assets": "List assets in your scope (filter and page)", "GET /assets/:id": "One asset with its custody, compliance state and expiry",
  "POST /assets": "Register an asset (maker-checker applies when submitted)", "PATCH /assets/:id": "Edit an asset (high-risk fields go to approval)", "GET /assets/:id/evidence": "Evidence attached to an asset", "POST /assets/:id/evidence": "Add evidence (file or https link)",
  "GET /assets/:id/audit": "Audit trail for one asset", "GET /assets/:id/renewals": "Renewal history", "POST /assets/:id/renew": "Record a licence or certificate renewal", "PUT /assets/:id/warranty": "Set or clear the warranty",
  "GET /org": "The organisation tree you can see", "GET /categories": "Asset categories and their fields", "GET /dashboard": "Headline numbers for your scope", "GET /analytics": "Detailed analytics (charts data)", "GET /calendar": "Dated obligations between two dates (from, to)",
  "GET /alerts": "Your alerts (group=asset, snoozed=include|only, all=true for admins)", "POST /alerts/:id/ack": "Acknowledge an alert", "POST /alerts/:id/snooze": "Snooze an alert with a reason", "POST /alerts/:id/assign": "Assign an alert to a person",
  "GET /reports": "The report library", "GET /spares": "Spare parts in your scope", "POST /spares/:id/move": "Receive, issue or adjust spare stock", "GET /chemicals/stock": "Chemical stock on hand", "GET /chemicals/storage-limits": "Storage limits and how full they are",
  "GET /units": "Units CATS can convert between", "GET /audit": "Search the audit log", "GET /admin/countries": "Countries and regional settings", "POST /admin/countries": "Create a country (Global Admin)",
  "POST /oauth/token": "Exchange client credentials for a bearer token (public)", "POST /auth/login": "Sign in with email and password (public)", "GET /health": "Liveness check (public)", "GET /version": "Application version (public)",
};
const QUERY: Record<string, { name: string; description: string }[]> = {
  "GET /assets": [{ name: "q", description: "Search name, asset number, serial" }, { name: "category", description: "chemical, licence, device, equipment" }, { name: "lifecycle", description: "draft, active, suspended, retired…" }, { name: "compliance", description: "compliant, at_risk, non_compliant" }, { name: "risk", description: "low, medium, high, critical" }, { name: "page", description: "Page number" }, { name: "limit", description: "Rows per page" }],
  "GET /calendar": [{ name: "from", description: "YYYY-MM-DD" }, { name: "to", description: "YYYY-MM-DD" }], "GET /alerts": [{ name: "state", description: "new, acknowledged, resolved" }, { name: "group", description: "asset" }, { name: "snoozed", description: "include or only" }, { name: "all", description: "true for administrators" }],
};
const human = (m: string, p: string) => { const parts = p.split("/").filter((x) => x && !x.startsWith(":")); const last = parts[parts.length - 1] ?? "root"; const verb = { GET: "Read", POST: "Create or run", PUT: "Replace", PATCH: "Change", DELETE: "Remove" }[m] ?? m; return `${verb} ${last.replace(/-/g, " ")}`; };

const PUBLIC: Route[] = [{ method: "get", path: "/health", authed: false }, { method: "get", path: "/version", authed: false }, { method: "post", path: "/auth/login", authed: false }, { method: "post", path: "/oauth/token", authed: false }];
export function buildSpec(version: string) {
  const paths: Record<string, any> = {}; const seen = new Set<string>(); const all = [...PUBLIC, ...registry].filter((r) => { const k = `${r.method} ${r.path}`; return seen.has(k) ? false : (seen.add(k), true); });
  for (const r of all) {
    const oa = r.path.replace(/:([A-Za-z]+)/g, "{$1}"); const key = `${r.method.toUpperCase()} ${r.path}`; const m = r.method.toLowerCase();
    const params: any[] = [...[...r.path.matchAll(/:([A-Za-z]+)/g)].map((x) => ({ name: x[1], in: "path", required: true, schema: { type: "string" } })), ...(QUERY[key] ?? []).map((x) => ({ ...x, in: "query", schema: { type: "string" } }))];
    const readable = m === "get" && API_KEY_READ.test(r.path) && !/^\/reports\/(schedules|saved|runs)/.test(r.path);
    (paths[oa] ??= {})[m] = {
      operationId: `${m}${oa.replace(/[^A-Za-z0-9]+(.)?/g, (_x, c) => (c ? c.toUpperCase() : ""))}`, tags: [r.path.split("/")[1] || "root"], summary: S[key] ?? human(r.method.toUpperCase(), r.path), ...(S[key] ? {} : { "x-summary-derived": true }),
      ...(params.length ? { parameters: params } : {}), ...(["post", "put", "patch"].includes(m) ? { requestBody: { required: false, content: { "application/json": { schema: { type: "object", additionalProperties: true } } } } } : {}),
      ...(r.authed ? { security: [{ bearerAuth: [] }, ...(readable ? [{ apiKey: [] }] : [])] } : { security: [] }), "x-readable-with-api-key-or-oauth": r.authed ? readable : undefined,
      responses: { "200": { description: "Success" }, "400": { $ref: "#/components/responses/Error" }, ...(r.authed ? { "401": { $ref: "#/components/responses/Error" }, "403": { $ref: "#/components/responses/Error" } } : {}), "404": { $ref: "#/components/responses/Error" } },
    };
  }
  return {
    openapi: "3.0.3",
    info: { title: "CATS API", version, description: "Critical Asset Tracking System. Sign in with POST /auth/login to get a bearer token. Systems should use an API key (X-API-Key header) or OAuth client credentials (POST /oauth/token); both are read-only and limited to one organisational unit, and can read assets, reports, the organisation tree, categories, analytics and the calendar. Write calls accept an Idempotency-Key header so a retry never does the work twice. Errors are {error:{code,message}}. Routes marked x-summary-derived have not been described by hand yet." },
    servers: [{ url: "/api" }],
    tags: [...new Set(all.map((r) => r.path.split("/")[1] || "root"))].sort().map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" }, apiKey: { type: "apiKey", in: "header", name: "X-API-Key" },
        oauth2: { type: "oauth2", flows: { clientCredentials: { tokenUrl: "/api/oauth/token", scopes: {} } } } },
      responses: { Error: { description: "Error", content: { "application/json": { schema: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } } } } } } },
    },
  };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
/** A readable page with no scripts, so it works under the app's strict content-security policy. */
export function renderDocs(spec: any) {
  const by = new Map<string, string[]>();
  for (const [p, ops] of Object.entries<any>(spec.paths)) for (const [m, o] of Object.entries<any>(ops)) (by.get(o.tags[0]) ?? by.set(o.tags[0], []).get(o.tags[0])!).push(
    `<tr><td><b class="m ${m}">${m.toUpperCase()}</b></td><td><code>${esc(p)}</code></td><td>${esc(o.summary)}${o["x-readable-with-api-key-or-oauth"] ? ' <span class="k">API key / OAuth</span>' : ""}${o.security?.length === 0 ? ' <span class="k pub">public</span>' : ""}</td></tr>`);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>CATS API</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px 32px;max-width:1100px;color:#1d2733}h1{margin:0 0 4px}h2{margin:28px 0 8px;text-transform:capitalize;border-bottom:1px solid #d9dee3}table{border-collapse:collapse;width:100%}td{padding:4px 8px;border-bottom:1px solid #eef1f4;vertical-align:top}code{font-size:13px}.m{font-size:11px;padding:2px 6px;border-radius:4px;color:#fff;background:#257de0}.m.post{background:#0a8f4d}.m.put,.m.patch{background:#c77700}.m.delete{background:#c0392b}.k{font-size:11px;background:#e8f1fc;border-radius:4px;padding:1px 6px}.pub{background:#e6f6ec}p{max-width:80ch}</style></head><body>
<h1>${esc(spec.info.title)} <small>v${esc(spec.info.version)}</small></h1><p>${esc(spec.info.description)}</p><p>Machine-readable: <a href="/api/openapi.json">/api/openapi.json</a> (OpenAPI 3.0). Import it into Postman, Insomnia or a code generator.</p>
${[...by].sort(([a], [b]) => a.localeCompare(b)).map(([t, rows]) => `<h2>${esc(t)}</h2><table>${rows.join("")}</table>`).join("")}</body></html>`;
}
