import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { dispatchPending } from "../src/notify.js";

let db: Db, app: any, ids: Record<string, string>;
const tk: Record<string, string> = {};
const as = async (e: string) => ({ Authorization: `Bearer ${tk[e] ??= (await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}` });
const today = new Date().toISOString().slice(0, 10);
const plus = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const asset = async (who: string, q: string) => (await request(app).get(`/api/assets?q=${encodeURIComponent(q)}`).set(await as(who))).body.rows[0];

beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); ids = await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { delete process.env.SMS_WEBHOOK_URL; await db.close(); });

describe("alert settings, preferences and delivery", () => {
  it("only a Global Admin changes alert rules, and invalid rules are refused", async () => {
    const ok = { thresholds: [0, 1, 3, 10, 15, 30, 60, 90], escalateAfterDays: [2, 5], emailEnabled: true, smsEnabled: false, maintenanceLeadDays: 7 };
    expect((await request(app).put("/api/admin/alert-settings").set(await as("ng.admin")).send(ok)).status).toBe(403);
    expect((await request(app).put("/api/admin/alert-settings").set(await as("admin")).send({ ...ok, thresholds: [5, 30] })).status).toBe(400); // no day-of alert
    expect((await request(app).put("/api/admin/alert-settings").set(await as("admin")).send({ ...ok, escalateAfterDays: [5, 2] })).status).toBe(400);
    expect((await request(app).put("/api/admin/alert-settings").set(await as("admin")).send({ ...ok, thresholds: [90, 30, 0, 7] })).body.thresholds).toEqual([0, 7, 30, 90]);
    await request(app).put("/api/admin/alert-settings").set(await as("admin")).send(ok);
  });
  it("validates phone numbers and requires one for SMS", async () => {
    expect((await request(app).put("/api/me/notifications").set(await as("custodian")).send({ emailEnabled: true, smsEnabled: true, phone: null })).status).toBe(400);
    expect((await request(app).put("/api/me/notifications").set(await as("custodian")).send({ emailEnabled: true, smsEnabled: false, phone: "abc" })).status).toBe(400);
    expect((await request(app).put("/api/me/notifications").set(await as("custodian")).send({ emailEnabled: true, smsEnabled: false, phone: "+234 801 234 5678" })).status).toBe(200);
  });
  it("queues emails per preference, logs when no provider is configured, and redacts temporary passwords after delivery", async () => {
    await request(app).put("/api/me/notifications").set(await as("ph.custodian")).send({ emailEnabled: false, smsEnabled: false, phone: null });
    await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({});
    const rows = (await db.query<any>(`SELECT to_addr FROM notifications WHERE channel='email'`)).rows.map((r) => r.to_addr);
    expect(rows.length).toBeGreaterThan(0); expect(rows).not.toContain("ph.custodian@heirs.example"); // opted out
    await request(app).post("/api/admin/users").set(await as("ng.admin")).send({ email: "mail.test@heirs.example", name: "Mail Test", roles: [{ role: "custodian", scopeUnitId: ids.lagosDepot }] });
    const before = (await db.query<any>(`SELECT body FROM notifications WHERE to_addr='mail.test@heirs.example'`)).rows[0].body; expect(before).toContain("Temporary password");
    const r = await request(app).post("/api/admin/outbox/dispatch").set(await as("admin")); expect(r.body.logged).toBeGreaterThan(0);
    const after = (await db.query<any>(`SELECT state, body FROM notifications WHERE to_addr='mail.test@heirs.example'`)).rows[0]; expect(after.state).toBe("logged"); expect(after.body).not.toContain("Cats-");
  });
  it("retries failed SMS with back-off and gives up after 5 attempts; in-app alerts are unaffected", async () => {
    process.env.SMS_WEBHOOK_URL = "http://127.0.0.1:9/sms";
    await request(app).put("/api/admin/alert-settings").set(await as("admin")).send({ thresholds: [0, 1, 3, 10, 15, 30, 60, 90], escalateAfterDays: [2, 5], emailEnabled: false, smsEnabled: true, maintenanceLeadDays: 7 });
    await request(app).put("/api/me/notifications").set(await as("custodian")).send({ emailEnabled: false, smsEnabled: true, phone: "+2348012345678" });
    const alertsBefore = (await request(app).get("/api/alerts").set(await as("custodian"))).body.length;
    await db.query(`DELETE FROM alerts WHERE kind='low_stock'`);
    await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({ today: plus(40) }); // pushes expiries into new thresholds → new alerts
    const sms = (await db.query<any>(`SELECT id FROM notifications WHERE channel='sms'`)).rows; expect(sms.length).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) { await dispatchPending(db); await db.query(`UPDATE notifications SET next_attempt_at=now() WHERE state='pending'`); }
    const st = (await db.query<any>(`SELECT state, attempts, error FROM notifications WHERE id=$1`, [sms[0].id])).rows[0]; expect(st.state).toBe("failed"); expect(st.attempts).toBe(5); expect(st.error).toBeTruthy();
    expect((await request(app).get("/api/alerts").set(await as("custodian"))).body.length).toBeGreaterThanOrEqual(alertsBefore);
    expect((await request(app).post(`/api/admin/outbox/${sms[0].id}/retry`).set(await as("admin"))).status).toBe(200);
    delete process.env.SMS_WEBHOOK_URL;
    await request(app).put("/api/admin/alert-settings").set(await as("admin")).send({ thresholds: [0, 1, 3, 10, 15, 30, 60, 90], escalateAfterDays: [2, 5], emailEnabled: true, smsEnabled: false, maintenanceLeadDays: 7 });
  });
});

describe("maintenance plans and work orders", () => {
  let woId: string;
  beforeAll(async () => { await db.query(`DELETE FROM work_orders`); await db.query(`DELETE FROM alerts WHERE kind IN ('work_due','work_overdue')`); });
  it("only maintenance managers create plans", async () => {
    const a = await asset("custodian", "Fire pump");
    expect((await request(app).post(`/api/assets/${a.id}/plans`).set(await as("auditor")).send({ title: "x plan", kind: "inspection", intervalDays: 30, nextDue: plus(5) })).status).toBe(403);
    expect((await request(app).post(`/api/assets/${a.id}/plans`).set(await as("custodian")).send({ title: "x", kind: "inspection", intervalDays: 0, nextDue: plus(5) })).status).toBe(400);
  });
  it("the scan generates one work order per due plan, idempotently, and alerts the assignee", async () => {
    const r1 = (await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({})).body; expect(r1.maintenance_plans.created).toBe(1);
    const r2 = (await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({})).body; expect(r2.maintenance_plans.created).toBe(0);
    const wos = (await request(app).get("/api/work-orders?mine=true").set(await as("custodian"))).body; expect(wos.length).toBe(1); woId = wos[0].id;
    expect((await request(app).get("/api/alerts").set(await as("custodian"))).body.some((x: any) => x.kind === "work_due")).toBe(true);
  });
  it("enforces who may act and what a result needs", async () => {
    expect((await request(app).post(`/api/work-orders/${woId}/start`).set(await as("ph.custodian"))).status).toBe(404); // outside scope
    expect((await request(app).post(`/api/work-orders/${woId}/start`).set(await as("custodian"))).status).toBe(200);
    expect((await request(app).post(`/api/work-orders/${woId}/complete`).set(await as("custodian")).send({ outcome: "fail" })).status).toBe(400);
  });
  it("completion records the work, advances the plan and closes overdue alerts", async () => {
    const r = await request(app).post(`/api/work-orders/${woId}/complete`).set(await as("custodian")).send({ outcome: "pass", condition: "operational", notes: "All good" });
    expect(r.status).toBe(200); expect(r.body.nextDue).toBe(plus(90));
    expect((await db.query<any>(`SELECT to_char(next_due,'YYYY-MM-DD') d FROM maintenance_plans`)).rows[0].d).toBe(plus(90));
    expect((await request(app).post(`/api/work-orders/${woId}/complete`).set(await as("custodian")).send({ outcome: "pass" })).status).toBe(409);
    expect((await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({})).body.maintenance_plans.created).toBe(0);
  });
  it("ad-hoc work orders can be assigned, escalate when overdue and be cancelled with a reason", async () => {
    const a = await asset("gh.admin", "Forklift");
    const w = await request(app).post(`/api/assets/${a.id}/work-orders`).set(await as("gh.admin")).send({ title: "Replace hydraulic hose", kind: "maintenance", priority: "high", dueDate: plus(-2) });
    expect(w.status).toBe(201);
    const scan = (await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({})).body; expect(scan.maintenance_plans.overdue).toBeGreaterThan(0);
    expect((await request(app).post(`/api/work-orders/${w.body.id}/cancel`).set(await as("gh.admin")).send({})).status).toBe(400);
    expect((await request(app).post(`/api/work-orders/${w.body.id}/cancel`).set(await as("gh.admin")).send({ reason: "Asset sold" })).status).toBe(200);
  });
});

describe("chemical controls", () => {
  it("flags low stock, raises one alert per reorder cycle, and finds storage conflicts", async () => {
    const stock = (await request(app).get("/api/chemicals/stock").set(await as("custodian"))).body;
    expect(stock.find((s: any) => s.name.startsWith("Methanol")).stock).toBe("ok"); expect(stock.find((s: any) => s.name.startsWith("Corrosion")).stock).toBe("low");
    await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({}); await request(app).post("/api/alerts/scan-all").set(await as("admin")).send({});
    expect((await db.query<any>(`SELECT count(*)::int n FROM alerts WHERE kind='low_stock' AND message LIKE '%CI-40%' OR kind='low_stock' AND message LIKE '%Corrosion%'`)).rows[0].n).toBeGreaterThan(0);
    const dup = (await db.query<any>(`SELECT dedupe_key, count(*)::int n FROM alerts WHERE kind='low_stock' GROUP BY dedupe_key HAVING count(*)>1`)).rows; expect(dup.length).toBe(0);
    const conf = (await request(app).get("/api/chemicals/conflicts").set(await as("hse"))).body; expect(conf.length).toBe(1); expect(conf[0].reason).toMatch(/flammable/);
  });
  it("runs disposals through maker-checker with a manifest and updates the ledger", async () => {
    const a = await asset("custodian", "Methanol");
    expect((await request(app).post(`/api/assets/${a.id}/disposals`).set(await as("custodian")).send({ quantity: 9999, method: "incineration", reason: "Expired lot" })).status).toBe(400);
    expect((await request(app).post(`/api/assets/${a.id}/disposals`).set(await as("custodian")).send({ quantity: 100, method: "licensed_contractor", reason: "Expired lot" })).status).toBe(400); // contractor named
    const d = await request(app).post(`/api/assets/${a.id}/disposals`).set(await as("custodian")).send({ quantity: 100, method: "licensed_contractor", contractor: "EcoWaste Ltd", reason: "Expired lot" }); expect(d.status).toBe(201);
    expect((await request(app).post(`/api/disposals/${d.body.id}/complete`).set(await as("custodian")).send({ manifestRef: "WM-1" })).status).toBe(409); // not approved yet
    expect((await request(app).post(`/api/disposals/${d.body.id}/decision`).set(await as("custodian")).send({ decision: "approve" })).status).toBe(403);
    expect((await request(app).post(`/api/disposals/${d.body.id}/decision`).set(await as("ops.head")).send({ decision: "approve" })).status).toBe(200);
    expect((await request(app).post(`/api/disposals/${d.body.id}/complete`).set(await as("custodian")).send({})).status).toBe(400);
    const done = await request(app).post(`/api/disposals/${d.body.id}/complete`).set(await as("custodian")).send({ manifestRef: "WM-2026-0042" }); expect(done.body.balance).toBe(700);
    const direct = await request(app).post("/api/sync/batch").set(await as("custodian")).send({ transactions: [{ clientTxId: crypto.randomUUID(), action: "chem.transaction", payload: { assetId: a.id, type: "disposal", quantity: 5 } }] });
    expect(direct.body.results[0].state).toBe("failed");
  });
  it("blocks activating a chemical until its SDS is verified", async () => {
    const c = await request(app).post("/api/assets").set(await as("custodian")).send({ name: "Acetone drum", category: "chemical", orgUnitId: ids.lagosDepot, ownerId: ids.u_opsHead, custodianId: ids.u_custodian, expiryDate: plus(300), risk: "medium", attrs: { batchNumber: "AC-1", unit: "L", hazardClass: "Class 3 flammable" }, submit: true });
    expect(c.status).toBe(201);
    await request(app).post(`/api/assets/${c.body.id}/transition`).set(await as("ops.head")).send({ action: "approve" });
    const blocked = await request(app).post(`/api/assets/${c.body.id}/transition`).set(await as("ops.head")).send({ action: "activate" }); expect(blocked.status).toBe(400); expect(blocked.body.error.message).toMatch(/SDS/);
    const ev = (await request(app).get(`/api/assets/${c.body.id}/evidence`).set(await as("custodian"))).body; const sds = ev.obligations.find((o: any) => /SDS/.test(o.name));
    const up = await request(app).post(`/api/assets/${c.body.id}/evidence`).set(await as("custodian")).send({ obligationId: sds.id, type: "sds", reference: "SDS-77" });
    await request(app).post(`/api/evidence/${up.body.id}/review`).set(await as("hse")).send({ decision: "verify" });
    expect((await request(app).post(`/api/assets/${c.body.id}/transition`).set(await as("ops.head")).send({ action: "activate" })).body.lifecycle).toBe("active");
  });
});

describe("category editor", () => {
  const body = { id: "vehicle", name: "Vehicle", requiresExpiry: true, fields: [{ key: "plateNumber", label: "Plate number", type: "text", required: true }], obligations: [{ name: "Road worthiness certificate", mandatory: true, drivesExpiry: true, graceDays: 7 }] };
  it("is Global Admin only and validates definitions", async () => {
    expect((await request(app).post("/api/admin/categories").set(await as("ng.admin")).send(body)).status).toBe(403);
    expect((await request(app).post("/api/admin/categories").set(await as("admin")).send({ ...body, fields: [{ key: "Bad Key", label: "Bad" }] })).status).toBe(400);
    expect((await request(app).post("/api/admin/categories").set(await as("admin")).send({ ...body, obligations: [{ name: "One one", drivesExpiry: true }, { name: "Two two", drivesExpiry: true }] })).status).toBe(400);
    expect((await request(app).post("/api/admin/categories").set(await as("admin")).send({ ...body, id: "licence" })).status).toBe(409);
  });
  it("a new category is usable immediately; edits apply to new assets only", async () => {
    expect((await request(app).post("/api/admin/categories").set(await as("admin")).send(body)).status).toBe(201);
    const a = await request(app).post("/api/assets").set(await as("ops.head")).send({ name: "Hilux pickup", category: "vehicle", orgUnitId: ids.lagosOps, attrs: { plateNumber: "LAG-123" } });
    expect(a.status).toBe(201); expect(a.body.assetNo).toMatch(/^NG-VEH-\d{6}$/);
    expect((await request(app).get(`/api/assets/${a.body.id}/evidence`).set(await as("ops.head"))).body.obligations.map((o: any) => o.name)).toEqual(["Road worthiness certificate"]);
    expect((await request(app).put("/api/admin/categories/vehicle").set(await as("admin")).send({ ...body, obligations: [...body.obligations, { name: "Insurance certificate", mandatory: true }] })).status).toBe(200);
    expect((await request(app).get(`/api/assets/${a.body.id}/evidence`).set(await as("ops.head"))).body.obligations.length).toBe(1); // unchanged
    const b = await request(app).post("/api/assets").set(await as("ops.head")).send({ name: "Hilux 2", category: "vehicle", orgUnitId: ids.lagosOps, attrs: { plateNumber: "LAG-124" } });
    expect((await request(app).get(`/api/assets/${b.body.id}/evidence`).set(await as("ops.head"))).body.obligations.length).toBe(2);
  });
});
