import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import http from "node:http";

let db: Db, app: any;
const login = async (e: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`;
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });

describe("analytics", () => {
  it("returns the full picture for an administrator and agrees with the register", async () => {
    const r = await request(app).get("/api/analytics").set("Authorization", await login("admin")); expect(r.status).toBe(200);
    const total = (await db.query<any>(`SELECT count(*)::int AS n FROM assets`)).rows[0].n;
    expect(r.body.kpi.total).toBe(total); expect(r.body.byLifecycle.reduce((s: number, x: any) => s + x.n, 0)).toBe(total);
    expect(r.body.trends.months).toHaveLength(12); expect(r.body.trends.registered).toHaveLength(12);
    for (const k of ["byCompliance", "byRisk", "byCategory", "byUnit", "matrix", "expiry", "ageBands", "alertsNow", "workOrders", "attention", "categories"]) expect(Array.isArray(r.body[k])).toBe(true);
    expect(r.body.ageBands).toHaveLength(5);
  });
  it("is limited to the person's own units and honours filters", async () => {
    const all = (await request(app).get("/api/analytics").set("Authorization", await login("admin"))).body.kpi.total;
    const mine = await request(app).get("/api/analytics").set("Authorization", await login("custodian")); expect(mine.status).toBe(200); expect(mine.body.kpi.total).toBeLessThan(all);
    const crit = await request(app).get("/api/analytics?risk=critical&months=6").set("Authorization", await login("admin")); expect(crit.body.byRisk.every((x: any) => x.key === "critical")).toBe(true); expect(crit.body.trends.months).toHaveLength(6);
    const junk = await request(app).get("/api/analytics?risk=x'%3B--&unitId=nope").set("Authorization", await login("admin")); expect(junk.status).toBe(200);
    expect((await request(app).get("/api/analytics")).status).toBe(401);
  });
});

describe("Oracle Fusion connector", () => {
  let srv: http.Server; const hits: string[] = [];
  const assets = Array.from({ length: 7 }, (_, i) => ({ AssetNumber: `FA-${1000 + i}`, Description: `Pump ${i}`, Location: i === 6 ? "Unknown" : "Lagos Depot", Cost: 100 }));
  const workers = [{ PersonNumber: "9001", DisplayName: "Ada Fusion", WorkEmail: "ada.fusion@heirs.example", Dept: "Ops" }, { PersonNumber: "9002", DisplayName: "No Email", WorkEmail: null }, { PersonNumber: "9003", DisplayName: "Existing", WorkEmail: "admin@heirs.example" }];
  beforeAll(async () => {
    srv = http.createServer((req, res) => {
      hits.push(req.url!); const u = new URL(req.url!, "http://x");
      if (req.headers.authorization !== "Basic " + Buffer.from("integ:secret").toString("base64")) { res.statusCode = 401; return res.end(); }
      const src = u.pathname.endsWith("/installedBaseAssets") ? assets : u.pathname.endsWith("/publicWorkers") ? workers : null; if (!src) { res.statusCode = 404; return res.end(); }
      const limit = Number(u.searchParams.get("limit")), off = Number(u.searchParams.get("offset")); res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ items: src.slice(off, off + limit), count: Math.min(limit, src.length - off), hasMore: off + limit < src.length, limit, offset: off }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    Object.assign(process.env, { FUSION_BASE_URL: `http://127.0.0.1:${(srv.address() as any).port}`, FUSION_USER: "integ", FUSION_PASSWORD: "secret" });
  });
  afterAll(() => { srv.close(); for (const k of ["FUSION_BASE_URL", "FUSION_USER", "FUSION_PASSWORD"]) delete process.env[k]; });
  const mapping = { assets: { name: ["Description"], location: "Location", unit: { field: "Location", map: { "Lagos Depot": "LOS-DEP" } }, category: { default: "equipment" }, risk: { default: "high" } }, users: { unit: { default: "LOS-DEP" }, role: { default: "custodian" } } };

  it("is for global administrators only", async () => {
    expect((await request(app).get("/api/admin/fusion").set("Authorization", await login("custodian"))).status).toBe(403);
    const r = await request(app).get("/api/admin/fusion").set("Authorization", await login("admin")); expect(r.status).toBe(200); expect(r.body.connected).toBe(true); expect(JSON.stringify(r.body)).not.toContain("secret");
  });
  it("rejects a resource path that points elsewhere", async () => {
    const h = await login("admin"); expect((await request(app).put("/api/admin/fusion/mapping").set("Authorization", h).send({ assets: { resource: "https://evil.example/x" } })).status).toBe(400);
    expect((await request(app).put("/api/admin/fusion/mapping").set("Authorization", h).send(mapping)).status).toBe(200);
  });
  it("previews the first page and shows the field names Fusion returns", async () => {
    const r = await request(app).post("/api/admin/fusion/preview").set("Authorization", await login("admin")).send({ kind: "assets" }); expect(r.status).toBe(200);
    expect(r.body.fieldsSeen).toContain("AssetNumber"); expect(r.body.sampleMapped).toHaveLength(5); expect(r.body.sampleMapped[0].unit_code).toBe("LOS-DEP");
  });
  it("pulls every page, imports new assets as drafts, and skips ones it already has", async () => {
    const h = await login("admin"); const before = (await db.query<any>(`SELECT count(*)::int AS n FROM assets`)).rows[0].n;
    const s = await request(app).post("/api/admin/fusion/sync").set("Authorization", h).send({ kind: "assets" }); expect(s.status).toBe(200);
    expect(s.body.fetched).toBe(7); expect(s.body.imported).toBe(6); expect(s.body.failed).toBe(1); expect(s.body.errors[0].message).toMatch(/unit/i); // the unmapped location is reported, not guessed
    const rows = (await db.query<any>(`SELECT lifecycle, attrs FROM assets WHERE attrs->>'erpSystem'='oracle_fusion'`)).rows; expect(rows).toHaveLength(6); expect(rows.every((x: any) => x.lifecycle === "draft")).toBe(true); expect(rows[0].attrs.erpRef).toMatch(/^FA-/);
    expect((await db.query<any>(`SELECT count(*)::int AS n FROM assets`)).rows[0].n).toBe(before + 6);
    const again = (await request(app).post("/api/admin/fusion/sync").set("Authorization", h).send({ kind: "assets" })).body; expect(again.alreadyInCats).toBe(6); expect(again.imported).toBe(0);
    expect((await request(app).get("/api/admin/fusion").set("Authorization", h)).body.last.assets.fetched).toBe(7);
    expect(hits.some((x) => x.includes("onlyData=true") && x.includes("offset=200") === false)).toBe(true);
  });
  it("imports new workers without passwords, skips people with no email or an existing account", async () => {
    const s = await request(app).post("/api/admin/fusion/sync").set("Authorization", await login("admin")).send({ kind: "users" }); expect(s.status).toBe(200);
    expect(s.body.withoutId).toBe(1); expect(s.body.alreadyInCats).toBe(1); expect(s.body.imported).toBe(1);
    const u = (await db.query<any>(`SELECT must_change_password FROM users WHERE email='ada.fusion@heirs.example'`)).rows[0]; expect(u.must_change_password).toBe(true);
    expect((await db.query<any>(`SELECT 1 FROM auth_tokens t JOIN users x ON x.id=t.user_id WHERE x.email='ada.fusion@heirs.example'`)).rows).toHaveLength(1); // set-password link issued
  });
  it("explains a refused login and a wrong resource", async () => {
    process.env.FUSION_PASSWORD = "wrong"; const h = await login("admin");
    const a = await request(app).post("/api/admin/fusion/preview").set("Authorization", h).send({ kind: "assets" }); expect(a.status).toBe(502); expect(a.body.error.message).toMatch(/refused/);
    process.env.FUSION_PASSWORD = "secret";
    await request(app).put("/api/admin/fusion/mapping").set("Authorization", h).send({ assets: { resource: "fscmRestApi/resources/11.13.18.05/nothing" } });
    const b = await request(app).post("/api/admin/fusion/preview").set("Authorization", h).send({ kind: "assets" }); expect(b.status).toBe(502); expect(b.body.error.message).toMatch(/no resource/);
  });
});
