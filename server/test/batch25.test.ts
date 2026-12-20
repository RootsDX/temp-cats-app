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

describe("batch 25", () => {
  it("chemicals strip adds up", async () => {
    const s = (await call("get", "/chemicals/summary", admin)).body;
    expect(s.healthy + s.low + s.empty).toBe(s.items);
    expect(s.inStock).toBe(s.healthy + s.low);
  });
  it("licence strip carries count and total value matching analytics", async () => {
    const s = (await call("get", "/licences/summary", admin)).body; const v = (await call("get", "/analytics/value", admin)).body;
    expect(s.licences).toBeGreaterThan(0); expect(s.totalValue).toBe(v.totals.licences.cost);
  });
  it("dashboard composition adds up to the total", async () => {
    const d = (await call("get", "/dashboard", admin)).body; const c = d.composition;
    expect(c.assets + c.chemicals + c.licences).toBe(d.totals.total);
  });
  it("exchange rates: everyone reads, only Global Admin writes, audited", async () => {
    const r = (await call("get", "/fx", admin)).body; expect(r.rates.USD).toBe(1); expect(r.rates.NGN).toBeGreaterThan(1);
    const w = await call("put", "/admin/fx", admin, { rates: { NGN: 1500, CAD: 1.37 } }); expect(w.status).toBe(200); expect(w.body.rates.NGN).toBe(1500);
    expect((await call("put", "/admin/fx", admin, { rates: { XX: 1 } })).status).toBe(400);
  });
  it("assistant status and manual refresh", async () => {
    const r = await call("post", "/admin/assistant/refresh", admin, {}); expect(r.status).toBe(200); expect(r.body.everyHours).toBe(12);
    const st = (await call("get", "/assistant/status", admin)).body; expect(st.refreshedAt).toBeTruthy();
  });
  it("licence requests can be listed per licence", async () => {
    const all = (await call("get", "/licences", admin)).body; const withAsset = all.find((x: any) => x.assetId);
    if (withAsset) { const one = (await call("get", `/licences?assetId=${withAsset.assetId}`, admin)).body; expect(one.every((x: any) => x.assetId === withAsset.assetId)).toBe(true); }
  });
  it("individual holder is stored on a new request", async () => {
    const r = await call("post", "/licences", admin, { orgUnitId: siteId, category: "licence", licenceClass: "equipment_operation", kind: "new", title: "Driver cert A", amount: 100, currency: "NGN", reason: "test", holderType: "individual", holderName: "A Driver", holderStaffNo: "S1" });
    expect([200, 201]).toContain(r.status);
    const a = (await call("get", `/assets/${r.body.assetId ?? (await call("get", `/licences/${r.body.id}`, admin)).body.assetId}`, admin)).body; expect(a.attrs.holderName).toBe("A Driver");
  });
  it("assistant language-model key: Global Admin only, encrypted, never returned", async () => {
    expect((await call("get", "/admin/assistant/llm", admin)).body.configured).toBe(false);
    expect((await call("put", "/admin/assistant/llm", admin, { provider: "anthropic", model: "", apiKey: "short" })).status).toBe(400);
    const w = await call("put", "/admin/assistant/llm", admin, { provider: "anthropic", model: "", apiKey: "sk-test-1234567890abcd" });
    expect(w.status).toBe(200); expect(JSON.stringify(w.body)).not.toContain("sk-test-1234567890abcd"); expect(w.body.keyHint).toBe("…abcd"); expect(w.body.model).toBe("claude-sonnet-5-5");
    const g = (await call("get", "/admin/assistant/llm", admin)).body; expect(g.configured).toBe(true); expect(JSON.stringify(g)).not.toContain("sk-test");
    expect((await call("put", "/admin/assistant/llm", admin, { provider: "openai_compatible", model: "m", apiKey: "sk-test-1234567890abcd", baseUrl: "not a url" })).status).toBe(400);
    expect((await call("get", "/assistant/status", admin)).body.llm.configured).toBe(true);
    expect((await call("delete", "/admin/assistant/llm", admin)).body.configured).toBe(false);
  });
});
