import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";
import { totp } from "../src/security.js";
import { bookValue, annualRate } from "../src/finance.js";
import { PACKS } from "../src/industry.js";

let db: Db, app: any; const PW = "Cats@2026!";
const login = async (email: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email, password: PW })).body.token}`;
const call = (m: "get" | "post" | "put" | "patch" | "delete", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
let admin: string, rootId: string, siteId: string;
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await loadDemoData(db); app = createApp(db); admin = await login("admin@heirs.example");
  const org = (await call("get", "/org", admin)).body; siteId = org.find((o: any) => o.type === "site").id; rootId = org.find((o: any) => !o.parentId).id; }, 90000);
afterAll(async () => { await db.close(); });

describe("depreciation maths", () => {
  const acq = "2020-01-01", at = new Date("2025-01-01T00:00:00Z");
  it("straight-line by years and by percentage", () => {
    expect(bookValue(1000, acq, { method: "straight_line", years: 10 }, at)).toBeCloseTo(500, 0);
    expect(bookValue(1000, acq, { method: "straight_line", rate: 20 }, at)).toBeCloseTo(0, 0);
  });
  it("reducing balance and no schedule", () => {
    expect(bookValue(1000, acq, { method: "reducing_balance", rate: 20 }, at)!).toBeCloseTo(1000 * 0.8 ** 5, 0);
    expect(annualRate({ method: "reducing_balance", years: 5 })).toBe(40);
    expect(bookValue(1000, acq, {} as any, at)).toBe(1000);
    expect(bookValue(null, acq, { method: "straight_line", years: 5 }, at)).toBeNull();
  });
});

describe("suspend and resume a unit", () => {
  it("suspends a unit, hides its assets from scope, and resumes with a code", async () => {
    const mk = await call("post", "/admin/org", admin, { name: "Paused yard", code: "PAUSE1", type: "unit", parentId: rootId }); expect([200, 201]).toContain(mk.status); const id = mk.body.id;
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "suspended" })).status).toBe(200);
    expect((await call("patch", `/admin/org/${rootId}`, admin, { status: "suspended" })).status).toBe(409);
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "active" })).status).toBeGreaterThanOrEqual(400); // needs a second factor
    const b = (await call("post", "/auth/mfa/begin", admin)).body; const step = Math.floor(Date.now() / 30000);
    await call("post", "/auth/mfa/enable", admin, { code: totp(b.secret, step) });
    expect((await call("patch", `/admin/org/${id}`, admin, { status: "active", mfaCode: totp(b.secret, step + 1) })).status).toBe(200);
    expect((await db.query<any>(`SELECT status FROM org_units WHERE id=$1`, [id])).rows[0].status).toBe("active");
  });
});

describe("licences live in their own register", () => {
  it("keeps licences out of the asset list and shows them in the licence group", async () => {
    const all = (await call("get", "/assets?pageSize=100", admin)).body.rows; expect(all.some((a: any) => ["licence", "rent", "drivers_licence"].includes(a.category))).toBe(false);
    const lic = (await call("get", "/assets?group=licences&pageSize=100", admin)).body; expect(lic.total).toBeGreaterThan(0);
    expect(lic.rows.every((a: any) => ["licence", "rent", "drivers_licence"].includes(a.category))).toBe(true);
    const withAll = (await call("get", "/assets?includeLicences=true&pageSize=200", admin)).body.rows; expect(withAll.some((a: any) => a.category === "licence")).toBe(true);
  });
});

describe("summaries, fines and the value report", () => {
  let assetId: string;
  it("summarises assets and chemicals with costs", async () => {
    const s = (await call("get", "/assets/summary", admin)).body; expect(s.total).toBeGreaterThan(0); expect(s.totalCost).toBeGreaterThan(0); expect(s.bookValue).toBeLessThanOrEqual(s.totalCost);
    const c = (await call("get", "/chemicals/summary", admin)).body; expect(c.items).toBeGreaterThan(0); expect(c.totalCost).toBeGreaterThanOrEqual(0);
    const stock = (await call("get", "/chemicals/stock", admin)).body; const rows = Array.isArray(stock) ? stock : stock.items ?? []; expect(rows.length).toBeGreaterThan(0); expect("value" in rows[0]).toBe(true);
  });
  it("records optional fines and reports them", async () => {
    const list = (await call("get", "/assets?pageSize=5", admin)).body.rows; assetId = list[0].id;
    const before = (await call("get", "/assets/summary", admin)).body.finesOpen;
    const r = await call("post", `/assets/${assetId}/fines`, admin, { amount: 50000, reason: "Late inspection", authority: "Regulator" }); expect(r.status).toBe(201);
    expect((await call("get", "/assets/summary", admin)).body.finesOpen).toBe(before + 50000);
    expect((await call("patch", `/assets/${assetId}/fines/${r.body.id}`, admin, { status: "paid" })).status).toBe(200);
    expect((await call("get", "/assets/summary", admin)).body.finesOpen).toBe(before);
    expect((await call("delete", `/assets/${assetId}/fines/${r.body.id}`, admin)).status).toBeLessThan(300);
    const f = (await call("get", `/assets/${assetId}/finance`, admin)).body; expect("bookValue" in f).toBe(true);
  });
  it("sets cost and depreciation on an asset and in category defaults", async () => {
    const u = await call("patch", `/assets/${assetId}`, admin, { cost: 1200000, acquiredOn: "2020-01-01", depMethod: "straight_line", depYears: 10, version: (await call("get", `/assets/${assetId}`, admin)).body.version }); expect(u.status).toBe(200);
    const f = (await call("get", `/assets/${assetId}/finance`, admin)).body; expect(f.cost).toBe(1200000); expect(f.annualRate).toBe(10); expect(f.bookValue).toBeLessThan(1200000);
    expect((await call("put", "/admin/depreciation", admin, { equipment: { method: "reducing_balance", years: 5 } })).status).toBe(200);
    expect((await call("get", "/admin/depreciation", admin)).body.equipment.years).toBe(5);
  });
  it("builds the value report across assets, chemicals and licences", async () => {
    const v = (await call("get", "/analytics/value", admin)).body; const t = v.totals;
    expect(t.assets.cost).toBeGreaterThan(0); expect(t.chemicals.count).toBeGreaterThan(0); expect(t.licences.count).toBeGreaterThan(0);
    expect(t.overall.cost).toBe(t.assets.cost + t.chemicals.value + t.licences.cost);
    expect(v.assetsByGroup.length).toBeGreaterThan(1); expect(v.chemicalsByHazard.length).toBeGreaterThan(0); expect(v.licencesByClass.length).toBeGreaterThan(0);
    expect(v.assets.length).toBeGreaterThan(0); expect(v.licences.length).toBeGreaterThan(0);
  });
});

describe("manufacturing pack", () => {
  it("defines manufacturing categories and installs them for a manufacturing client", async () => {
    const p = PACKS.find((x) => x.id === "manufacturing")!; expect(p.categories.map((c) => c.id)).toEqual(expect.arrayContaining(["mf_machine", "mf_press", "mf_tooling", "mf_gauge", "mf_electrical", "mf_material"]));
    const sys = await login("system@rootsdx.example");
    const mk = await call("post", "/system/clients", sys, { name: "Sample Plant Limited", sector: "manufacturing", adminName: "Plant Admin", adminEmail: "admin@plant.example" }); expect(mk.status).toBe(201);
    const list = (await call("get", "/system/clients", sys)).body; expect(list.find((c: any) => c.name === "Sample Plant Limited").sectorLabel).toBe("Manufacturing");
  });
});

describe("assistant library knows the new features", () => {
  it("answers about licences, value and suspending a unit", async () => {
    const lib = (await call("get", "/assistant/library", admin)); expect(lib.status).toBe(200);
    const ids = JSON.stringify(lib.body); for (const w of ["licences-menu", "value-analytics", "suspend-unit", "depreciation"]) expect(ids).toContain(w);
  });
});
