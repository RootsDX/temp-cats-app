import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";

let db: Db, app: any; const PW = "Cats@2026!";
const login = async (email: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email, password: PW })).body.token}`;
const call = (m: "get" | "post" | "put" | "patch" | "delete", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
let admin: string, sys: string;
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await loadDemoData(db); app = createApp(db); admin = await login("admin@heirs.example"); sys = await login("system@rootsdx.example"); }, 90000);
afterAll(async () => { await db.close(); });

describe("batch 26", () => {
  it("assistant answers about one record by number and by name", async () => {
    const a = (await call("get", "/assets?pageSize=3&q=pump", admin)).body.rows[0];
    const byNo = (await call("post", "/assistant/chat", admin, { message: `Tell me about ${a.assetNo}` })).body;
    expect(byNo.source).toBe("data"); expect(byNo.text).toContain(a.assetNo); expect(byNo.links[0].to).toBe(`/assets/${a.id}`);
    const byName = (await call("post", "/assistant/chat", admin, { message: `Who is the custodian of ${a.name}?` })).body;
    expect(byName.text).toMatch(/Custodian|matches/);
  });
  it("assistant does not reveal records outside the person's scope", async () => {
    const tol = await login("admin@tolaram.example"); const a = (await call("get", "/assets?pageSize=1", admin)).body.rows[0];
    const r = (await call("post", "/assistant/chat", tol, { message: `Tell me about ${a.assetNo}` })).body;
    expect(JSON.stringify(r)).not.toContain(a.name);
  });
  it("the assistant index updates itself after a record is created", async () => {
    const before = (await call("get", "/assistant/status", admin)).body; const src = (await call("get", "/assets?pageSize=1", admin)).body.rows[0];
    const full = (await call("get", `/assets/${src.id}`, admin)).body;
    await sleep(50);
    const made = await call("post", "/assets", admin, { name: "Batch26 probe pump", category: full.category, orgUnitId: full.orgUnitId, attrs: { ...(full.attrs ?? {}), serialNumber: "B26-" + Date.now() } });
    expect(made.status).toBe(201);
    let after = before; for (let i = 0; i < 20 && after.refreshedAt === before.refreshedAt; i++) { await sleep(150); after = (await call("get", "/assistant/status", admin)).body; }
    expect(after.refreshedAt).not.toBe(before.refreshedAt);
    const hit = (await call("post", "/assistant/chat", admin, { message: "Tell me about Batch26 probe pump" })).body; expect(hit.text).toContain("Batch26 probe pump");
  });
  it("only the System Admin can replace the platform identity, and everyone can read it", async () => {
    expect((await request(app).get("/api/platform-brand")).body.name).toBe("RootsDX Consulting");
    expect((await call("patch", "/system/platform-brand", admin, { name: "Hack" })).status).toBe(403);
    const up = (u: string, t: string) => (request(app) as any).put("/api" + u).set("Authorization", t).set("X-File-Name", "logo.png").set("Content-Type", "application/octet-stream").send(PNG);
    expect((await up("/system/platform-brand/logo", admin)).status).toBe(403);
    { const r = await up("/system/platform-brand/logo", sys); if (r.status !== 200) console.log(JSON.stringify(r.body)); expect(r.status).toBe(200); }
    expect((await call("patch", "/system/platform-brand", sys, { name: "Acme Digital", url: "https://acme.example/" })).body.name).toBe("Acme Digital");
    const pub = (await request(app).get("/api/platform-brand")).body; expect(pub.hasLogo).toBe(true); expect(pub.name).toBe("Acme Digital");
    const img = await request(app).get("/api/platform-brand/logo"); expect(img.status).toBe(200); expect(img.headers["content-type"]).toContain("image/png");
    expect((await call("patch", "/system/platform-brand", sys, { url: "http://insecure.example" })).status).toBe(400);
    expect((await up("/system/platform-brand/badge-side", admin)).status).toBe(403);
    expect((await up("/system/platform-brand/badge-side", sys)).status).toBe(200);
    const off = (await call("patch", "/system/platform-brand", sys, { side: { enabled: false, text: "Built by" }, footer: { enabled: false } })).body;
    expect(off.side).toMatchObject({ enabled: false, text: "Built by", hasLogo: true }); expect(off.footer.enabled).toBe(false);
    expect((await request(app).get("/api/platform-brand/badge/side")).status).toBe(200);
    await call("delete", "/system/platform-brand/side", sys); await call("patch", "/system/platform-brand", sys, { side: { enabled: true, text: "Powered by" }, footer: { enabled: true } });
    expect((await request(app).get("/api/platform-brand")).body.side).toMatchObject({ enabled: true, hasLogo: false });
    await call("delete", "/system/platform-brand/logo", sys); await call("patch", "/system/platform-brand", sys, { name: "RootsDX Consulting", url: "https://www.rootsdx.africa/" });
    expect((await request(app).get("/api/platform-brand")).body.hasLogo).toBe(false);
  });
  it("only the System Admin, inside a client, can switch off or edit that client's Powered by badge", async () => {
    const heirs = (await call("get", "/system/clients", sys)).body.find((c: any) => /heirs/i.test(c.name)); const inside = `Bearer ${(await call("post", "/system/portal", sys, { clientId: heirs.id })).body.token}`;
    expect((await call("patch", "/admin/branding", admin, { badge: { enabled: false } })).status).toBe(403);
    const r = await call("patch", "/admin/branding", inside, { badge: { enabled: false, text: "Built with" } }); expect(r.status).toBe(200);
    const up = (await (request(app) as any).put("/api/admin/branding/badge").set("Authorization", inside).set("X-File-Name", "b.png").set("Content-Type", "application/octet-stream").send(PNG)); expect(up.status).toBe(200);
    expect((await call("get", "/admin/branding", inside)).body.badge).toMatchObject({ enabled: false, text: "Built with" });
    expect((await call("delete", "/admin/branding/badge", inside)).status).toBe(200);
    await call("patch", "/admin/branding", inside, { badge: { enabled: true, text: null } });
    expect((await call("get", "/admin/branding", inside)).body.badge).toMatchObject({ enabled: true, text: null, logoFileId: null });
  });
  it("a non-admin cannot read or change the assistant language-model key", async () => {
    const cust = await login("custodian@heirs.example");
    expect((await call("put", "/admin/assistant/llm", cust, { provider: "openai", model: "gpt-4o-mini", apiKey: "sk-abcdefghijklmnop" })).status).toBe(403);
    expect((await call("get", "/admin/assistant/llm", cust)).status).toBe(403);
  });
});
