import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import zlib from "node:zlib";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { restoreBackup } from "../src/platform.js";
import { dispatchPending } from "../src/notify.js";

let db: Db, app: any, ids: Record<string, string>;
const tk: Record<string, string> = {};
const as = async (e: string) => ({ Authorization: `Bearer ${tk[e] ??= (await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}` });
const plus = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const bin = (r: any, cb: any) => { const c: Buffer[] = []; r.on("data", (d: Buffer) => c.push(d)); r.on("end", () => cb(null, Buffer.concat(c))); };
const list = async (who: string, qs: string) => (await request(app).get(`/api/assets?pageSize=100&${qs}`).set(await as(who))).body.rows as any[];

beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); ids = await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });

describe("report library", () => {
  it("lists reports, runs them within the caller's scope, and validates parameters", async () => {
    const lib = await request(app).get("/api/reports").set(await as("admin"));
    expect(lib.body.reports.map((r: any) => r.id)).toEqual(expect.arrayContaining(["register-summary", "compliance-gaps", "expiring", "chemical-stock", "disposal-decommission"]));
    const all = (await request(app).get("/api/reports/custody").set(await as("admin"))).body.rows.reduce((s: number, r: any) => s + r.assets, 0);
    const gh = (await request(app).get("/api/reports/custody").set(await as("gh.admin"))).body.rows.reduce((s: number, r: any) => s + r.assets, 0);
    expect(gh).toBeGreaterThan(0); expect(gh).toBeLessThan(all);
    expect((await request(app).get("/api/reports/expiring?days=abc").set(await as("admin"))).status).toBe(400);
    expect((await request(app).get("/api/reports/expiring?days=400").set(await as("admin"))).body.rows.length).toBeGreaterThanOrEqual(1);
    expect((await request(app).get("/api/reports/nope").set(await as("admin"))).status).toBe(404);
  });
  it("downloads need the export permission and come out in csv, xlsx and pdf", async () => {
    expect((await request(app).get("/api/reports/compliance-gaps/download?format=csv").set(await as("custodian"))).status).toBe(403);
    const csv = await request(app).get("/api/reports/register-summary/download?format=csv").set(await as("auditor")); expect(csv.status).toBe(200); expect(csv.text).toContain("Category");
    const x = await request(app).get("/api/reports/register-summary/download?format=xlsx").set(await as("auditor")).buffer(true).parse(bin); expect(x.body.subarray(0, 2).toString()).toBe("PK");
    const p = await request(app).get("/api/reports/register-summary/download?format=pdf").set(await as("auditor")).buffer(true).parse(bin); expect(p.body.subarray(0, 4).toString()).toBe("%PDF");
    expect((await request(app).get("/api/reports/register-summary/download?format=docx").set(await as("auditor"))).status).toBe(400);
  });
  it("saves filters per user", async () => {
    const s = await request(app).post("/api/reports/saved").set(await as("auditor")).send({ reportId: "expiring", name: "Next 30 days", params: { days: 30 } }); expect(s.status).toBe(201);
    expect((await request(app).get("/api/reports/saved").set(await as("auditor"))).body[0].params).toEqual({ days: 30 });
    expect((await request(app).get("/api/reports/saved").set(await as("admin"))).body).toHaveLength(0);
    expect((await request(app).delete(`/api/reports/saved/${s.body.id}`).set(await as("admin"))).status).toBe(404);
  });
});

describe("scheduled reports", () => {
  it("runs due schedules as their owner, stores a private file and emails a notice", async () => {
    expect((await request(app).post("/api/reports/schedules").set(await as("custodian")).send({ reportId: "custody", format: "csv", frequency: "weekly" })).status).toBe(403);
    const s = await request(app).post("/api/reports/schedules").set(await as("auditor")).send({ reportId: "compliance-gaps", format: "xlsx", frequency: "weekly" }); expect(s.status).toBe(201);
    const scan = await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({ today: plus(1) }); expect(scan.body.reports).toBe(1);
    expect((await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({ today: plus(1) })).body.reports).toBe(0); // idempotent
    const runs = (await request(app).get("/api/reports/runs").set(await as("auditor"))).body; expect(runs).toHaveLength(1); expect(runs[0].error).toBeNull();
    expect((await request(app).get(`/api/files/${runs[0].fileId}`).set(await as("auditor"))).status).toBe(200);
    expect((await request(app).get(`/api/files/${runs[0].fileId}`).set(await as("admin"))).status).toBe(404);
    const mail = (await db.query<any>(`SELECT subject FROM notifications WHERE to_addr='auditor@heirs.example' AND subject LIKE 'CATS scheduled report%'`)).rows; expect(mail).toHaveLength(1);
    const sch = (await request(app).get("/api/reports/schedules").set(await as("auditor"))).body[0]; expect(sch.nextRun).toBe(plus(8));
    expect((await request(app).patch(`/api/reports/schedules/${sch.id}`).set(await as("auditor")).send({ active: false })).status).toBe(200);
    await dispatchPending(db);
  });
});

describe("audit export", () => {
  it("is limited to roles with audit and download rights, and the export itself is audited", async () => {
    expect((await request(app).get("/api/audit/export?format=csv").set(await as("custodian"))).status).toBe(403);
    const r = await request(app).get("/api/audit/export?format=csv&action=auth.login").set(await as("auditor")); expect(r.status).toBe(200); expect(r.text).toContain("auth.login");
    expect((await db.query<any>(`SELECT 1 FROM audit_events WHERE action='export.audit.csv'`)).rows.length).toBe(1);
  });
});

describe("bulk actions", () => {
  it("bulk edit keeps good rows and reports bad ones; atomic mode undoes everything", async () => {
    const rows = (await list("admin", "lifecycle=active")).slice(0, 3); const bogus = "00000000-0000-4000-8000-000000000000";
    expect((await request(app).post("/api/bulk/edit").set(await as("admin")).send({ assetIds: rows.map((r) => r.id), changes: { risk: "high" }, reason: "" })).status).toBe(400);
    const part = await request(app).post("/api/bulk/edit").set(await as("admin")).send({ assetIds: [...rows.map((r) => r.id), bogus], changes: { location: "Bay 9" }, reason: "Yard reorganisation" });
    expect(part.status).toBe(200); expect(part.body.succeeded).toBe(3); expect(part.body.failed).toBe(1);
    expect((await request(app).get(`/api/assets/${rows[0].id}`).set(await as("admin"))).body.location).toBe("Bay 9");
    const atomic = await request(app).post("/api/bulk/edit").set(await as("admin")).send({ assetIds: [rows[0].id, bogus], changes: { location: "Bay 10" }, reason: "Test atomic", atomic: true });
    expect(atomic.body.rolledBack).toBe(true);
    expect((await request(app).get(`/api/assets/${rows[0].id}`).set(await as("admin"))).body.location).toBe("Bay 9");
    expect((await request(app).post("/api/bulk/edit").set(await as("admin")).send({ assetIds: [rows[0].id], changes: { name: "x" }, reason: "nope" })).status).toBe(400); // only listed fields
  });
  it("respects scope: a custodian cannot bulk-edit assets outside their unit", async () => {
    const other = (await list("admin", "lifecycle=active")).filter((a) => a.orgUnitName !== "Port Harcourt Terminal" && !(a.custodianId === ids.u_phCustodian))[0];
    const r = await request(app).post("/api/bulk/edit").set(await as("ph.custodian")).send({ assetIds: [other.id], changes: { location: "X" }, reason: "Trying" });
    expect(r.body.failed).toBe(1);
  });
  it("bulk transfer raises one request per asset and reports the ones it could not", async () => {
    const a = (await list("admin", "lifecycle=active")).filter((x) => x.orgUnitId !== ids.lagosDepot).slice(0, 2);
    const r = await request(app).post("/api/bulk/transfer").set(await as("admin")).send({ assetIds: a.map((x) => x.id), toUnitId: ids.lagosDepot, reason: "Depot consolidation" });
    expect(r.body.succeeded).toBe(2);
    const again = await request(app).post("/api/bulk/transfer").set(await as("admin")).send({ assetIds: a.map((x) => x.id), toUnitId: ids.lagosDepot, reason: "Depot consolidation" });
    expect(again.body.failed).toBe(2); expect(again.body.results[0].error).toMatch(/open transfer/i);
  });
});

describe("decommission and retention", () => {
  let id: string;
  it("records what happened to a retired asset, once", async () => {
    const a = (await list("ops.head", "lifecycle=active&category=device"))[0]; id = a.id;
    const body = { method: "recycled", decommissionedOn: "2026-11-30", reference: "REC-114", notes: "Sent to e-waste partner" };
    expect((await request(app).post(`/api/assets/${id}/decommission`).set(await as("ops.head")).send(body)).status).toBe(400); // still active
    const rq = await request(app).post(`/api/assets/${id}/retire`).set(await as("ops.head")).send({ reason: "End of life" });
    await request(app).post(`/api/approvals/requests/${rq.body.id}`).set(await as("approver")).send({ decision: "approve" });
    expect((await request(app).post(`/api/assets/${id}/decommission`).set(await as("ops.head")).send(body)).status).toBe(201);
    expect((await request(app).post(`/api/assets/${id}/decommission`).set(await as("ops.head")).send(body)).status).toBe(400);
    expect((await request(app).get(`/api/assets/${id}/decommission`).set(await as("auditor"))).body.record.reference).toBe("REC-114");
    expect((await request(app).get("/api/reports/disposal-decommission").set(await as("admin"))).body.rows.some((r: any) => r.reference === "REC-114")).toBe(true);
  });
  it("archives long-retired assets by rule; dry run changes nothing; only Global Admin", async () => {
    expect((await request(app).get("/api/admin/retention").set(await as("ng.admin"))).status).toBe(403);
    expect((await request(app).put("/api/admin/retention").set(await as("admin")).send({ archiveRetiredAfterDays: 5, purgeDeliveredNotificationsAfterDays: 90, purgeResolvedAlertsAfterDays: 365, purgeSyncHistoryAfterDays: 90 })).status).toBe(400);
    await db.query(`UPDATE assets SET updated_at = now() - interval '400 days' WHERE id=$1`, [id]);
    const dry = await request(app).post("/api/admin/retention/apply").set(await as("admin")).send({ dryRun: true }); expect(dry.body.assetsToArchive).toHaveLength(1);
    expect((await request(app).get(`/api/assets/${id}`).set(await as("admin"))).body.lifecycle).toBe("retired");
    const real = await request(app).post("/api/admin/retention/apply").set(await as("admin")).send({ dryRun: false }); expect(real.status).toBe(200);
    expect((await request(app).get(`/api/assets/${id}`).set(await as("admin"))).body.lifecycle).toBe("archived");
    expect((await db.query<any>(`SELECT source FROM audit_events WHERE action='asset.archived'`)).rows.length).toBeGreaterThan(0);
  });
});

describe("platform health, backup and restore", () => {
  it("reports health to Global Admins only", async () => {
    expect((await request(app).get("/api/admin/health").set(await as("hse"))).status).toBe(403);
    const h = (await request(app).get("/api/admin/health").set(await as("admin"))).body; expect(h.checks.length).toBeGreaterThan(3); expect(h.assets.total).toBeGreaterThan(5);
    expect(h.lastScan).not.toBeNull(); // the scan in the schedule test recorded itself
  });
  it("backs up everything and restores into an empty database only", async () => {
    expect((await request(app).get("/api/admin/backup").set(await as("ng.admin"))).status).toBe(403);
    const r = await request(app).get("/api/admin/backup").set(await as("admin")).buffer(true).parse(bin); expect(r.status).toBe(200);
    const snap = JSON.parse(zlib.gunzipSync(r.body).toString()); expect(snap.format).toBe("cats-backup"); expect(snap.tables.assets.length).toBeGreaterThan(5);
    await expect(restoreBackup(db, r.body)).rejects.toThrow(/empty database/);
    const fresh = await openDb(undefined, undefined); await fresh.exec(SCHEMA);
    const out = await restoreBackup(fresh, r.body); expect(out.rows).toBeGreaterThan(50);
    const n = async (d: Db, t: string) => Number((await d.query<any>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n);
    for (const t of ["users", "assets", "audit_events", "files", "role_assignments", "decommission_records"]) expect(await n(fresh, t)).toBe(await n(db, t) - (t === "audit_events" ? 1 : 0)); // the backup event itself is written after the snapshot
    const a2 = createApp(fresh); const login = await request(a2).post("/api/auth/login").send({ email: "admin@heirs.example", password: DEMO_PASSWORD }); expect(login.status).toBe(200);
    await fresh.close();
    await expect(restoreBackup(fresh as any, Buffer.from("junk"))).rejects.toThrow();
  });
});
