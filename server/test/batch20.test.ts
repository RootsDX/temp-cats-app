import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";

let db: Db, app: any; const PW = "Cats@2026!";
const login = async (email: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email, password: PW })).body.token}`;
const call = (m: "get" | "post" | "put" | "patch", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
let sys: string, heirs: any, admin: string, custodian: string;
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await loadDemoData(db); app = createApp(db); sys = await login("system@rootsdx.example"); heirs = (await call("get", "/system/clients", sys)).body[0]; admin = await login("admin@heirs.example"); custodian = await login("custodian@heirs.example"); }, 60000);
afterAll(async () => { await db.close(); });
const ask = async (t: string, message: string) => (await call("post", "/assistant/chat", t, { message }));

describe("CATS Assistant", () => {
  it("is on for the sample client, and the System Admin controls it per client", async () => {
    expect(heirs.assistantEnabled).toBe(true); expect((await call("get", "/me", admin)).body.assistant).toBe(true);
    expect((await call("put", `/system/clients/${heirs.id}/assistant`, admin, { enabled: false })).status).toBe(403);
    expect((await call("put", `/system/clients/${heirs.id}/assistant`, sys, { enabled: false })).status).toBe(200);
    expect((await ask(admin, "hello")).status).toBe(403); expect((await call("get", "/assistant/status", admin)).body.enabled).toBe(false);
    expect((await call("put", `/system/clients/${heirs.id}/assistant`, sys, { enabled: true })).status).toBe(200);
    expect((await ask(admin, "hello")).status).toBe(200);
    const z = (await call("post", "/system/clients", sys, { name: "Zenith Foods", sector: "fmcg", adminName: "Zed", adminEmail: "zed@zenith.example" })).body;
    expect((await call("get", "/system/clients", sys)).body.find((c: any) => c.id === z.id).assistantEnabled).toBe(false); // off until the System Admin activates it
  });
  it("a Global Admin can ask about anything in the client; an operations user only about operations", async () => {
    const a = await ask(admin, "How do I add a user?"); expect(a.status).toBe(200); expect(a.body.text).toMatch(/Users and roles/); expect(a.body.blocked).toBeFalsy();
    const c = await ask(custodian, "How do I add a user?"); expect(c.body.blocked).toBe(true); expect(c.body.text).toMatch(/not part of your role/);
    expect((await ask(custodian, "how many users have access")).body.blocked).toBe(true);
    expect((await ask(custodian, "How do I register an asset?")).body.text).toMatch(/Register an asset/);
    expect((await ask(admin, "show me the audit log history")).body.text).toMatch(/audit log/i);
    expect((await ask(custodian, "show me the audit log history")).body.blocked).toBe(true);
    const lib = (await call("get", "/assistant/library", custodian)).body; expect(lib.domains.map((d: any) => d.id)).not.toContain("admin"); expect((await call("get", "/assistant/library", admin)).body.domains.map((d: any) => d.id)).toContain("admin");
  });
  it("answers live questions from the person's own scope only", async () => {
    const t = await ask(admin, "How many assets do we have?"); expect(t.body.source).toBe("data");
    const n = +/There (?:is|are) (\d+)/.exec(t.body.text)![1]; expect(n).toBeGreaterThan(200);
    expect((await ask(admin, "which assets are expiring in 60 days")).body.source).toBe("data");
    expect((await ask(admin, "what maintenance is overdue")).body.text).toMatch(/work order/);
    expect((await ask(admin, "what can I do with my role")).body.text).toMatch(/Global Company Admin/);
    const small = await ask(custodian, "how many assets do we have"); const m = +/There (?:is|are) (\d+)/.exec(small.body.text)![1]; expect(m).toBeLessThan(n);
  });
  it("greets, handles unknown questions and rejects empty or oversized input", async () => {
    expect((await ask(admin, "hi")).body.text).toMatch(/Hello/);
    expect((await ask(admin, "zzzz qqqq")).body.text).toMatch(/could not find/);
    expect((await ask(admin, "")).status).toBe(400); expect((await ask(admin, "x".repeat(600))).status).toBe(400);
    expect((await request(app).post("/api/assistant/chat").send({ message: "hi" })).status).toBe(401);
  });
});

describe("role library and presence", () => {
  it("lists every role with its permissions to people who manage users", async () => {
    const r = await call("get", "/admin/role-library", admin); expect(r.status).toBe(200); expect(r.body.roles.map((x: any) => x.id)).toEqual(["global_admin", "country_admin", "dept_admin", "custodian", "compliance", "approver", "auditor"]);
    expect(r.body.roles[0].permissions.length).toBeGreaterThan(15); expect(r.body.roles.find((x: any) => x.id === "global_admin").people).toBeGreaterThan(0); expect(r.body.roles.find((x: any) => x.id === "auditor").permissions.map((p: any) => p.id)).not.toContain("asset.edit");
    expect((await call("get", "/admin/role-library", custodian)).status).toBe(403);
  });
  it("lets people set online, away, busy or offline, visible only inside their client", async () => {
    expect((await call("put", "/me/presence", custodian, { status: "online" })).status).toBe(200); expect((await call("put", "/me/presence", admin, { status: "busy" })).status).toBe(200);
    expect((await call("put", "/me/presence", admin, { status: "dancing" })).status).toBe(400);
    const p = (await call("get", "/presence", custodian)).body; const adminId = (await call("get", "/me", admin)).body.id; expect(p[adminId]).toBe("busy");
    const z = (await call("get", "/system/clients", sys)).body.find((c: any) => c.name === "Zenith Foods"); const zt = `Bearer ${(await call("post", "/system/portal", sys, { clientId: z.id })).body.token}`;
    expect(Object.keys((await call("get", "/presence", zt)).body)).toEqual([]);
  });
  it("branding and packs are System Admin only; the portal exposes its slug", async () => {
    expect((await call("get", "/me", admin)).body.portal.slug).toBe("heirs-energies");
    expect((await call("get", "/admin/industry-packs", admin)).status).toBe(403);
  });
});
