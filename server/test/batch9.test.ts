import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { ensurePlatform } from "../src/clients.js";

let db: Db, app: any;
const tok: Record<string, string> = {};
const login = async (e: string) => (tok[e] ??= `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`);
const get = async (p: string, who: string) => request(app).get("/api" + p).set("Authorization", await login(who));
const send = async (m: "post" | "put" | "delete", p: string, who: string, body: any = {}) => (request(app) as any)[m]("/api" + p).set("Authorization", await login(who)).send(body);
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); await ensurePlatform(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });
const unit = async (code: string) => (await db.query<any>(`SELECT id, country_id FROM org_units WHERE code=$1`, [code])).rows[0];

describe("countries and regional settings", () => {
  it("lets only the System Admin create a country, with its own settings", async () => {
    const body = { name: "Kenya", code: "ke", currency: "kes", dateFormat: "DD/MM/YYYY", timezone: "Africa/Nairobi", language: "en" };
    expect((await send("post", "/admin/countries", "ng.admin", body)).status).toBe(403);
    expect((await send("post", "/admin/countries", "admin", body)).status).toBe(403); // a client's own Global Admin cannot add countries
    const sys = (await request(app).post("/api/auth/login").send({ email: "system@rootsdx.example", password: DEMO_PASSWORD })).body.token;
    const client = (await db.query<any>(`SELECT id FROM clients LIMIT 1`)).rows[0].id;
    const inside = `Bearer ${(await request(app).post("/api/system/portal").set("Authorization", `Bearer ${sys}`).send({ clientId: client })).body.token}`;
    const s2 = (m: "post" | "get", p: string, b: any = {}) => (request(app) as any)[m]("/api" + p).set("Authorization", inside).send(b);
    expect((await s2("post", "/admin/countries", { ...body, code: "K" })).status).toBe(400);
    expect((await s2("post", "/admin/countries", { ...body, timezone: "Mars/Base" })).status).toBe(400);
    const r = await s2("post", "/admin/countries", body); expect(r.status).toBe(201);
    expect((await s2("post", "/admin/countries", body)).status).toBe(409);
    const ke = (await get("/admin/countries", "admin")).body.find((c: any) => c.code === "KE");
    expect(ke).toMatchObject({ currency: "KES", dateFormat: "DD/MM/YYYY", timezone: "Africa/Nairobi" });
    expect((await db.query<any>(`SELECT country_id=id AS self FROM org_units WHERE id=$1`, [r.body.id])).rows[0].self).toBe(true);
  });
  it("keeps a country admin to their own country", async () => {
    const ng = await unit("NG"), gh = await unit("GH");
    expect((await send("put", `/admin/countries/${ng.id}/settings`, "ng.admin", { currency: "NGN", dateFormat: "YYYY-MM-DD", timezone: "Africa/Lagos", language: "en" })).status).toBe(200);
    expect((await send("put", `/admin/countries/${gh.id}/settings`, "ng.admin", { currency: "GHS", timezone: "Africa/Accra" })).status).toBe(403);
    expect((await get("/me", "ng.admin")).body.regional).toMatchObject({ dateFormat: "YYYY-MM-DD", currency: "NGN" });
    expect((await get("/me", "gh.admin")).body.regional.currency).toBe("GHS");
    expect((await get("/admin/countries", "ng.admin")).body.map((c: any) => c.code)).toEqual(["NG"]);
  });
});

describe("country category overlays", () => {
  it("adds fields and obligations for one country only", async () => {
    const ng = await unit("NG"), gh = await unit("GH");
    const ov = { extraFields: [{ key: "nesrea", label: "NESREA permit no.", type: "text", required: true }], extraObligations: [{ name: "NESREA permit", mandatory: true, drivesExpiry: false, graceDays: 7 }] };
    expect((await send("put", `/admin/countries/${ng.id}/overlays/device`, "gh.admin", ov)).status).toBe(403);
    expect((await send("put", `/admin/countries/${ng.id}/overlays/device`, "ng.admin", { extraFields: [{ key: "serialNumber", label: "Dup", type: "text" }] })).status).toBe(400);
    expect((await send("put", `/admin/countries/${ng.id}/overlays/device`, "ng.admin", ov)).status).toBe(200);
    expect((await get(`/admin/countries/${ng.id}/overlays`, "ng.admin")).body[0].categoryId).toBe("device");
    expect((await get("/category-overlays", "ng.admin")).body.length).toBe(1); expect((await get("/category-overlays", "gh.admin")).body.length).toBe(0);
    const site = (await db.query<any>(`SELECT id FROM org_units WHERE type='site' AND country_id=$1 LIMIT 1`, [ng.id])).rows[0];
    const ghSite = (await db.query<any>(`SELECT id FROM org_units WHERE type='site' AND country_id=$1 LIMIT 1`, [gh.id])).rows[0];
    const mk = (who: string, unitId: string, n: string) => send("post", "/assets", who, { name: n, category: "device", orgUnitId: unitId, risk: "low", attrs: { serialNumber: n }, submit: false });
    const a = await mk("admin", site.id, "OV-NG-1"); expect(a.status).toBe(201);
    expect((await db.query<any>(`SELECT name FROM obligations WHERE asset_id=$1`, [a.body.id])).rows.map((r: any) => r.name)).toContain("NESREA permit");
    const b = await mk("admin", ghSite.id, "OV-GH-1"); expect(b.status).toBe(201);
    expect((await db.query<any>(`SELECT name FROM obligations WHERE asset_id=$1`, [b.body.id])).rows.map((r: any) => r.name)).not.toContain("NESREA permit");
    // the extra required field blocks submit in Nigeria only
    const sub = await send("post", "/assets", "admin", { name: "OV-NG-2", category: "device", orgUnitId: site.id, risk: "low", ownerId: a.body.ownerId ?? null, attrs: { serialNumber: "OV-NG-2" }, submit: true });
    expect(JSON.stringify(sub.body)).toMatch(/NESREA|owner|Owner/i); expect(sub.status).toBe(400);
    expect((await send("delete", `/admin/countries/${ng.id}/overlays/device`, "ng.admin")).status).toBe(200);
    expect((await get("/category-overlays", "ng.admin")).body.length).toBe(0);
  });
});

describe("bulk import of hierarchy", () => {
  const csv = (rows: string[]) => Buffer.from(["parent_code,type,name,code", ...rows].join("\n"));
  const up = async (who: string, rows: string[], mode = "commit", policy = "all_or_nothing") => request(app).post(`/api/import/org?mode=${mode}&policy=${policy}`).set("Authorization", await login(who)).set("Content-Type", "text/csv").set("X-File-Name", "org.csv").send(csv(rows));
  it("creates nested units, reports bad rows and respects scope", async () => {
    const v = await up("ng.admin", ["NG,state,Kano,NG-KN", "NG-KN,site,Kano Depot,NG-KN-D1"], "validate"); expect(v.status).toBe(200); expect(v.body.ok).toBe(2);
    expect((await unit("NG-KN"))).toBeUndefined();
    const bad = await up("ng.admin", ["NG,state,Kaduna,NG-KD", "NOPE,site,X,NG-X", "GH,state,Ashanti,GH-AS", "NG,country,Rogue,RG"], "commit", "all_or_nothing");
    expect(bad.body.status).toBe("rejected"); expect(bad.body.results.filter((r: any) => r.status === "error").length).toBe(3); expect(await unit("NG-KD")).toBeUndefined();
    const ok = await up("ng.admin", ["NG,state,Kano,NG-KN", "NG-KN,site,Kano Depot,NG-KN-D1", "NG,state,Kaduna,NG-KD"], "commit"); expect(ok.body.status).toBe("imported");
    const depot = await unit("NG-KN-D1"); expect(depot).toBeTruthy(); expect(depot.country_id).toBe((await unit("NG")).id);
    expect((await up("custodian", ["NG,state,Z,NG-Z"], "commit")).status).toBe(403);
    expect((await get("/import/template/org?format=csv", "ng.admin")).status).toBe(200);
  });
});

describe("saved views", () => {
  it("stores filters, sort and columns per person, with optional sharing", async () => {
    const cfg = { filters: { risk: "high", status: "active" }, sort: "name", dir: "asc", columns: ["assetNo", "name", "risk"] };
    expect((await send("post", "/views", "custodian", { name: "x", config: cfg })).status).toBe(400);
    const a = await send("post", "/views", "custodian", { name: "My high risk", config: cfg }); expect(a.status).toBe(201);
    const again = await send("post", "/views", "custodian", { name: "My high risk", config: { ...cfg, sort: "risk" } }); expect(again.body.id).toBe(a.body.id);
    expect((await send("post", "/views", "custodian", { name: "Bad", config: { columns: ["a;drop"] } })).status).toBe(400);
    expect((await get("/views", "hse")).body.length).toBe(0);
    await send("post", "/views", "custodian", { name: "Shared", config: cfg, shared: true });
    const seen = (await get("/views", "hse")).body; expect(seen.map((v: any) => v.name)).toEqual(["Shared"]); expect(seen[0].mine).toBe(false);
    expect((await send("delete", `/views/${a.body.id}`, "hse")).status).toBe(404);
    expect((await send("delete", `/views/${a.body.id}`, "custodian")).status).toBe(200);
    expect((await get("/views", "custodian")).body.find((v: any) => v.id === a.body.id)).toBeUndefined();
  });
});
