import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { ensurePlatform } from "../src/clients.js";
import { sealPending, verifyChain } from "../src/auditseal.js";
import { asLeader } from "../src/jobs.js";

let db: Db, app: any; const tok: Record<string, string> = {};
const sysPortal = async () => { const l = async (x: string) => (await request(app).post("/api/auth/login").send({ email: x, password: DEMO_PASSWORD })).body.token; const t = await l("system@rootsdx.example"); const c = (await request(app).get("/api/system/clients").set("Authorization", `Bearer ${t}`)).body[0]; return `Bearer ${(await request(app).post("/api/system/portal").set("Authorization", `Bearer ${t}`).send({ clientId: c.id })).body.token}`; };
const login = async (e: string) => e === "sys" ? (tok.sys ??= await sysPortal()) : (tok[e] ??= `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`);
const get = async (p: string, who: string) => request(app).get("/api" + p).set("Authorization", await login(who));
const send = async (m: "post" | "put" | "delete", p: string, who: string, body: any = {}) => (request(app) as any)[m]("/api" + p).set("Authorization", await login(who)).send(body);

beforeAll(async () => { db = await openDb(); await db.exec(SCHEMA); await seed(db); await ensurePlatform(db); app = createApp(db); });
afterAll(async () => { await db.close(); });

describe("industry packs", () => {
  it("lists and installs a pack once, safely", async () => {
    const l = await get("/admin/industry-packs", "sys"); expect(l.status).toBe(200); expect(l.body.map((p: any) => p.id)).toEqual(["oil_gas", "fmcg", "manufacturing"]); 
    const a = await send("post", "/admin/industry-packs/oil_gas/install", "sys"); expect(a.status).toBe(200);
    const b = await send("post", "/admin/industry-packs/oil_gas/install", "sys"); expect(b.body.added.length).toBe(0); expect(b.body.skipped.length).toBeGreaterThan(0);
    expect((await get("/admin/industry-packs", "sys")).body[0].installed).toBe(true);
    expect((await send("post", "/admin/industry-packs/fmcg/install", "ng.admin")).status).toBe(403);
    expect((await send("post", "/admin/industry-packs/nope/install", "sys")).status).toBe(404);
    expect((await get("/admin/industry-packs", "approver")).status).toBe(403);
    expect((await get("/admin/industry-packs", "admin")).status).toBe(403); // a client Global Admin cannot install packs
  });
  it("validates choice, number and date fields on a pack category", async () => {
    const units = (await get("/admin/org", "admin")).body; const site = (Array.isArray(units) ? units : units.units ?? []).find((x: any) => x.code === "TEM-YRD");
    const base = { category: "og_lifting", name: "Crane 7", orgUnitId: site.id, risk: "medium", attrs: { tagNumber: "CR-7", liftType: "Crane", swlTonnes: 12, lastExam: "2026-06-01" } };
    expect((await send("post", "/assets", "admin", base)).status).toBe(201);
    const badSel = await send("post", "/assets", "admin", { ...base, name: "Crane 8", attrs: { ...base.attrs, tagNumber: "CR-8", liftType: "Spaceship" } }); expect(badSel.status).toBe(400); expect(badSel.body.error.message).toMatch(/one of/);
    expect((await send("post", "/assets", "admin", { ...base, name: "Crane 9", attrs: { ...base.attrs, tagNumber: "CR-9", lastExam: "last June" } })).status).toBe(400);
    expect((await send("post", "/assets", "admin", { ...base, name: "Crane 10", attrs: { ...base.attrs, tagNumber: "CR-10", swlTonnes: "heavy" } })).status).toBe(400);
  });
  it("rejects a choice field without options", async () => {
    const r = await send("post", "/admin/categories", "admin", { id: "tmp_cat", name: "Temp cat", requiresExpiry: false, fields: [{ key: "kind", label: "Kind", type: "select" }], obligations: [] }); expect(r.status).toBe(400);
  });
});

describe("audit seals", () => {
  it("verifies a clean chain and detects changed or removed events", async () => {
    await get("/assets", "admin");
    expect((await sealPending(db, 0)).sealed).toBeGreaterThan(0);
    await send("post", "/admin/industry-packs/fmcg/install", "sys");
    expect((await sealPending(db, 0)).sealed).toBeGreaterThan(0);
    const ok = await get("/admin/audit/integrity", "auditor"); expect(ok.status).toBe(200); expect(ok.body.ok).toBe(true); expect(ok.body.seals).toBe(2); expect(ok.body.eventsChecked).toBeGreaterThan(3);
    expect((await get("/admin/audit/integrity", "custodian")).status).toBe(403);
    // someone with database access edits an old event, bypassing the trigger
    await db.exec(`ALTER TABLE audit_events DISABLE TRIGGER audit_no_update`);
    await db.exec(`UPDATE audit_events SET reason='edited' WHERE id=(SELECT min(id) FROM audit_events)`);
    const t = await verifyChain(db); expect(t.ok).toBe(false); expect(t.problem?.problem).toMatch(/changed after it was sealed/);
    await db.exec(`UPDATE audit_events SET reason=NULL WHERE id=(SELECT min(id) FROM audit_events)`);
    expect((await verifyChain(db)).ok).toBe(true);
    // removing an event is also caught
    const last = (await db.query<any>(`SELECT max(id) AS m FROM audit_events WHERE id <= (SELECT max(to_id) FROM audit_seals)`)).rows[0].m;
    await db.exec(`DELETE FROM audit_events WHERE id=${last}`);
    const t2 = await verifyChain(db); expect(t2.ok).toBe(false); expect(t2.problem?.problem).toMatch(/removed or added/);
    await db.exec(`ALTER TABLE audit_events ENABLE TRIGGER audit_no_update`);
  });
  it("refuses to edit or delete a seal", async () => {
    await expect(db.exec(`UPDATE audit_seals SET hash='x'`)).rejects.toThrow(/append-only/);
    await expect(db.exec(`DELETE FROM audit_seals`)).rejects.toThrow(/append-only/);
  });
});

describe("access reviews", () => {
  let reviewId = "", items: any[] = [];
  it("only administrators can start one; it covers the unit and below", async () => {
    const org = (await get("/admin/org", "admin")).body; const list = Array.isArray(org) ? org : org.units ?? []; const ng = list.find((x: any) => x.code === "NG");
    expect((await send("post", "/admin/access-reviews", "custodian", { name: "Q4 review", scopeUnitId: ng.id, dueDate: "2099-01-01" })).status).toBe(403);
    expect((await send("post", "/admin/access-reviews", "admin", { name: "Q4 review", scopeUnitId: ng.id, dueDate: "2000-01-01" })).status).toBe(400);
    const r = await send("post", "/admin/access-reviews", "admin", { name: "Nigeria Q4 review", scopeUnitId: ng.id, dueDate: "2099-01-01" }); expect(r.status).toBe(201); reviewId = r.body.id; expect(r.body.items).toBeGreaterThan(3);
    expect((await send("post", "/admin/access-reviews", "admin", { name: "Again", scopeUnitId: ng.id, dueDate: "2099-01-01" })).status).toBe(409);
    expect((await get("/admin/access-reviews", "ng.admin")).body.length).toBe(1);
    expect((await get("/admin/access-reviews", "gh.admin")).body.length).toBe(0);
    expect((await get(`/admin/access-reviews/${reviewId}`, "gh.admin")).status).toBe(404);
    items = (await get(`/admin/access-reviews/${reviewId}`, "admin")).body.items;
  });
  it("nobody reviews their own access; country admins cannot review top roles", async () => {
    const own = items.find((i) => i.userEmail === "ng.admin@heirs.example"); expect(own).toBeTruthy();
    const r = await send("put", `/admin/access-reviews/${reviewId}/items/${own.id}`, "ng.admin", { decision: "keep" }); expect(r.status).toBe(403);
    const other = items.find((i) => i.role === "country_admin" && i.userEmail !== "ng.admin@heirs.example");
    if (other) expect((await send("put", `/admin/access-reviews/${reviewId}/items/${other.id}`, "ng.admin", { decision: "keep" })).status).toBe(403);
    const view = (await get(`/admin/access-reviews/${reviewId}`, "ng.admin")).body.items.find((i: any) => i.id === own.id); expect(view.mine).toBe(true); expect(view.mayDecide).toBe(false);
  });
  it("cannot close with undecided items; closing removes only the revoked roles", async () => {
    expect((await send("post", `/admin/access-reviews/${reviewId}/close`, "admin")).status).toBe(409);
    const target = items.find((i) => i.userEmail === "custodian@heirs.example")!;
    for (const i of items) await send("put", `/admin/access-reviews/${reviewId}/items/${i.id}`, "admin", i.userEmail === "admin@heirs.example" ? { decision: "keep" } : i.id === target.id ? { decision: "revoke", note: "Left the team" } : { decision: "keep" });
  });
  it("closing applies the removal, keeps the rest, and locks the review", async () => {
    const v = (await get(`/admin/access-reviews/${reviewId}`, "admin")).body;
    expect(v.items.filter((i: any) => i.decision === "pending").length).toBe(0);
    const before = Number((await db.query<any>(`SELECT count(*) AS n FROM role_assignments`)).rows[0].n);
    const c = await send("post", `/admin/access-reviews/${reviewId}/close`, "admin"); expect(c.status).toBe(200); expect(c.body.removed).toBe(1); expect(c.body.kept).toBe(v.items.length - 1);
    expect(Number((await db.query<any>(`SELECT count(*) AS n FROM role_assignments`)).rows[0].n)).toBe(before - 1);
    expect((await db.query<any>(`SELECT 1 FROM role_assignments ra JOIN users x ON x.id=ra.user_id WHERE x.email='custodian@heirs.example'`)).rows.length).toBe(0);
    expect((await send("put", `/admin/access-reviews/${reviewId}/items/${v.items[0].id}`, "admin", { decision: "keep" })).status).toBe(409);
    expect((await send("post", `/admin/access-reviews/${reviewId}/close`, "admin")).status).toBe(409);
    expect((await db.query<any>(`SELECT 1 FROM audit_events WHERE action='access_review.role_removed'`)).rows.length).toBe(1);
    // the removed person's existing sign-in no longer works
    expect((await request(app).get("/api/assets").set("Authorization", tok["custodian"])).status).toBe(401);
  });
});

describe("scale and reliability", () => {
  it("login lockout is stored in the database", async () => {
    for (let i = 0; i < 5; i++) await request(app).post("/api/auth/login").send({ email: "hse@heirs.example", password: "wrong" });
    expect((await request(app).post("/api/auth/login").send({ email: "hse@heirs.example", password: DEMO_PASSWORD })).status).toBe(429);
    expect(Number((await db.query<any>(`SELECT failures FROM login_throttle WHERE key='hse@heirs.example'`)).rows[0].failures)).toBeGreaterThanOrEqual(5);
  });
  it("background jobs run on the embedded database and the schema is idempotent with its indexes", async () => {
    expect(await asLeader(db, "t", async () => 42)).toBe(42);
    await db.exec(SCHEMA);
    expect(Number((await db.query<any>(`SELECT count(*) AS n FROM pg_indexes WHERE indexname LIKE 'assets_%' OR indexname LIKE 'audit_%'`)).rows[0].n)).toBeGreaterThan(8);
  });
});
