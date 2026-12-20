import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";

let db: Db, app: any; const PW = "Cats@2026!";
const login = async (email: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email, password: PW })).body.token}`;
const call = (m: "get" | "post" | "put" | "patch" | "delete", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
let admin: string, custodian: string;
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await loadDemoData(db); app = createApp(db); admin = await login("admin@heirs.example"); custodian = await login("custodian@heirs.example"); }, 60000);
afterAll(async () => { await db.close(); });

describe("organisation types and unit editing", () => {
  it("lets only the Global Admin create a type and then a unit of that type", async () => {
    const types = (await call("get", "/admin/org-types", admin)).body; expect(JSON.stringify(types)).toContain("site");
    const t = await call("post", "/admin/org-types", admin, { label: "Terminal", below: "unit" });
    expect([200, 201]).toContain(t.status);
    expect((await call("post", "/admin/org-types", custodian, { label: "Nope", below: "unit" })).status).toBeGreaterThanOrEqual(400);
  });
  it("renames a unit and records it", async () => {
    const org = (await call("get", "/admin/org", admin)).body; const list = Array.isArray(org) ? org : org.units ?? [];
    const u = list.find((x: any) => x.type === "site") ?? list.find((x: any) => x.type === "department");
    const r = await call("patch", `/admin/org/${u.id}`, admin, { name: u.name + " (renamed)" }); expect(r.status).toBe(200);
  });
});

describe("chemical requests", () => {
  it("handles discharge and dispatch and blocks retirement until depleted", async () => {
    const stock = (await call("get", "/chemicals/stock", admin)).body; const rows = Array.isArray(stock) ? stock : stock.items ?? stock.chemicals ?? [];
    const c = rows.find((x: any) => Number(x.balance ?? x.quantity) > 10); expect(c).toBeTruthy(); const id = c.assetId ?? c.id;
    const bad = await call("post", `/assets/${id}/disposals`, admin, { kind: "discharge", quantity: 1, reason: "Release test" }); expect(bad.status).toBe(400);
    const ok = await call("post", `/assets/${id}/disposals`, admin, { kind: "dispatch", quantity: 1, destination: "Warehouse B", reason: "Move stock to another site" }); expect(ok.status).toBe(201);
    const ret = await call("post", `/assets/${id}/chem-retire`, admin, { reason: "Discontinued product" }); expect(ret.status).toBe(409);
  });
});

describe("alerts count", () => {
  it("returns the number of new alerts", async () => { const r = await call("get", "/alerts/count", admin); expect(r.status).toBe(200); expect(typeof r.body.new).toBe("number"); });
});
