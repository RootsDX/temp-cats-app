import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { runAlertScan } from "../src/alerts.js";

let db: Db, app: any, ids: Record<string, string>;
const tokens: Record<string, string> = {};
const login = async (email: string) => tokens[email] ??= (await request(app).post("/api/auth/login").send({ email: `${email}@heirs.example`, password: DEMO_PASSWORD })).body.token;
const as = async (email: string) => ({ Authorization: `Bearer ${await login(email)}` });
const uuid = () => crypto.randomUUID();

beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); ids = await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });

describe("auth & scope", () => {
  it("rejects bad credentials identically", async () => {
    const a = await request(app).post("/api/auth/login").send({ email: "nobody@heirs.example", password: "x" });
    const b = await request(app).post("/api/auth/login").send({ email: "admin@heirs.example", password: "wrong" });
    expect(a.status).toBe(401); expect(b.body.error.message).toBe(a.body.error.message);
  });
  it("requires a token", async () => { expect((await request(app).get("/api/assets")).status).toBe(401); });
  it("limits visibility to organisational scope", async () => {
    const g = await request(app).get("/api/assets?pageSize=100").set(await as("admin"));
    const ph = await request(app).get("/api/assets?pageSize=100").set(await as("ph.custodian"));
    expect(g.body.total).toBeGreaterThan(ph.body.total);
    expect(ph.body.rows.every((r: any) => r.orgUnitName === "Port Harcourt Terminal")).toBe(true);
    const gh = g.body.rows.find((r: any) => r.orgUnitName === "Tema Yard");
    expect((await request(app).get(`/api/assets/${gh.id}`).set(await as("ph.custodian"))).status).toBe(404);
  });
  it("role permissions are enforced (auditor cannot create)", async () => {
    const r = await request(app).post("/api/assets").set(await as("auditor")).send({ name: "Nope asset", category: "device", orgUnitId: ids.lagosDepot, attrs: { serialNumber: "Z1" } });
    expect(r.status).toBe(403);
  });
});

describe("asset lifecycle & maker-checker", () => {
  let id: string;
  it("creates, submits, blocks self-approval, approves, activates", async () => {
    const c = await request(app).post("/api/assets").set(await as("custodian")).send({ name: "Test laptop", category: "device", orgUnitId: ids.lagosDepot, ownerId: ids.u_opsHead, custodianId: ids.u_custodian, attrs: { serialNumber: "TL-0001" }, submit: true });
    expect(c.status).toBe(201); expect(c.body.lifecycle).toBe("pending_review"); expect(c.body.assetNo).toMatch(/^NG-DEV-\d{6}$/); id = c.body.id;
    const self = await request(app).post(`/api/assets/${id}/transition`).set(await as("custodian")).send({ action: "approve" });
    expect(self.status).toBe(403);
    const ok = await request(app).post(`/api/assets/${id}/transition`).set(await as("ops.head")).send({ action: "approve" });
    expect(ok.body.lifecycle).toBe("approved");
    const act = await request(app).post(`/api/assets/${id}/transition`).set(await as("ops.head")).send({ action: "activate" });
    expect(act.body.lifecycle).toBe("active");
  });
  it("detects duplicates", async () => {
    const r = await request(app).post("/api/assets").set(await as("custodian")).send({ name: "Dup laptop", category: "device", orgUnitId: ids.lagosDepot, attrs: { serialNumber: "TL-0001" } });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe("VAL-003");
  });
  it("requires a reason to change expiry and enforces optimistic versioning", async () => {
    const lic = (await request(app).get("/api/assets?category=licence&q=Hazardous").set(await as("ops.head"))).body.rows[0];
    const noReason = await request(app).patch(`/api/assets/${lic.id}`).set(await as("ops.head")).send({ expiryDate: "2027-12-31", version: lic.version });
    expect(noReason.status).toBe(400);
    const stale = await request(app).patch(`/api/assets/${lic.id}`).set(await as("ops.head")).send({ expiryDate: "2027-12-31", reason: "Renewed", version: lic.version - 1 });
    expect(stale.status).toBe(409);
    const ok = await request(app).patch(`/api/assets/${lic.id}`).set(await as("ops.head")).send({ expiryDate: "2027-12-31", reason: "Renewed", version: lic.version });
    expect(ok.status).toBe(200); expect(ok.body.expiryDate).toBe("2027-12-31");
  });
  it("retirement needs a second person's approval", async () => {
    const a = (await request(app).get("/api/assets?q=Ruggedised").set(await as("ops.head"))).body.rows[0];
    const r = await request(app).post(`/api/assets/${a.id}/retire`).set(await as("ops.head")).send({ reason: "End of life" });
    expect(r.status).toBe(201);
    expect((await request(app).post(`/api/approvals/requests/${r.body.id}`).set(await as("ops.head")).send({ decision: "approve" })).status).toBe(403);
    expect((await request(app).post(`/api/approvals/requests/${r.body.id}`).set(await as("approver")).send({ decision: "approve" })).status).toBe(200);
    expect((await request(app).get(`/api/assets/${a.id}`).set(await as("ops.head"))).body.lifecycle).toBe("retired");
    expect((await request(app).patch(`/api/assets/${a.id}`).set(await as("ops.head")).send({ name: "Edited" })).status).toBe(409);
  });
});

describe("transfers", () => {
  it("runs request → approve → dispatch → receive and keeps custody history", async () => {
    const a = (await request(app).get("/api/assets?q=Gas detector").set(await as("ph.custodian"))).body.rows[0];
    const t = await request(app).post(`/api/assets/${a.id}/transfers`).set(await as("ph.custodian")).send({ toUnitId: ids.lagosDepot, toCustodianId: ids.u_custodian, reason: "Redeploy" });
    expect(t.status).toBe(201);
    expect((await request(app).post(`/api/transfers/${t.body.id}/decision`).set(await as("ph.custodian")).send({ decision: "approve" })).status).toBe(403);
    expect((await request(app).post(`/api/transfers/${t.body.id}/decision`).set(await as("ng.admin")).send({ decision: "approve" })).status).toBe(200);
    expect((await request(app).post(`/api/transfers/${t.body.id}/dispatch`).set(await as("ph.custodian"))).status).toBe(200);
    expect((await request(app).get(`/api/assets/${a.id}`).set(await as("ng.admin"))).body.lifecycle).toBe("transferred");
    expect((await request(app).post(`/api/transfers/${t.body.id}/receive`).set(await as("ph.custodian")).send({})).status).toBe(403); // wrong side
    expect((await request(app).post(`/api/transfers/${t.body.id}/receive`).set(await as("custodian")).send({ condition: "operational" })).status).toBe(200);
    const after = (await request(app).get(`/api/assets/${a.id}`).set(await as("ng.admin"))).body;
    expect(after.lifecycle).toBe("active"); expect(after.orgUnitName).toBe("Lagos Depot"); expect(after.custodianName).toBe("Tunde Custodian");
    expect((await request(app).get(`/api/assets/${a.id}/custody`).set(await as("ng.admin"))).body.length).toBeGreaterThanOrEqual(2);
  });
});

describe("evidence & compliance", () => {
  it("uploader cannot verify own evidence; verification flips compliance", async () => {
    const a = (await request(app).get("/api/assets?q=Fire pump").set(await as("custodian"))).body.rows[0];
    const ev0 = (await request(app).get(`/api/assets/${a.id}/evidence`).set(await as("custodian"))).body;
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
    const f = await request(app).post(`/api/assets/${a.id}/upload?purpose=evidence`).set(await as("custodian")).set("Content-Type", "application/octet-stream").set("X-File-Name", "cert.pdf").send(pdf);
    expect(f.status).toBe(201);
    const up = await request(app).post(`/api/assets/${a.id}/evidence`).set(await as("custodian")).send({ obligationId: ev0.obligations[0].id, type: "certificate", reference: "INSP-1", fileId: f.body.fileId });
    expect(up.status).toBe(201);
    const exe = await request(app).post(`/api/assets/${a.id}/upload?purpose=evidence`).set(await as("custodian")).set("Content-Type", "application/octet-stream").set("X-File-Name", "run.exe").send(Buffer.from("MZ\x90\x00binary"));
    expect(exe.status).toBe(415);
    expect((await request(app).post(`/api/evidence/${up.body.id}/review`).set(await as("custodian")).send({ decision: "verify" })).status).toBe(403);
    expect((await request(app).post(`/api/evidence/${up.body.id}/review`).set(await as("hse")).send({ decision: "verify" })).status).toBe(200);
    const after = (await request(app).get(`/api/assets/${a.id}`).set(await as("custodian"))).body;
    expect(after.compliance).toBe("compliant"); expect(after.evidenceState).toBe("verified");
  });
});

describe("alerts", () => {
  it("is idempotent and creates expiry alerts for the right recipients", async () => {
    const first = await db.tx((q) => runAlertScan(q, new Date().toISOString().slice(0, 10)));
    const n1 = (await db.query<any>(`SELECT count(*)::int AS n FROM alerts`)).rows[0].n;
    const second = await db.tx((q) => runAlertScan(q, new Date().toISOString().slice(0, 10)));
    const n2 = (await db.query<any>(`SELECT count(*)::int AS n FROM alerts`)).rows[0].n;
    expect(n1).toBeGreaterThan(0); expect(n2).toBe(n1); expect(first.expiry).toBeGreaterThan(0); expect(second.expiry).toBe(0);
    const mine = (await request(app).get("/api/alerts").set(await as("ph.custodian"))).body;
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((m: any) => m.recipientId === ids.u_phCustodian)).toBe(true);
  });
  it("acknowledges an alert", async () => {
    const al = (await request(app).get("/api/alerts").set(await as("ph.custodian"))).body[0];
    expect((await request(app).post(`/api/alerts/${al.id}/ack`).set(await as("ph.custodian"))).status).toBe(200);
  });
});

describe("offline sync", () => {
  const tx = (action: string, payload: any, extra: any = {}) => ({ clientTxId: uuid(), action, payload, createdAt: new Date().toISOString(), ...extra });
  it("is idempotent for replayed transactions", async () => {
    const t = tx("asset.create", { name: "Offline pump", category: "equipment", orgUnitId: ids.lagosDepot, ownerId: ids.u_opsHead, custodianId: ids.u_custodian, attrs: { serialNumber: "OFF-1" } });
    const r1 = await request(app).post("/api/sync/batch").set(await as("custodian")).send({ transactions: [t] });
    const r2 = await request(app).post("/api/sync/batch").set(await as("custodian")).send({ transactions: [t] });
    expect(r1.body.results[0].state).toBe("synced"); expect(r2.body.results[0].state).toBe("synced");
    expect((await db.query<any>(`SELECT count(*)::int AS n FROM assets WHERE attrs->>'serialNumber'='OFF-1'`)).rows[0].n).toBe(1);
  });
  it("flags a high-risk field conflict, then resolves with use_mine", async () => {
    const a = (await request(app).get("/api/assets?q=Methanol").set(await as("ops.head"))).body.rows[0];
    await request(app).patch(`/api/assets/${a.id}`).set(await as("ops.head")).send({ expiryDate: "2027-06-30", reason: "Supplier extension", version: a.version });
    const t = tx("asset.update", { assetId: a.id, base: { expiryDate: a.expiryDate, location: a.location }, changes: { expiryDate: "2027-03-01", location: "Bay 4" }, reason: "Field recheck" });
    const r = await request(app).post("/api/sync/batch").set(await as("custodian")).send({ transactions: [t] });
    expect(r.body.results[0].state).toBe("conflict"); expect(r.body.results[0].conflict.fields[0].field).toBe("expiryDate");
    expect((await request(app).get(`/api/assets/${a.id}`).set(await as("ops.head"))).body.expiryDate).toBe("2027-06-30"); // untouched
    const res = await request(app).post(`/api/sync/${t.clientTxId}/resolve`).set(await as("custodian")).send({ resolution: "use_mine" });
    expect(res.body.state).toBe("resolved");
    expect((await request(app).get(`/api/assets/${a.id}`).set(await as("ops.head"))).body.expiryDate).toBe("2027-03-01");
    expect((await request(app).post(`/api/sync/${t.clientTxId}/resolve`).set(await as("custodian")).send({ resolution: "discard" })).status).toBe(409);
  });
  it("merges non-conflicting and low-risk edits automatically", async () => {
    const a = (await request(app).get("/api/assets?q=Corrosion").set(await as("ops.head"))).body.rows[0];
    await request(app).patch(`/api/assets/${a.id}`).set(await as("ops.head")).send({ location: "Bay 2", version: a.version });
    const t = tx("asset.update", { assetId: a.id, base: { location: a.location, name: a.name }, changes: { location: "Bay 9", name: "Corrosion inhibitor CI-40B" } });
    const r = await request(app).post("/api/sync/batch").set(await as("custodian")).send({ transactions: [t] });
    expect(r.body.results[0].state).toBe("synced");
  });
  it("records inspections and enforces the chemical ledger balance", async () => {
    const a = (await request(app).get("/api/assets?q=Methanol").set(await as("custodian"))).body.rows[0];
    const ins = tx("work.record", { assetId: a.id, kind: "inspection", outcome: "pass", condition: "operational" });
    const use = tx("chem.transaction", { assetId: a.id, type: "usage", quantity: 50, unit: "L" });
    const over = tx("chem.transaction", { assetId: a.id, type: "usage", quantity: 99999, unit: "L" });
    const r = await request(app).post("/api/sync/batch").set(await as("custodian")).send({ transactions: [ins, use, over] });
    expect(r.body.results.map((x: any) => x.state)).toEqual(["synced", "synced", "failed"]);
    expect(r.body.results[1].result.balance).toBe(750);
    const q = await request(app).get("/api/sync").set(await as("custodian"));
    expect(q.body.some((x: any) => x.clientTxId === over.clientTxId)).toBe(true);
  });
  it("rejects stale offline transactions beyond the authorisation window", async () => {
    const old = tx("work.record", { assetId: ids.u_admin, kind: "inspection", outcome: "pass" }, { createdAt: new Date(Date.now() - 30 * 86400000).toISOString() });
    const r = await request(app).post("/api/sync/batch").set(await as("custodian")).send({ transactions: [old] });
    expect(r.body.results[0].state).toBe("failed"); expect(r.body.results[0].code).toBe("SYN-004");
  });
});

describe("audit & export", () => {
  it("audit trail is append-only", async () => {
    await expect(db.query(`UPDATE audit_events SET action='x' WHERE id=(SELECT min(id) FROM audit_events)`)).rejects.toThrow();
    await expect(db.query(`DELETE FROM audit_events`)).rejects.toThrow();
  });
  it("only audit-capable roles can read it", async () => {
    expect((await request(app).get("/api/audit").set(await as("custodian"))).status).toBe(403);
    expect((await request(app).get("/api/audit").set(await as("auditor"))).body.length).toBeGreaterThan(0);
  });
  it("CSV export neutralises formula injection", async () => {
    await request(app).post("/api/assets").set(await as("ops.head")).send({ name: "=HYPERLINK(\"http://x\")", category: "device", orgUnitId: ids.lagosOps, attrs: { serialNumber: "CSV-1" } });
    const r = await request(app).get("/api/assets/export.csv").set(await as("auditor"));
    expect(r.text).toContain("'=HYPERLINK"); expect(r.text).not.toMatch(/\n=HYPERLINK/);
  });
  it("Idempotency-Key replays the original response", async () => {
    const key = uuid(); const body = { name: "Idem laptop", category: "device", orgUnitId: ids.lagosOps, attrs: { serialNumber: "IDEM-1" } };
    const a = await request(app).post("/api/assets").set(await as("ops.head")).set("Idempotency-Key", key).send(body);
    const b = await request(app).post("/api/assets").set(await as("ops.head")).set("Idempotency-Key", key).send(body);
    expect(a.status).toBe(201); expect(b.status).toBe(201); expect(b.body.id).toBe(a.body.id);
  });
});
