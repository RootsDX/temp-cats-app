import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import ExcelJS from "exceljs";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { ensurePlatform } from "../src/clients.js";

let db: Db, app: any, ids: Record<string, string>;
const tk: Record<string, string> = {};
const sysPortal = async () => { const l = async (e: string) => (await request(app).post("/api/auth/login").send({ email: e, password: DEMO_PASSWORD })).body.token; const t = await l("system@rootsdx.example"); const c = (await request(app).get("/api/system/clients").set("Authorization", `Bearer ${t}`)).body[0]; return (await request(app).post("/api/system/portal").set("Authorization", `Bearer ${t}`).send({ clientId: c.id })).body.token as string; };
const as = async (e: string) => e === "sys" ? { Authorization: `Bearer ${tk.sys ??= await sysPortal()}` } : ({ Authorization: `Bearer ${tk[e] ??= (await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}` });
const up = async (path: string, who: string, name: string, data: Buffer, method: "post" | "put" = "post") =>
  (request(app) as any)[method](path).set(await as(who)).set("Content-Type", "application/octet-stream").set("X-File-Name", encodeURIComponent(name)).send(data);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const csv = (s: string) => Buffer.from(s, "utf8");

beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); ids = await seed(db); await ensurePlatform(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });

describe("file validation (only PDF, images, XLSX, CSV)", () => {
  const a = async () => (await request(app).get("/api/assets?q=Methanol").set(await as("custodian"))).body.rows[0];
  it("accepts allowed formats whose content matches", async () => {
    const asset = await a();
    expect((await up(`/api/assets/${asset.id}/upload`, "custodian", "photo.png", PNG)).status).toBe(201);
    expect((await up(`/api/assets/${asset.id}/upload`, "custodian", "list.csv", csv("a,b\n1,2"))).status).toBe(201);
  });
  it("rejects unlisted formats, spoofed extensions and SVG/HTML/Office docs", async () => {
    const asset = await a();
    for (const [n, d] of [["x.docx", Buffer.from("PK\x03\x04word/document.xml")], ["x.svg", csv("<svg onload=alert(1)/>")], ["x.html", csv("<html></html>")], ["x.exe", Buffer.from("MZ\x90\x00\x01")], ["x.zip", Buffer.from("PK\x03\x04abc")], ["noext", csv("hello")]] as [string, Buffer][]) {
      const r = await up(`/api/assets/${asset.id}/upload`, "custodian", n, d); expect(r.status, n).toBe(415); expect(r.body.error.code).toBe("FIL-001");
    }
    expect((await up(`/api/assets/${asset.id}/upload`, "custodian", "fake.png", Buffer.from("%PDF-1.4 hi"))).status).toBe(415); // content != extension
    expect((await up(`/api/assets/${asset.id}/upload`, "custodian", "bin.csv", Buffer.from([1, 2, 0, 3, 0]))).status).toBe(415);
  });
  it("enforces scope on download", async () => {
    const asset = await a(); const f = await up(`/api/assets/${asset.id}/upload`, "custodian", "d.pdf", Buffer.from("%PDF-1.4 x"));
    expect((await request(app).get(`/api/files/${f.body.fileId}`).set(await as("custodian"))).status).toBe(200);
    expect((await request(app).get(`/api/files/${f.body.fileId}`).set(await as("ph.custodian"))).status).toBe(404);
  });
});

describe("branding", () => {
  it("only the System Admin (inside a client) can change logo and favicon; invalid images are refused", async () => {
    expect((await up("/api/admin/branding/logo", "ng.admin", "logo.png", PNG, "put")).status).toBe(403);
    expect((await up("/api/admin/branding/logo", "admin", "logo.png", PNG, "put")).status).toBe(403); // a client's own Global Admin cannot
    expect((await up("/api/admin/branding/logo", "sys", "logo.svg", csv("<svg/>"), "put")).status).toBe(415);
    expect((await up("/api/admin/branding/logo", "sys", "logo.ico", Buffer.from([0, 0, 1, 0, 1]), "put")).status).toBe(415); // ico is favicon-only
    expect((await up("/api/admin/branding/logo", "sys", "logo.png", PNG, "put")).status).toBe(200);
    expect((await up("/api/admin/branding/favicon", "sys", "fav.ico", Buffer.from([0, 0, 1, 0, 1, 0]), "put")).status).toBe(200);
    const slug = (await request(app).get("/api/system/clients").set(await as("sys"))).status; void slug; const b = await request(app).get("/api/branding?portal=heirs-energies"); expect(b.body.hasLogo).toBe(true); expect(b.body.hasFavicon).toBe(true);
    const img = await request(app).get("/api/branding/logo?portal=heirs-energies"); expect(img.status).toBe(200); expect(img.headers["content-type"]).toBe("image/png");
    expect((await request(app).patch("/api/admin/branding").set(await as("sys")).send({ appName: "Heirs CATS" })).status).toBe(200);
    expect((await request(app).get("/api/branding?portal=heirs-energies")).body.appName).toBe("Heirs CATS");
    expect((await request(app).patch("/api/admin/branding").set(await as("sys")).send({ appName: "" })).status).toBe(200); // the application name is optional
    expect((await request(app).get("/api/branding?portal=heirs-energies")).body.appName).toBe("CATS");
    expect((await request(app).patch("/api/admin/branding").set(await as("sys")).send({ appName: "X" })).status).toBe(400);
    expect((await request(app).delete("/api/admin/branding/logo").set(await as("sys"))).status).toBe(200);
    expect((await request(app).get("/api/branding/logo?portal=heirs-energies")).status).toBe(404);
  });
});

describe("user & role administration", () => {
  it("creates a user, forces a password change, and revokes sessions on deactivation", async () => {
    const c = await request(app).post("/api/admin/users").set(await as("ng.admin")).send({ email: "new.user@heirs.example", name: "New User", roles: [{ role: "custodian", scopeUnitId: ids.lagosDepot }] });
    expect(c.status).toBe(201); expect(c.body.temporaryPassword).toBeTruthy();
    const l = await request(app).post("/api/auth/login").send({ email: "new.user@heirs.example", password: c.body.temporaryPassword }); const H = { Authorization: `Bearer ${l.body.token}` };
    expect((await request(app).get("/api/assets").set(H)).status).toBe(403); // blocked until password changed
    expect((await request(app).get("/api/me").set(H)).body.mustChangePassword).toBe(true);
    expect((await request(app).post("/api/auth/change-password").set(H).send({ current: c.body.temporaryPassword, next: "weak" })).status).toBe(400);
    const ch = await request(app).post("/api/auth/change-password").set(H).send({ current: c.body.temporaryPassword, next: "Str0ngPassw0rd!" }); expect(ch.status).toBe(200);
    expect((await request(app).get("/api/me").set(H)).status).toBe(401); // old token revoked
    const l2 = await request(app).post("/api/auth/login").send({ email: "new.user@heirs.example", password: "Str0ngPassw0rd!" }); const H2 = { Authorization: `Bearer ${l2.body.token}` };
    expect((await request(app).get("/api/assets").set(H2)).status).toBe(200);
    const id = c.body.id;
    expect((await request(app).patch(`/api/admin/users/${id}`).set(await as("ng.admin")).send({ status: "deactivated" })).status).toBe(200);
    expect((await request(app).get("/api/assets").set(H2)).status).toBe(401);
    expect((await request(app).post("/api/auth/login").send({ email: "new.user@heirs.example", password: "Str0ngPassw0rd!" })).status).toBe(401);
  });
  it("blocks privilege escalation and out-of-scope administration", async () => {
    const mk = (who: string, role: string, unit: string) => request(app).post("/api/admin/users").set({}).set("x", "1");
    void mk;
    const esc = await request(app).post("/api/admin/users").set(await as("ops.head")).send({ email: "evil@heirs.example", name: "Evil Admin", roles: [{ role: "global_admin", scopeUnitId: ids.lagosOps }] });
    expect(esc.status).toBe(403);
    const out = await request(app).post("/api/admin/users").set(await as("ops.head")).send({ email: "out@heirs.example", name: "Out Scope", roles: [{ role: "custodian", scopeUnitId: ids.tema }] });
    expect(out.status).toBe(403);
    const ghUsers = (await request(app).get("/api/admin/users").set(await as("ng.admin"))).body;
    expect(ghUsers.some((u: any) => u.email === "gh.admin@heirs.example")).toBe(false);
    expect((await request(app).patch(`/api/admin/users/${ids.u_admin}`).set(await as("ng.admin")).send({ status: "suspended" })).status).toBe(403);
  });
  it("protects the last global admin and self-deactivation", async () => {
    expect((await request(app).patch(`/api/admin/users/${ids.u_admin}`).set(await as("admin")).send({ status: "deactivated" })).status).toBe(403);
    expect((await request(app).get("/api/admin/users").set(await as("custodian"))).status).toBe(200); // empty scope: sees only self
  });
  it("adds and revokes roles, keeping at least one", async () => {
    expect((await request(app).post(`/api/admin/users/${ids.u_phCustodian}/roles`).set(await as("ng.admin")).send({ role: "approver", scopeUnitId: ids.phTerminal })).status).toBe(200);
    const u = (await request(app).get("/api/admin/users?q=PH-Custodian").set(await as("ng.admin"))).body[0];
    expect(u.roles.length).toBe(2);
    for (const r of u.roles) await request(app).delete(`/api/admin/users/${u.id}/roles/${r.id}`).set(await as("ng.admin"));
    expect((await request(app).get("/api/admin/users?q=PH-Custodian").set(await as("ng.admin"))).body[0].roles.length).toBe(1);
  });
});

describe("organisation configuration", () => {
  it("creates units under valid parents, rejects bad hierarchy and duplicate codes, blocks unsafe deactivation", async () => {
    const ok = await request(app).post("/api/admin/org").set(await as("ng.admin")).send({ parentId: ids.rivers, type: "site", name: "Bonny Island Yard", code: "bny-yrd" });
    expect(ok.status).toBe(201);
    expect((await request(app).post("/api/admin/org").set(await as("ng.admin")).send({ parentId: ids.rivers, type: "site", name: "Dup", code: "BNY-YRD" })).status).toBe(409);
    expect((await request(app).post("/api/admin/org").set(await as("ng.admin")).send({ parentId: ids.lagosDepot, type: "state", name: "Wrong", code: "WRG" })).status).toBe(400);
    expect((await request(app).post("/api/admin/org").set(await as("ng.admin")).send({ parentId: ids.accra, type: "site", name: "Cross-country", code: "XC1" })).status).toBe(403);
    expect((await request(app).patch(`/api/admin/org/${ids.lagosDepot}`).set(await as("ng.admin")).send({ status: "inactive" })).status).toBe(409); // has live assets
    expect((await request(app).patch(`/api/admin/org/${ok.body.id}`).set(await as("ng.admin")).send({ status: "inactive" })).status).toBe(200);
  });
});

describe("bulk import", () => {
  it("validates without saving, then commits all-or-nothing", async () => {
    const good = "name,category,unit_code,risk,serial_number,owner_email\nImport laptop 1,device,LOS-DEP,low,IMP-001,ops.head@heirs.example\nImport laptop 2,device,LOS-DEP,low,IMP-002,ops.head@heirs.example\n";
    const v = await up("/api/import/assets?mode=validate", "ops.head", "assets.csv", csv(good));
    expect(v.body.status).toBe("validated"); expect(v.body.ok).toBe(2);
    expect((await db.query<any>(`SELECT count(*)::int n FROM assets WHERE name LIKE 'Import laptop%'`)).rows[0].n).toBe(0);
    const bad = good + "Import laptop 3,device,LOS-DEP,low,IMP-001,\nBad cat,spaceship,LOS-DEP,low,X1,\nOut of scope,device,TEM-YRD,low,X2,\n";
    const r = await up("/api/import/assets?mode=commit", "ops.head", "assets.csv", csv(bad));
    expect(r.body.status).toBe("rejected"); expect(r.body.failed).toBe(3);
    expect(r.body.results.find((x: any) => x.row === 4).message).toMatch(/Duplicate/); expect((await db.query<any>(`SELECT count(*)::int n FROM assets WHERE name LIKE 'Import laptop%'`)).rows[0].n).toBe(0);
    const c = await up("/api/import/assets?mode=commit", "ops.head", "assets.csv", csv(good)); expect(c.body.status).toBe("imported");
    expect((await db.query<any>(`SELECT count(*)::int n FROM assets WHERE name LIKE 'Import laptop%'`)).rows[0].n).toBe(2);
    const p = await up("/api/import/assets?mode=commit&policy=skip_invalid", "ops.head", "assets.csv", csv(bad.replace(/IMP-00[12]/g, (m) => m + "B")));
    expect(p.body.status).toBe("partial"); expect(p.body.ok).toBeGreaterThanOrEqual(2);
  });
  it("imports from a real .xlsx workbook and tracks batches / error report", async () => {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("s");
    ws.addRow(["name", "category", "unit_code", "risk", "serial_number"]); ws.addRow(["Excel scanner", "device", "LOS-DEP", "low", "XL-1"]); ws.addRow(["", "device", "LOS-DEP", "low", "XL-2"]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const r = await up("/api/import/assets?mode=commit&policy=skip_invalid", "ops.head", "assets.xlsx", buf);
    expect(r.body.ok).toBe(1); expect(r.body.failed).toBe(1);
    const list = (await request(app).get("/api/import/batches").set(await as("ops.head"))).body; expect(list.length).toBeGreaterThan(0);
    expect((await request(app).get("/api/import/batches").set(await as("custodian"))).body.every((b: any) => b.by === "Tunde Custodian")).toBe(true);
    const rep = await request(app).get(`/api/import/batches/${r.body.batchId}/report?format=csv`).set(await as("ops.head")); expect(rep.text).toContain("error");
    expect((await request(app).get(`/api/import/batches/${r.body.batchId}`).set(await as("custodian"))).status).toBe(400);
  });
  it("rejects non csv/xlsx uploads and oversized batches", async () => {
    expect((await up("/api/import/assets", "ops.head", "assets.pdf", Buffer.from("%PDF-1.4 x"))).status).toBe(415);
    expect((await up("/api/import/users", "ops.head", "u.xlsx", csv("not,a,zip"))).status).toBe(415);
    const many = "name,category,unit_code,serial_number\n" + Array.from({ length: 1001 }, (_, i) => `A${i},device,LOS-DEP,S${i}`).join("\n");
    expect((await up("/api/import/assets", "ops.head", "big.csv", csv(many))).status).toBe(400);
  });
  it("bulk-creates users, supports multiple roles per email, returns temp passwords once, and never stores them", async () => {
    const f = "email,name,role,unit_code\nbulk1@heirs.example,Bulk One,custodian,LOS-DEP\nbulk1@heirs.example,Bulk One,approver,LOS-OPS\nbulk2@heirs.example,Bulk Two,global_admin,LOS-DEP\nnot-an-email,Bad,custodian,LOS-DEP\n";
    const r = await up("/api/import/users?mode=commit&policy=skip_invalid", "ops.head", "users.csv", csv(f));
    expect(r.body.ok).toBe(2); expect(r.body.failed).toBe(2); expect(r.body.results[0].temporaryPassword).toBeTruthy();
    const login = await request(app).post("/api/auth/login").send({ email: "bulk1@heirs.example", password: r.body.results[0].temporaryPassword }); expect(login.status).toBe(200);
    const stored = (await request(app).get(`/api/import/batches/${r.body.batchId}`).set(await as("ops.head"))).body; expect(JSON.stringify(stored)).not.toContain(r.body.results[0].temporaryPassword);
  });
  it("serves templates in csv and xlsx", async () => {
    const t = await request(app).get("/api/import/template/assets?category=chemical&format=csv").set(await as("ops.head")); expect(t.text).toContain("batchNumber");
    const x = await request(app).get("/api/import/template/users?format=xlsx").set(await as("ops.head")).buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
    expect(x.body.subarray(0, 2).toString()).toBe("PK");
  });
});

describe("downloads", () => {
  const bin = (r: any) => r.buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on("data", (d: Buffer) => c.push(d)); res.on("end", () => cb(null, Buffer.concat(c))); });
  it("exports assets as CSV, XLSX and PDF within scope", async () => {
    const csvR = await request(app).get("/api/assets/export?format=csv").set(await as("custodian")); expect(csvR.status).toBe(403); // custodians have no export right
    const c = await request(app).get("/api/assets/export?format=csv").set(await as("ng.admin")); expect(c.text).toContain("Asset no."); expect(c.text).not.toContain("GH-");
    const x = await bin(request(app).get("/api/assets/export?format=xlsx").set(await as("ng.admin"))); expect(x.body.subarray(0, 2).toString()).toBe("PK");
    const p = await bin(request(app).get("/api/assets/export?format=pdf&category=licence").set(await as("ng.admin"))); expect(p.body.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await request(app).get("/api/assets/export?format=docx").set(await as("ng.admin"))).status).toBe(400);
  });
  it("produces QR label PNG and a labels PDF", async () => {
    const a = (await request(app).get("/api/assets?q=Methanol").set(await as("custodian"))).body.rows[0];
    const png = await bin(request(app).get(`/api/assets/${a.id}/label.png`).set(await as("custodian"))); expect(png.body.subarray(1, 4).toString()).toBe("PNG");
    const pdf = await bin(request(app).get("/api/assets/labels.pdf?category=device").set(await as("custodian"))); expect(pdf.body.subarray(0, 5).toString()).toBe("%PDF-");
  });
  it("exports users in all three formats", async () => {
    for (const f of ["csv", "xlsx", "pdf"]) expect((await request(app).get(`/api/admin/users/export?format=${f}`).set(await as("ng.admin"))).status).toBe(200);
  });
});
