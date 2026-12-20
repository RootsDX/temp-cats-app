import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { runBackupIfDue } from "../src/backupjob.js";

let db: Db, app: any;
const signin = async (e: string) => (await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token as string;
const login = async (e: string) => `Bearer ${await signin(e)}`;
const policy = (h: string, body: any) => request(app).put("/api/admin/security").set("Authorization", h).send(body);
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });

describe("sessions and policy", () => {
  it("limits concurrent sessions and honours logout", async () => {
    const h = await login("admin"); expect((await policy(h, { mfaRequiredForAdmins: false, maxSessions: 2 })).status).toBe(200);
    const a = `Bearer ${await signin("custodian")}`, b = `Bearer ${await signin("custodian")}`, c = `Bearer ${await signin("custodian")}`;
    expect((await request(app).get("/api/me").set("Authorization", a)).status).toBe(401); // the oldest was replaced
    expect((await request(app).get("/api/me").set("Authorization", b)).status).toBe(200); expect((await request(app).get("/api/me").set("Authorization", c)).status).toBe(200);
    expect((await request(app).post("/api/auth/logout").set("Authorization", c)).status).toBe(200);
    expect((await request(app).get("/api/me").set("Authorization", c)).status).toBe(401);
    await policy(h, { mfaRequiredForAdmins: false, maxSessions: 0 });
  });
  it("signs people out after the idle limit", async () => {
    const h = await login("admin"); await policy(h, { mfaRequiredForAdmins: false, idleMinutes: 5 });
    const t = `Bearer ${await signin("hse")}`; expect((await request(app).get("/api/me").set("Authorization", t)).status).toBe(200);
    await db.query(`UPDATE user_sessions SET last_seen = now() - interval '10 minutes' WHERE user_id=(SELECT id FROM users WHERE email='hse@heirs.example')`);
    const r = await request(app).get("/api/me").set("Authorization", t); expect(r.status).toBe(401); expect(r.body.error.code).toBe("SEC-005");
    await policy(h, { mfaRequiredForAdmins: false, idleMinutes: 0 });
  });
  it("can require two-factor for chosen roles, and refuses to lock out the person setting it", async () => {
    const h = await login("admin");
    const bad = await policy(h, { mfaRequiredForAdmins: false, mfaRequiredRoles: ["global_admin"] }); expect(bad.status).toBe(400); // admin has no two-factor yet
    expect((await policy(h, { mfaRequiredForAdmins: false, mfaRequiredRoles: ["nonsense"] })).status).toBe(400);
    expect((await policy(h, { mfaRequiredForAdmins: false, mfaRequiredRoles: ["approver"] })).status).toBe(200);
    const ap = await login("approver"); const me = await request(app).get("/api/me").set("Authorization", ap); expect(me.body.mfaSetupRequired).toBe(true);
    expect((await request(app).get("/api/assets").set("Authorization", ap)).status).toBe(403); // must enrol first
    expect((await request(app).get("/api/me").set("Authorization", await login("custodian"))).body.mfaSetupRequired).toBe(false);
    await policy(h, { mfaRequiredForAdmins: false, mfaRequiredRoles: [] });
  });
});

describe("API hygiene", () => {
  it("echoes request ids and serves a version", async () => {
    const r = await request(app).get("/api/version"); expect(r.body.name).toBe("CATS"); expect(r.headers["x-request-id"]).toBeTruthy();
    expect((await request(app).get("/api/health").set("X-Request-Id", "trace-12345678")).headers["x-request-id"]).toBe("trace-12345678");
  });
  it("replays a write that is retried with the same Idempotency-Key", async () => {
    const h = await login("admin"); const body = { name: "Idem test", email: "idem1@heirs.example", role: "custodian", unitId: (await db.query<any>(`SELECT id FROM org_units WHERE code='LOS-DEP'`)).rows[0].id };
    const org = (await request(app).get("/api/org").set("Authorization", h)).body[0];
    const send = () => request(app).post("/api/admin/org").set("Authorization", h).set("Idempotency-Key", "key-abcdef-1").send({ parentId: org.id, type: "site", name: "Idem Site", code: "IDEM-1" });
    const a = await send(); const b = await send(); expect(a.status).toBe(201); expect(b.status).toBe(201); expect(b.headers["idempotent-replay"]).toBe("true"); expect(b.body.id).toBe(a.body.id);
    expect((await db.query<any>(`SELECT count(*)::int AS n FROM org_units WHERE code='IDEM-1'`)).rows[0].n).toBe(1);
    expect((await request(app).post("/api/admin/org").set("Authorization", h).set("Idempotency-Key", "x").send({})).status).toBe(400);
    void body;
  });
  it("rate-limits API keys per minute but not people", async () => {
    process.env.API_RATE_LIMIT_PER_MIN = "3"; const app2 = createApp(db);
    const h = await login("admin"); const unit = (await db.query<any>(`SELECT id FROM org_units WHERE code='LOS-DEP'`)).rows[0].id;
    const k = (await request(app2).post("/api/admin/api-keys").set("Authorization", h).send({ name: "limit test", scopeUnitId: unit })).body; const key = k.key ?? k.secret ?? k.token;
    const codes: number[] = []; for (let i = 0; i < 5; i++) codes.push((await request(app2).get("/api/me").set("X-API-Key", key)).status);
    expect(codes.slice(0, 3)).toEqual([200, 200, 200]); expect(codes[4]).toBe(429);
    for (let i = 0; i < 6; i++) expect((await request(app2).get("/api/me").set("Authorization", h)).status).toBe(200); delete process.env.API_RATE_LIMIT_PER_MIN;
  });
  it("records permission denials in the audit log", async () => {
    const t = await login("custodian"); expect((await request(app).get("/api/admin/health").set("Authorization", t)).status).toBe(403);
    await new Promise((r) => setTimeout(r, 100));
    expect((await db.query<any>(`SELECT 1 FROM audit_events WHERE action='auth.permission_denied' AND after->>'path'='/api/admin/health'`)).rows.length).toBeGreaterThan(0);
  });
});

describe("offline items, access review, backups", () => {
  it("holds an offline change from someone whose access has since been removed", async () => {
    const t = await login("custodian"); const other = (await db.query<any>(`SELECT id FROM assets WHERE org_unit_id NOT IN (SELECT scope_unit_id FROM role_assignments WHERE user_id=(SELECT id FROM users WHERE email='custodian@heirs.example')) LIMIT 1`)).rows[0];
    const tx = { clientTxId: "11111111-2222-4333-8444-555555555555", action: "asset.update", entityId: other.id, payload: { assetId: other.id, patch: { location: "x" }, baseVersion: 1 }, createdAt: new Date().toISOString() };
    const r = await request(app).post("/api/sync/batch").set("Authorization", t).send({ deviceId: "d1", transactions: [tx] }); expect(r.status).toBe(200);
    expect(r.body.results[0].state).toBe("quarantined");
    const list = await request(app).get("/api/sync?all=true").set("Authorization", await login("admin")); expect(list.body.some((x: any) => x.state === "quarantined")).toBe(true);
    const own = await request(app).post(`/api/sync/${tx.clientTxId}/resolve`).set("Authorization", t).send({ resolution: "discard" }); expect(own.status).toBe(403);
    expect((await request(app).post(`/api/sync/${tx.clientTxId}/resolve`).set("Authorization", await login("admin")).send({ resolution: "use_mine" })).status).toBe(400);
    expect((await request(app).post(`/api/sync/${tx.clientTxId}/resolve`).set("Authorization", await login("admin")).send({ resolution: "discard" })).status).toBe(200);
  });
  it("lists every user, role and scope in the access review", async () => {
    const r = await request(app).get("/api/reports/access-review").set("Authorization", await login("admin")); expect(r.status).toBe(200);
    const rows = r.body.rows ?? r.body; expect(rows.length).toBeGreaterThan(5); expect(rows[0]).toHaveProperty("lastLogin"); expect(rows.some((x: any) => x.email === "admin@heirs.example")).toBe(true);
    expect(((await request(app).get("/api/reports/access-review").set("Authorization", await login("custodian"))).body.rows ?? []).length).toBe(0);
  });
  it("writes scheduled backups and keeps only the newest few", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cats-bk-")); Object.assign(process.env, { BACKUP_DIR: dir, BACKUP_KEEP: "2", BACKUP_EVERY_HOURS: "24" });
    const a = await runBackupIfDue(db); expect(a).toMatchObject({ ran: true }); expect((await runBackupIfDue(db)).ran).toBe(false); // not due yet
    await new Promise((r) => setTimeout(r, 15)); await runBackupIfDue(db, true); await new Promise((r) => setTimeout(r, 15)); await runBackupIfDue(db, true);
    const files = await fs.readdir(dir); expect(files).toHaveLength(2); expect((await fs.stat(path.join(dir, files[0]))).mode & 0o077).toBe(0);
    const h = await request(app).get("/api/admin/health").set("Authorization", await login("admin")); expect(JSON.stringify(h.body)).toContain("Scheduled backup");
    for (const k of ["BACKUP_DIR", "BACKUP_KEEP", "BACKUP_EVERY_HOURS"]) delete process.env[k];
  });
});
