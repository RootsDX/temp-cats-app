import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";
import { totp } from "../src/security.js";

let db: Db, app: any; const PW = "Cats@2026!";
const login = async (email: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email, password: PW })).body.token}`;
const call = (m: "get" | "post" | "put" | "patch" | "delete", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
const withKey = (m: "get" | "post", p: string, key: string, b?: any) => (request(app) as any)[m]("/api" + p).set("X-API-Key", key).send(b);
let admin: string, rootId: string, siteId: string, siteCode: string;
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await loadDemoData(db); app = createApp(db); admin = await login("admin@heirs.example");
  const org = (await call("get", "/org", admin)).body; const site = org.find((o: any) => o.type === "site"); siteId = site.id; siteCode = site.code; rootId = org.find((o: any) => !o.parentId).id; }, 60000);
afterAll(async () => { await db.close(); });

describe("activating a unit needs a second factor", () => {
  it("rejects without two-factor, then accepts a valid code", async () => {
    const mk = await call("post", "/admin/org", admin, { name: "Temporary yard", code: "TMPY", type: "unit", parentId: rootId }); expect([200, 201]).toContain(mk.status); const id = mk.body.id;
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "inactive" })).status).toBe(200);
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "active", mfaCode: "123456" })).status).toBe(409); // no two-factor yet
    const b = (await call("post", "/auth/mfa/begin", admin)).body; const step = Math.floor(Date.now() / 30000);
    expect((await call("post", "/auth/mfa/enable", admin, { code: totp(b.secret, step) })).status).toBe(200);
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "active" })).status).toBe(400);
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "active", mfaCode: "000000" })).status).toBe(400);
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "active", mfaCode: totp(b.secret, step + 1) })).status).toBe(200);
  });
});

describe("other systems push assets, chemicals and readings", () => {
  let key: string;
  it("creates an ingest key that can only post to /ingest", async () => {
    const k = await call("post", "/admin/api-keys", admin, { name: "IoT gateway", scopeUnitId: siteId, kind: "ingest" }); expect(k.status).toBe(201); key = k.body.key;
    expect((await withKey("get", "/assets", key)).status).toBe(403);
  });
  it("upserts assets by external id", async () => {
    const body = { source: "iot", items: [{ externalId: "PUMP-9", category: "equipment", name: "Transfer pump 9", location: "Pump house", attrs: { serialNumber: "SN9" } }, { externalId: "bad", category: "nonexistent", name: "Broken" }] };
    const r = await withKey("post", "/ingest/assets", key, body); expect(r.status).toBe(200); expect(r.body.created).toBe(1); expect(r.body.failed).toBe(1);
    const again = await withKey("post", "/ingest/assets", key, { source: "iot", items: [body.items[0]] }); expect(again.body.created).toBe(0); expect(again.body.updated).toBe(1);
  });
  it("keeps a chemical ledger in step with a reported level and sends a restock alert", async () => {
    const r = await withKey("post", "/ingest/chemicals", key, { source: "iot", items: [{ externalId: "TK-1", name: "Methanol tank 1", hazardClass: "Class 3 flammable", unit: "L", reorderLevel: 200, level: 1000, activate: true }] }); expect(r.body.created).toBe(1);
    const low = await withKey("post", "/ingest/readings", key, { source: "iot", items: [{ externalId: "TK-1", metric: "level", value: 150, unit: "L" }] }); expect(low.body.failed).toBe(0);
    const stock = (await call("get", "/chemicals/stock", admin)).body; const rows = Array.isArray(stock) ? stock : stock.items ?? stock.chemicals ?? [];
    const c = rows.find((x: any) => x.name === "Methanol tank 1"); expect(c.balance).toBe(150);
    expect((await db.query<any>(`SELECT count(*)::int AS n FROM alerts WHERE kind='low_stock' AND message LIKE '%Methanol tank 1%'`)).rows[0].n).toBeGreaterThan(0);
    const rd = (await call("get", `/assets/${c.id}/readings`, admin)).body; expect(rd.latest[0].metric).toBe("level");
  });
});

describe("people arrive from a directory", () => {
  let key: string;
  it("provisions, updates and switches off users through the bulk endpoint", async () => {
    const k = await call("post", "/admin/api-keys", admin, { name: "HR sync", scopeUnitId: siteId, kind: "directory", defaultRole: "custodian" }); key = k.body.key;
    const r = await withKey("post", "/ingest/users", key, { source: "hr", items: [{ externalId: "E100", email: "new.hire@heirs.example", name: "New Hire" }, { externalId: "E101", email: "boss@heirs.example", name: "Boss", role: "global_admin" }] });
    expect(r.body.created).toBe(1); expect(r.body.failed).toBe(1);
    const off = await withKey("post", "/ingest/users", key, { source: "hr", items: [{ externalId: "E100", email: "new.hire@heirs.example", name: "New Hire", active: false }] }); expect(off.body.updated).toBe(1);
    expect((await request(app).post("/api/auth/login").send({ email: "new.hire@heirs.example", password: PW })).status).toBe(401);
  });
  it("speaks SCIM 2.0", async () => {
    const scim = (m: string, p: string, b?: any) => (request(app) as any)[m]("/scim/v2" + p).set("Authorization", `Bearer ${key}`).set("Content-Type", "application/scim+json").send(b);
    const c = await scim("post", "/Users", { schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"], userName: "scim.user@heirs.example", externalId: "A1", name: { givenName: "Scim", familyName: "User" }, active: true }); expect(c.status).toBe(201);
    const list = await scim("get", `/Users?filter=userName eq "scim.user@heirs.example"`); expect(list.body.totalResults).toBe(1);
    const p = await scim("patch", `/Users/${c.body.id}`, { Operations: [{ op: "Replace", path: "active", value: "False" }] }); expect(p.body.active).toBe(false);
    expect((await scim("delete", `/Users/${c.body.id}`)).status).toBe(204);
    expect((await (request(app) as any).get("/scim/v2/Users").set("Authorization", "Bearer nope")).status).toBe(401);
  });
});
