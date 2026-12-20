import type { Express, Request, Response } from "express";
import type { Db } from "./db.js";
import { resolveApiKey } from "./integrations.js";
import { resolveIdentity } from "./clients.js";
import { upsertDirectoryUser } from "./ingest.js";
import { descendants } from "./admin.js";
import { audit } from "./audit.js";
import type { AuthUser } from "./access.js";

/**
 * SCIM 2.0 (RFC 7643/7644) for Users, so Microsoft Entra ID, Okta, OneLogin and most IAM tools can create, update and switch off
 * CATS users on their own. Authenticated with a CATS key of type "directory" sent as a Bearer token.
 */
const SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
const err = (res: Response, status: number, detail: string, scimType?: string) => res.status(status).type("application/scim+json").json({ schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status: String(status), detail, ...(scimType ? { scimType } : {}) });
const toScim = (r: any, base: string) => ({ schemas: [SCHEMA], id: r.id, externalId: r.external_id ?? undefined, userName: r.email, name: { formatted: r.name, givenName: r.name.split(" ")[0], familyName: r.name.split(" ").slice(1).join(" ") || undefined }, displayName: r.name, emails: [{ value: r.email, primary: true }], active: r.status === "active", meta: { resourceType: "User", location: `${base}/Users/${r.id}` } });
const nameOf = (b: any, fallback?: string) => b?.name?.formatted || [b?.name?.givenName, b?.name?.familyName].filter(Boolean).join(" ") || b?.displayName || fallback || b?.userName;
const truthy = (v: any) => v === true || String(v).toLowerCase() === "true";

export function registerScim(app: Express, db: Db) {
  const base = (req: Request) => `${req.protocol}://${req.get("host")}/scim/v2`;
  const auth = async (req: Request, res: Response) => {
    const t = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : "";
    const k = t ? await resolveApiKey(db, t) : null; if (!k || k.kind !== "directory") { err(res, 401, "A directory key is required."); return null; }
    const idn = await resolveIdentity(db, k.userId, undefined); const actor = { id: k.userId, email: "scim@directory", name: "Directory sync", assignments: idn.assignments, clientId: idn.clientId, isSystem: false } as AuthUser;
    return { k, actor, ctx: { key: { id: k.id, scopeUnitId: k.scopeUnitId, defaultRole: k.defaultRole } }, source: `scim-${k.id.slice(0, 8)}` };
  };
  const guard = (fn: (req: Request, res: Response, a: NonNullable<Awaited<ReturnType<typeof auth>>>) => Promise<any>) => async (req: Request, res: Response) => {
    try { const a = await auth(req, res); if (!a) return; await fn(req, res, a); } catch (e: any) { err(res, e?.status ?? 400, e?.issues ? e.issues.map((x: any) => x.message).join("; ") : e?.message ?? "Request failed", e?.status === 409 ? "uniqueness" : "invalidValue"); }
  };
  const visible = async (a: any, id: string) => { const scope = await descendants(db, [a.k.scopeUnitId]); return (await db.query<any>(`SELECT u.id, u.email, u.name, u.status, u.external_id FROM users u WHERE u.id=$1 AND (u.external_source=$2 OR EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id=u.id AND ra.scope_unit_id = ANY($3::uuid[])))`, [id, `${a.actor.clientId ?? "-"}:${a.source}`, scope])).rows[0]; };
  const json = (res: Response, status: number, body: any) => res.status(status).type("application/scim+json").json(body);

  app.get("/scim/v2/ServiceProviderConfig", (_req, res) => json(res, 200, { schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"], patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 }, changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false }, authenticationSchemes: [{ type: "oauthbearertoken", name: "Bearer token", description: "A CATS directory key" }] }));
  app.get("/scim/v2/ResourceTypes", (_req, res) => json(res, 200, [{ schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], id: "User", name: "User", endpoint: "/Users", schema: SCHEMA }]));
  app.get("/scim/v2/Users", guard(async (req, res, a) => {
    const scope = await descendants(db, [a.k.scopeUnitId]); const m = /userName\s+eq\s+"([^"]+)"/i.exec(String(req.query.filter ?? "")); const ext = /externalId\s+eq\s+"([^"]+)"/i.exec(String(req.query.filter ?? ""));
    const start = Math.max(1, Number(req.query.startIndex) || 1), count = Math.min(200, Math.max(0, Number(req.query.count) || 100));
    const where = `(u.external_source=$1 OR EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id=u.id AND ra.scope_unit_id = ANY($2::uuid[]))) AND NOT u.is_service AND ($3::text IS NULL OR lower(u.email)=lower($3)) AND ($4::text IS NULL OR u.external_id=$4)`;
    const args = [`${a.actor.clientId ?? "-"}:${a.source}`, scope, m?.[1] ?? null, ext?.[1] ?? null];
    const total = (await db.query<any>(`SELECT count(*)::int AS n FROM users u WHERE ${where}`, args)).rows[0].n;
    const rows = (await db.query<any>(`SELECT u.id, u.email, u.name, u.status, u.external_id FROM users u WHERE ${where} ORDER BY u.email OFFSET $5 LIMIT $6`, [...args, start - 1, count])).rows;
    json(res, 200, { schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map((r) => toScim(r, base(req))) });
  }));
  app.get("/scim/v2/Users/:id", guard(async (req, res, a) => { const r = await visible(a, req.params.id); if (!r) return err(res, 404, "User not found"); json(res, 200, toScim(r, base(req))); }));
  app.post("/scim/v2/Users", guard(async (req, res, a) => {
    const b = req.body ?? {}; const email = String(b.userName ?? b.emails?.[0]?.value ?? "").toLowerCase();
    const role = b.roles?.[0]?.value as string | undefined;
    const r = await db.tx((q) => upsertDirectoryUser(q, a.actor, a.ctx, a.source, { externalId: b.externalId, email, name: nameOf(b, email), role, active: b.active === undefined ? true : truthy(b.active) }));
    const row = await visible(a, r.id); json(res, r.created ? 201 : 200, toScim(row, base(req)));
  }));
  const change = async (req: Request, res: Response, a: any, patch: any) => {
    const cur = await visible(a, req.params.id); if (!cur) return err(res, 404, "User not found");
    const next = { email: cur.email, name: cur.name, active: cur.status === "active", externalId: cur.external_id ?? undefined, role: undefined as string | undefined, ...patch };
    await db.tx((q) => upsertDirectoryUser(q, a.actor, a.ctx, a.source, next)); json(res, 200, toScim(await visible(a, req.params.id), base(req)));
  };
  app.put("/scim/v2/Users/:id", guard(async (req, res, a) => { const b = req.body ?? {}; await change(req, res, a, { email: String(b.userName ?? "").toLowerCase() || undefined, name: nameOf(b), active: b.active === undefined ? true : truthy(b.active), externalId: b.externalId, role: b.roles?.[0]?.value }); }));
  app.patch("/scim/v2/Users/:id", guard(async (req, res, a) => {
    const patch: any = {};
    for (const op of req.body?.Operations ?? []) {
      const kind = String(op.op ?? "").toLowerCase(); if (!["replace", "add"].includes(kind)) continue; const path = String(op.path ?? "").toLowerCase();
      const set = (k: string, v: any) => { if (k === "active") patch.active = truthy(v); else if (k === "username") patch.email = String(v).toLowerCase(); else if (k === "displayname" || k === "name.formatted") patch.name = String(v); else if (k === "externalid") patch.externalId = String(v); };
      if (path) set(path, op.value); else if (op.value && typeof op.value === "object") for (const [k, v] of Object.entries(op.value)) set(k.toLowerCase(), v);
    }
    await change(req, res, a, patch);
  }));
  app.delete("/scim/v2/Users/:id", guard(async (req, res, a) => { const cur = await visible(a, req.params.id); if (!cur) return err(res, 404, "User not found"); await db.tx((q) => upsertDirectoryUser(q, a.actor, a.ctx, a.source, { email: cur.email, name: cur.name, active: false })); res.status(204).end(); }));
}
