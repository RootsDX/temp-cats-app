import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { convert, convertible, normalizeUnit } from "../src/units.js";

let db: Db, app: any;
const tok: Record<string, string> = {};
const login = async (e: string) => (tok[e] ??= `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`);
const get = async (p: string, who: string) => request(app).get("/api" + p).set("Authorization", await login(who));
const send = async (m: "post" | "put" | "delete", p: string, who: string, body: any = {}) => (request(app) as any)[m]("/api" + p).set("Authorization", await login(who)).send(body);
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });
const chem = async () => { const mine = (await get("/chemicals/stock", "custodian")).body.filter((x: any) => x.unitOfMeasure === "L" && x.balance > 0); return (await db.query<any>(`SELECT id, org_unit_id, attrs FROM assets WHERE id=$1`, [mine[0].id])).rows[0]; };
const chemTx = async (id: string, who: string, body: any) => {
  const r = await request(app).post("/api/sync/batch").set("Authorization", await login(who)).send({ transactions: [{ clientTxId: `t-${Math.random()}`, action: "chem.transaction", entityId: id, payload: { assetId: id, ...body }, createdAt: new Date().toISOString() }] });
  const x = r.body.results?.[0] ?? r.body; return { ok: x.state === "synced", body: x };
};

describe("unit conversion", () => {
  it("converts within a kind of unit and refuses across kinds", () => {
    expect(convert(500, "mL", "L")).toBe(0.5); expect(convert(2, "m3", "L")).toBe(2000); expect(convert(1, "gal", "L")).toBeCloseTo(3.785412, 5); expect(convert(1500, "g", "kg")).toBe(1.5); expect(convert(1, "t", "kg")).toBe(1000);
    expect(normalizeUnit("Litres")).toBe("L"); expect(normalizeUnit("drum")).toBe("drum"); expect(convertible("drum", "Drum")).toBe(true); expect(convertible("L", "kg")).toBe(false);
    expect(() => convert(1, "kg", "L")).toThrow(/cannot be converted/);
  });
  it("keeps the balance in the asset's unit when entries use other units", async () => {
    const a = await chem(); const before = Number(a.attrs.quantity);
    expect((await get("/units", "custodian")).body.volume.map((x: any) => x.unit)).toContain("mL");
    const r = await chemTx(a.id, "custodian", { type: "usage", quantity: 500, unit: "mL", reason: "sample" }); expect(r.ok).toBe(true);
    const d = (await get(`/assets/${a.id}/work`, "custodian")).body; expect(d.baseUnit).toBe("L"); expect(d.balance).toBeCloseTo(before - 0.5, 5);
    expect((await get(`/assets/${a.id}`, "custodian")).body.attrs.quantity).toBeCloseTo(before - 0.5, 5);
    await chemTx(a.id, "custodian", { type: "receipt", quantity: 1, unit: "m3" }); expect((await get(`/assets/${a.id}/work`, "custodian")).body.balance).toBeCloseTo(before - 0.5 + 1000, 5);
    const wrong = await chemTx(a.id, "custodian", { type: "usage", quantity: 1, unit: "kg" }); expect(JSON.stringify(wrong.body)).toMatch(/cannot be converted/);
    const stock = (await get("/chemicals/stock", "custodian")).body.find((s: any) => s.id === a.id); expect(stock.balance).toBeCloseTo(before - 0.5 + 1000, 5);
  });
});

describe("storage limits", () => {
  it("measures load by site and hazard class, flags near and over, and clears when stock falls", async () => {
    const a = await chem(); const tag = ["flammable", "oxidiser", "acid", "base", "toxic", "gas", "water_reactive", "explosive"].find((t) => new RegExp(t.replace("_", "."), "i").test(a.attrs.hazardClass ?? ""));
    expect(tag).toBeTruthy(); const bal = (await get(`/assets/${a.id}/work`, "custodian")).body.balance;
    const body = (max: number, extra: any = {}) => ({ orgUnitId: a.org_unit_id, hazardTag: tag, maxQuantity: max, unit: "L", ...extra });
    expect((await send("put", "/admin/storage-limits", "auditor", body(100))).status).toBeGreaterThanOrEqual(403);
    expect((await send("put", "/admin/storage-limits", "admin", { ...body(100), hazardTag: "slimy" })).status).toBe(400);
    expect((await send("put", "/admin/storage-limits", "admin", body(bal / 1000 * 0.95, { unit: "m3" }))).status).toBe(200); // 95% of current stock, expressed in m3
    let l = (await get("/chemicals/storage-limits", "admin")).body.find((x: any) => x.hazardTag === tag && x.orgUnitId === a.org_unit_id); expect(l.state).toBe("over");
    expect((await db.query<any>(`SELECT 1 FROM alerts WHERE kind='storage_limit' AND state<>'resolved'`)).rows.length).toBeGreaterThan(0);
    await send("put", "/admin/storage-limits", "admin", body(bal * 1.05)); l = (await get("/chemicals/storage-limits", "admin")).body.find((x: any) => x.hazardTag === tag); expect(l.state).toBe("near");
    await send("put", "/admin/storage-limits", "admin", body(bal * 5)); l = (await get("/chemicals/storage-limits", "admin")).body.find((x: any) => x.hazardTag === tag); expect(l.state).toBe("ok");
    expect((await db.query<any>(`SELECT 1 FROM alerts WHERE kind='storage_limit' AND state<>'resolved'`)).rows.length).toBe(0);
  });
  it("blocks a receipt that would breach an enforced limit but not an advisory one", async () => {
    const a = await chem(); const tag = ["flammable", "oxidiser", "acid", "base", "toxic", "gas", "water_reactive"].find((t) => new RegExp(t.replace("_", "."), "i").test(a.attrs.hazardClass ?? ""))!;
    const bal = (await get(`/assets/${a.id}/work`, "custodian")).body.balance;
    await send("put", "/admin/storage-limits", "admin", { orgUnitId: a.org_unit_id, hazardTag: tag, maxQuantity: bal + 50, unit: "L", enforce: true });
    const over = await chemTx(a.id, "custodian", { type: "receipt", quantity: 100, unit: "L" }); expect(JSON.stringify(over.body)).toMatch(/over the limit/);
    expect((await chemTx(a.id, "custodian", { type: "receipt", quantity: 40, unit: "L" })).ok).toBe(true);
    await send("put", "/admin/storage-limits", "admin", { orgUnitId: a.org_unit_id, hazardTag: tag, maxQuantity: 1, unit: "L", enforce: false });
    expect((await chemTx(a.id, "custodian", { type: "receipt", quantity: 10, unit: "L" })).ok).toBe(true);
    const id = (await get("/chemicals/storage-limits", "admin")).body.find((x: any) => x.hazardTag === tag).id;
    expect((await send("delete", `/admin/storage-limits/${id}`, "admin")).status).toBe(200);
  });
});

describe("OpenAPI description", () => {
  it("is generated from the real routes and marks what an integration may read", async () => {
    const r = await request(app).get("/api/openapi.json"); expect(r.status).toBe(200); expect(r.body.openapi).toMatch(/^3\./);
    expect(r.body.paths["/assets/{id}"].get.parameters[0]).toMatchObject({ name: "id", in: "path" }); expect(r.body.paths["/auth/login"].post.security).toEqual([]);
    expect(r.body.paths["/assets"].get["x-readable-with-api-key-or-oauth"]).toBe(true); expect(r.body.paths["/admin/storage-limits"].put["x-readable-with-api-key-or-oauth"]).toBe(false);
    expect(Object.keys(r.body.paths).length).toBeGreaterThan(150); expect(r.body.paths["/assets"].get.summary).toMatch(/List assets/);
    expect(JSON.stringify(r.body)).not.toMatch(/Cats@2026|jwt\.secret|password_hash/);
    const h = await request(app).get("/api/docs"); expect(h.status).toBe(200); expect(h.text).toContain("/assets/{id}"); expect(h.text).not.toContain("<script");
  });
});

describe("OAuth client credentials", () => {
  let c: any, scope: string;
  it("creates a client for a Global Admin only and shows the secret once", async () => {
    scope = (await db.query<any>(`SELECT id FROM org_units WHERE code='NG'`)).rows[0].id;
    expect((await send("post", "/admin/oauth-clients", "ng.admin", { name: "ERP sync", scopeUnitId: scope })).status).toBe(403);
    const r = await send("post", "/admin/oauth-clients", "admin", { name: "ERP sync", scopeUnitId: scope }); expect(r.status).toBe(201); c = r.body; expect(c.clientSecret.length).toBeGreaterThan(30);
    const list = (await get("/admin/oauth-clients", "admin")).body; expect(list[0].clientId).toBe(c.clientId); expect(JSON.stringify(list)).not.toContain(c.clientSecret);
  });
  it("issues a short-lived token that is read-only and limited to its unit", async () => {
    const t = await request(app).post("/api/oauth/token").type("form").send({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret }); expect(t.status).toBe(200);
    expect(t.body).toMatchObject({ token_type: "Bearer", expires_in: 900 }); expect(t.headers["cache-control"]).toBe("no-store");
    const auth = `Bearer ${t.body.access_token}`;
    const list = await request(app).get("/api/assets").set("Authorization", auth); expect(list.status).toBe(200); expect(list.body.rows.length).toBeGreaterThan(0); expect(list.body.rows.every((a: any) => a.assetNo.startsWith("NG-"))).toBe(true);
    expect((await request(app).post("/api/assets").set("Authorization", auth).send({})).status).toBe(403); expect((await request(app).get("/api/admin/users").set("Authorization", auth)).status).toBe(403);
    const basic = await request(app).post("/api/oauth/token").set("Authorization", "Basic " + Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")).send({ grant_type: "client_credentials" }); expect(basic.status).toBe(200);
  });
  it("rejects wrong secrets and other grants in the standard OAuth shape, and throttles guessing", async () => {
    const bad = await request(app).post("/api/oauth/token").send({ grant_type: "client_credentials", client_id: c.clientId, client_secret: "nope" }); expect(bad.status).toBe(401); expect(bad.body.error).toBe("invalid_client");
    expect((await request(app).post("/api/oauth/token").send({ grant_type: "password", client_id: c.clientId, client_secret: c.clientSecret })).body.error).toBe("unsupported_grant_type");
    for (let i = 0; i < 10; i++) await request(app).post("/api/oauth/token").send({ grant_type: "client_credentials", client_id: c.clientId, client_secret: "x" + i });
    expect((await request(app).post("/api/oauth/token").send({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret })).status).toBe(429);
  });
  it("stops working the moment the client is revoked, even for tokens already issued", async () => {
    const r2 = await send("post", "/admin/oauth-clients", "admin", { name: "Temp", scopeUnitId: scope });
    const t = (await request(app).post("/api/oauth/token").send({ grant_type: "client_credentials", client_id: r2.body.clientId, client_secret: r2.body.clientSecret })).body.access_token;
    expect((await request(app).get("/api/assets").set("Authorization", `Bearer ${t}`)).status).toBe(200);
    expect((await send("delete", `/admin/oauth-clients/${r2.body.id}`, "admin")).status).toBe(200);
    expect((await request(app).get("/api/assets").set("Authorization", `Bearer ${t}`)).status).toBe(401);
    expect((await request(app).post("/api/oauth/token").send({ grant_type: "client_credentials", client_id: r2.body.clientId, client_secret: r2.body.clientSecret })).status).toBe(401);
  });
});
