import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";
import { runLicenceJobs } from "../src/licences.js";

let db: Db, app: any; const PW = "Cats@2026!";
const login = async (email: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email, password: PW })).body.token}`;
const call = (m: "get" | "post" | "put" | "patch", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
let admin: string, custodian: string, approver: string, unitId: string;
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await loadDemoData(db); app = createApp(db); admin = await login("admin@heirs.example"); custodian = await login("custodian@heirs.example"); approver = await login("approver@heirs.example");
  unitId = (await call("get", "/me", custodian)).body.assignments.find((a: any) => a.role === "custodian").scopeUnitId; }, 60000);
afterAll(async () => { await db.close(); });
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
const upload = async (assetId: string, t: string) => (await (request(app) as any).post(`/api/assets/${assetId}/upload?purpose=evidence`).set("Authorization", t).set("X-File-Name", "licence.pdf").set("Content-Type", "application/pdf").send(pdf)).body.fileId;

describe("OEM and licence fields", () => {
  it("adds OEM fields to equipment and evaluation fields to licences", async () => {
    const cats = (await call("get", "/categories", admin)).body;
    expect(cats.find((c: any) => c.id === "equipment").fields.map((f: any) => f.key)).toEqual(expect.arrayContaining(["oemName", "oemModel", "intendedUse"]));
    expect(cats.find((c: any) => c.id === "licence").fields.map((f: any) => f.key)).toEqual(expect.arrayContaining(["licenceClass", "evaluationStatus", "licenceStatus"]));
  });
  it("hides rent and driver's licence until the Global Admin switches them on", async () => {
    let ids = (await call("get", "/categories", admin)).body.map((c: any) => c.id); expect(ids).not.toContain("rent"); expect(ids).not.toContain("drivers_licence");
    expect((await call("put", "/admin/optional-types", custodian, { rent: true, drivers_licence: false })).status).toBe(403);
    expect((await call("put", "/admin/optional-types", admin, { rent: true, drivers_licence: true })).status).toBe(200);
    ids = (await call("get", "/categories", admin)).body.map((c: any) => c.id); expect(ids).toEqual(expect.arrayContaining(["rent", "drivers_licence"]));
  });
});

describe("licence workflow", () => {
  let id: string, assetId: string;
  it("requests with a cost, needs a different approver, and gates upload on approval", async () => {
    const r = await call("post", "/licences", custodian, { orgUnitId: unitId, licenceClass: "equipment_operation", kind: "new", title: "Crane operation licence", authority: "NMDPRA", amount: 450000, reason: "New crane on site" });
    expect(r.status).toBe(201); id = r.body.id; const g = (await call("get", `/licences/${id}`, custodian)).body; assetId = g.assetId; expect(g.stage).toBe("requested"); expect(g.amount).toBe(450000);
    expect((await call("post", `/licences/${id}/decision`, custodian, { decision: "approve" })).status).toBeGreaterThanOrEqual(400);
    expect((await call("post", `/licences/${id}/upload`, custodian, { fileId: crypto.randomUUID(), licenceNumber: "X-1", expiryDate: "2030-01-01" })).status).toBe(409);
    expect((await call("post", `/licences/${id}/decision`, approver, { decision: "approve", comment: "Budget approved" })).body.stage).toBe("approved");
  });
  it("sets Completed when the evaluation passes and Pending otherwise", async () => {
    expect((await call("put", `/licences/${id}/evaluation`, custodian, { evaluationStatus: "scheduled", evaluationDate: "2026-12-20" })).body.licenceStatus).toBe("pending");
    expect((await call("put", `/licences/${id}/evaluation`, custodian, { evaluationStatus: "passed", evaluationDate: "2026-12-21" })).body.licenceStatus).toBe("completed");
    expect((await call("get", `/assets/${assetId}`, admin)).body.attrs.licenceStatus).toBe("completed");
  });
  it("uploads, starts the 30-day clock, reminds, and the approver can review", async () => {
    const fileId = await upload(assetId, custodian); expect(fileId).toBeTruthy();
    const up = await call("post", `/licences/${id}/upload`, custodian, { fileId, licenceNumber: "CRN-0099", issueDate: "2026-12-01", expiryDate: "2027-12-01" });
    expect(up.body.stage).toBe("uploaded"); expect(up.body.reviewState).toBe("pending");
    const days = (new Date(up.body.reviewDue).getTime() - Date.now()) / 86400000; expect(days).toBeGreaterThan(28); expect(days).toBeLessThan(31);
    expect((await call("post", `/licences/${id}/review`, custodian, { decision: "accept" })).status).toBeGreaterThanOrEqual(400);
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    expect((await db.query<any>(`SELECT count(*)::int AS n FROM alerts WHERE kind='licence_review'`)).rows[0].n).toBeGreaterThan(0);
    const again = await runLicenceJobs(db, tomorrow); expect(again.reminded).toBeGreaterThanOrEqual(1); expect((await runLicenceJobs(db, tomorrow)).reminded).toBe(0); // one reminder a day
    expect((await db.query<any>(`SELECT to_char(last_reminder_on,'YYYY-MM-DD') AS d FROM licence_requests WHERE id=$1`, [id])).rows[0].d).toBe(tomorrow);
    const ok = await call("post", `/licences/${id}/review`, approver, { decision: "accept" }); expect(ok.body.stage).toBe("completed"); expect(ok.body.reviewState).toBe("accepted");
    expect((await call("get", `/assets/${assetId}`, admin)).body.lifecycle).toBe("active");
  });
  it("lets an administrator reopen a completed licence, and accepts it automatically after 30 days", async () => {
    expect((await call("post", `/licences/${id}/reopen`, custodian, { action: "review", note: "Please check the seal" })).status).toBe(403);
    const re = await call("post", `/licences/${id}/reopen`, admin, { action: "review", note: "Please check the seal" }); expect(re.body.reviewState).toBe("rereview");
    const late = new Date(Date.now() + 31 * 86400000).toISOString().slice(0, 10);
    const j = await runLicenceJobs(db, late); expect(j.autoAccepted).toBeGreaterThanOrEqual(1);
    const g = (await call("get", `/licences/${id}`, admin)).body; expect(g.stage).toBe("completed"); expect(g.reviewState).toBe("auto_accepted");
    const ru = await call("post", `/licences/${id}/reopen`, admin, { action: "reupload", note: "Scan is blurred" }); expect(ru.body.stage).toBe("approved"); expect(ru.body.reviewState).toBe("reupload");
  });
  it("rejects with a reason and allows renewal of an existing licence", async () => {
    const r2 = await call("post", "/licences", custodian, { orgUnitId: unitId, title: "Water abstraction permit", amount: 10000, reason: "Needed", authority: "NIWA" });
    expect((await call("post", `/licences/${r2.body.id}/decision`, approver, { decision: "reject" })).status).toBe(400);
    expect((await call("post", `/licences/${r2.body.id}/decision`, approver, { decision: "reject", comment: "Duplicate request" })).body.stage).toBe("rejected");
    const body = { orgUnitId: unitId, kind: "renewal", assetId, title: "Crane licence renewal", amount: 300000, reason: "Expiring" };
    expect((await call("post", "/licences", custodian, body)).status).toBe(409); // the earlier request is still open (re-upload asked)
    const fileId = await upload(assetId, custodian);
    await call("post", `/licences/${id}/upload`, custodian, { fileId, licenceNumber: "CRN-0099", expiryDate: "2028-12-01" });
    expect((await call("post", `/licences/${id}/review`, approver, { decision: "accept" })).body.stage).toBe("completed");
    expect((await call("post", "/licences", custodian, body)).status).toBe(201);
  });
});
