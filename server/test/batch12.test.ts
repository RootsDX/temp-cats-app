import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import crypto from "node:crypto";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { runExportJobs, cleanupExports, cleanupUploads, browserOf } from "../src/batch12.js";
import { loadUser } from "../src/scan.js";

let db: Db, app: any;
const tok: Record<string, string> = {};
const login = async (e: string) => (tok[e] ??= `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`);
const get = async (p: string, who: string) => request(app).get("/api" + p).set("Authorization", await login(who));
const send = async (m: "post" | "put" | "delete", p: string, who: string, body: any = {}) => (request(app) as any)[m]("/api" + p).set("Authorization", await login(who)).send(body);
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });
const myAsset = async (who: string) => (await get("/assets?pageSize=5", who)).body.rows?.[0] ?? (await get("/assets", who)).body[0];
const pdf = (n: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), crypto.randomBytes(n - 14), Buffer.from("\n%%EOF\n")]);
const chunk = async (id: string, i: number, b: Buffer, who = "custodian") => request(app).put(`/api/uploads/${id}/chunks/${i}`).set("Authorization", await login(who)).set("Content-Type", "application/octet-stream").send(b);

describe("resumable uploads", () => {
  it("resumes after a break, verifies the checksum and stores the file", async () => {
    const a = await myAsset("custodian"); const buf = pdf(600_000); const sum = crypto.createHash("sha256").update(buf).digest("hex");
    const s = await send("post", "/uploads", "custodian", { assetId: a.id, name: "permit.pdf", size: buf.length, sha256: sum }); expect(s.status).toBe(201); expect(s.body.chunks).toBe(3);
    const cs = s.body.chunkSize; const part = (i: number) => buf.subarray(i * cs, Math.min(buf.length, (i + 1) * cs));
    expect((await chunk(s.body.id, 0, part(0))).status).toBe(200); expect((await chunk(s.body.id, 2, part(2))).status).toBe(200);
    expect((await chunk(s.body.id, 2, part(2))).status).toBe(200); // repeat is harmless
    const early = await send("post", `/uploads/${s.body.id}/complete`, "custodian"); expect(early.status).toBe(409); expect(early.body.error.details.missing).toEqual([1]);
    const st = await get(`/uploads/${s.body.id}`, "custodian"); expect(st.body.received).toEqual([0, 2]); expect(st.body.missing).toEqual([1]);
    expect((await chunk(s.body.id, 1, buf.subarray(0, 10))).status).toBe(400); // wrong size
    expect((await chunk(s.body.id, 1, part(1))).status).toBe(200);
    const done = await send("post", `/uploads/${s.body.id}/complete`, "custodian"); expect(done.status).toBe(201); expect(done.body.size).toBe(buf.length);
    expect((await send("post", `/uploads/${s.body.id}/complete`, "custodian")).body.fileId).toBe(done.body.fileId); // idempotent
    const files = (await get(`/assets/${a.id}/files`, "custodian")).body; expect(files.some((f: any) => f.id === done.body.fileId)).toBe(true);
    expect((await get(`/files/${done.body.fileId}`, "custodian")).body.length ?? 1).toBeGreaterThan(0);
  });
  it("rejects damaged data, other people's sessions and bad file types", async () => {
    const a = await myAsset("custodian"); const buf = pdf(300_000);
    const s = await send("post", "/uploads", "custodian", { assetId: a.id, name: "x.pdf", size: buf.length, sha256: "0".repeat(64) });
    await chunk(s.body.id, 0, buf.subarray(0, s.body.chunkSize)); await chunk(s.body.id, 1, buf.subarray(s.body.chunkSize));
    expect((await send("post", `/uploads/${s.body.id}/complete`, "custodian")).status).toBe(422);
    expect((await get(`/uploads/${s.body.id}`, "admin")).status).toBe(404);
    const exe = Buffer.concat([Buffer.from("MZ"), crypto.randomBytes(1000)]); const s2 = await send("post", "/uploads", "custodian", { assetId: a.id, name: "run.exe", size: exe.length });
    await chunk(s2.body.id, 0, exe); expect((await send("post", `/uploads/${s2.body.id}/complete`, "custodian")).status).toBe(415);
    expect((await send("post", "/uploads", "custodian", { assetId: a.id, name: "big.pdf", size: 50_000_000 })).status).toBe(400);
  });
  it("cancels and cleans up expired sessions", async () => {
    const a = await myAsset("custodian"); const s = await send("post", "/uploads", "custodian", { assetId: a.id, name: "y.pdf", size: 1000 });
    await chunk(s.body.id, 0, pdf(1000)); expect((await send("delete", `/uploads/${s.body.id}`, "custodian")).status).toBe(200);
    expect((await chunk(s.body.id, 0, pdf(1000))).status).toBe(410);
    const s3 = await send("post", "/uploads", "custodian", { assetId: a.id, name: "z.pdf", size: 1000 }); await chunk(s3.body.id, 0, pdf(1000));
    await db.query(`UPDATE upload_sessions SET expires_at = now() - interval '1 hour' WHERE id=$1`, [s3.body.id]); expect((await chunk(s3.body.id, 0, pdf(1000))).status).toBe(410);
    await cleanupUploads(db); expect((await db.query<any>(`SELECT count(*)::int n FROM upload_chunks WHERE session_id=$1`, [s3.body.id])).rows[0].n).toBe(0);
  });
});

describe("asynchronous exports", () => {
  it("queues, runs, emails an expiring link and limits downloads", async () => {
    const r = await send("post", "/exports", "admin", { reportId: "register-summary", format: "csv" }); expect(r.status).toBe(202);
    expect((await get("/exports", "admin")).body[0].state).toBe("queued");
    expect(await db.tx((q) => runExportJobs(q, loadUser))).toBe(1);
    const list = (await get("/exports", "admin")).body; expect(list[0].state).toBe("done"); expect(list[0].linkActive).toBe(true);
    const mail = (await db.query<any>(`SELECT body FROM notifications WHERE subject LIKE 'Your CATS export is ready%' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    const token = /download\/([\w-]+)/.exec(mail.body)![1];
    const dl = await request(app).get(`/api/exports/download/${token}`); expect(dl.status).toBe(200); expect(dl.headers["content-disposition"]).toMatch(/attachment/); expect(String(dl.text)).toMatch(/,/);
    expect((await request(app).get("/api/exports/download/" + "a".repeat(30))).status).toBe(404);
    for (let i = 0; i < 4; i++) await request(app).get(`/api/exports/download/${token}`);
    expect((await request(app).get(`/api/exports/download/${token}`)).status).toBe(410);
    const fresh = await send("post", `/exports/${list[0].id}/link`, "admin"); expect(fresh.status).toBe(200);
    expect((await request(app).get(fresh.body.path)).status).toBe(200);
    expect((await send("post", `/exports/${list[0].id}/link`, "auditor")).status).toBe(404); // not theirs
    await db.query(`UPDATE export_jobs SET link_expires_at = now() - interval '1 minute' WHERE id=$1`, [list[0].id]); expect((await request(app).get(fresh.body.path)).status).toBe(410);
    await db.query(`UPDATE export_jobs SET completed_at = now() - interval '8 days'`); expect(await db.tx((q) => cleanupExports(q))).toBeGreaterThan(0);
    expect((await get("/exports", "admin")).body[0].downloadable).toBe(false);
  });
  it("records a failure instead of crashing, and enforces permission", async () => {
    await send("post", "/exports", "admin", { reportId: "no-such-report" }); await db.tx((q) => runExportJobs(q, loadUser));
    const j = (await get("/exports", "admin")).body[0]; expect(j.state).toBe("failed"); expect(j.error).toBeTruthy();
    expect((await send("post", "/exports", "admin", { reportId: "x", format: "docx" })).status).toBe(400);
  });
});

describe("feature flags", () => {
  it("defaults on, switches off per account, and can be limited to a country", async () => {
    expect((await get("/me", "custodian")).body.flags.async_exports).toBe(true);
    expect((await get("/admin/flags", "custodian")).status).toBe(403);
    const off = await send("put", "/admin/flags/async_exports", "admin", { enabled: false }); expect(off.status).toBe(200); expect(off.body.enabled).toBe(false);
    expect((await get("/me", "custodian")).body.flags.async_exports).toBe(false);
    expect((await send("post", "/exports", "admin", { reportId: "register-summary" })).status).toBe(403);
    const ng = (await db.query<any>(`SELECT id FROM org_units WHERE type='country' ORDER BY name`)).rows;
    const mineCountry = (await db.query<any>(`SELECT COALESCE(ou.country_id, ou.id) AS cid FROM role_assignments ra JOIN org_units ou ON ou.id=ra.scope_unit_id JOIN users u ON u.id=ra.user_id WHERE u.email='ph.custodian@heirs.example'`)).rows[0].cid;
    const other = ng.find((c: any) => c.id !== mineCountry).id;
    await send("put", "/admin/flags/async_exports", "admin", { enabled: true, countryIds: [other] });
    expect((await get("/me", "ph.custodian")).body.flags.async_exports).toBe(false); expect((await get("/me", "admin")).body.flags.async_exports).toBe(true);
    await send("put", "/admin/flags/async_exports", "admin", { enabled: true, countryIds: [mineCountry] }); expect((await get("/me", "ph.custodian")).body.flags.async_exports).toBe(true);
    expect((await send("put", "/admin/flags/nope", "admin", { enabled: true })).status).toBe(404);
    expect((await send("put", "/admin/flags/async_exports", "admin", { enabled: true, countryIds: [crypto.randomUUID()] })).status).toBe(400);
    await send("put", "/admin/flags/async_exports", "admin", { enabled: true });
    expect((await db.query<any>(`SELECT count(*)::int n FROM audit_events WHERE action='flag.changed'`)).rows[0].n).toBeGreaterThan(3);
  });
});

describe("sync health", () => {
  it("groups by country, site and browser and lists the oldest unresolved items", async () => {
    const a = await myAsset("custodian");
    await request(app).post("/api/sync/batch").set("Authorization", await login("custodian")).set("User-Agent", "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36").send({ deviceId: "dev-A", transactions: [{ clientTxId: "h-1-bad-tx", action: "work.record", payload: {} }] });
    await request(app).post("/api/sync/batch").set("Authorization", await login("ph.custodian")).set("User-Agent", "Mozilla/5.0 (iPhone) Safari/604.1 Mobile").send({ deviceId: "dev-B", transactions: [{ clientTxId: "h-2-bad-tx", action: "work.record", payload: {} }] });
    const h = await get("/admin/sync-health", "admin"); expect(h.status).toBe(200); expect(h.body.totals.total).toBeGreaterThanOrEqual(2);
    expect(h.body.byBrowser.map((b: any) => b.browser)).toEqual(expect.arrayContaining(["Chrome", "Safari (mobile)"]));
    expect(h.body.byDevice.map((d: any) => d.device)).toEqual(expect.arrayContaining(["dev-A", "dev-B"])); expect(h.body.bySite.length).toBeGreaterThanOrEqual(2);
    expect(h.body.oldestUnresolved.length).toBeGreaterThan(0); expect(h.body.oldestUnresolved[0].ua).toBeUndefined();
    const ng = await get("/admin/sync-health", "ng.admin"); expect(ng.status).toBe(200); expect(ng.body.byCountry.length).toBe(1); expect(ng.body.totals.total).toBeLessThan(h.body.totals.total + 1);
    expect((await get("/admin/sync-health", "custodian")).status).toBe(403);
    expect(browserOf("Mozilla/5.0 Edg/120")).toBe("Edge"); expect(browserOf(null)).toBe("Unknown");
    expect(a).toBeTruthy();
  });
});
