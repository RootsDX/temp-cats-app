import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";

let db: Db, app: any;
const PW = "Cats@2026!";
const login = async (email: string, password = PW) => { const r = await request(app).post("/api/auth/login").send({ email, password }); return `Bearer ${r.body.token}`; };
const call = (m: "get" | "post" | "put" | "patch", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
let sys: string, heirsId: string, fm: any, og2: any, fmAdmin: string, og2Admin: string;
const enter = async (clientId: string | null) => `Bearer ${(await call("post", "/system/portal", sys, { clientId })).body.token}`;

beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await loadDemoData(db); app = createApp(db); sys = await login("system@rootsdx.example"); heirsId = (await db.query<any>(`SELECT id FROM clients WHERE slug='heirs-energies'`)).rows[0].id; }, 180_000);
afterAll(async () => { await db.close(); });

describe("System Admin and clients", () => {
  it("only the System Admin sees the console; a client's Global Admin does not", async () => {
    const me = (await call("get", "/me", sys)).body; expect(me.isSystem).toBe(true); expect(me.portal).toBeNull();
    expect((await call("get", "/system/clients", sys)).status).toBe(200);
    const ga = await login("admin@heirs.example"); expect((await call("get", "/system/clients", ga)).status).toBe(403);
    expect((await call("post", "/system/clients", ga, { name: "X Co", sector: "fmcg", adminName: "X", adminEmail: "x@x.example" })).status).toBe(403);
    expect((await call("get", "/me", ga)).body.portal).toMatchObject({ name: "Heirs Energies", sector: "oil_gas" });
  });
  it("starts with one populated client, Heirs Energies, with Nigeria as its only country", async () => {
    const list = (await call("get", "/system/clients", sys)).body; expect(list).toHaveLength(1); expect(list[0]).toMatchObject({ name: "Heirs Energies", sector: "oil_gas", countryCount: 1 }); expect(list[0].assetCount).toBeGreaterThan(200);
    const t = await enter(heirsId); const org = (await db.query<any>(`SELECT o.name, o.type, p.name AS parent FROM org_units o LEFT JOIN org_units p ON p.id=o.parent_id WHERE o.client_id=$1`, [heirsId])).rows;
    expect(org.filter((o) => o.type === "country").map((o) => o.name)).toEqual(["Nigeria"]);
    const stations = org.filter((o) => o.parent === "OML 17").map((o) => o.name).sort();
    expect(stations).toEqual(["Agbada 1 Flow Station", "Agbada 2 Flow Station", "Nkali Flow Station", "Obigbo North Flow Station", "Sixth OML 17 Flow Station", "Umuechem Flow Station"]);
    expect(org.find((o) => o.name === "OML 17")!.parent).toBe("Rivers State"); expect(org.find((o) => o.name === "Rivers State")!.parent).toBe("Nigeria");
    expect((await call("get", "/assets?pageSize=5", t)).body.total).toBeGreaterThan(200);
    const b = (await call("get", "/admin/branding", t)).body; expect(b.logoUrl).toContain("/brand/heirs-logo.png"); expect(b.themeColor).toMatch(/^#[0-9A-F]{6}$/);
  });
  it("creates empty FMCG and Oil and gas clients, each with its own Global Admin", async () => {
    const a = await call("post", "/system/clients", sys, { name: "Zenith Foods", sector: "fmcg", adminName: "Zed Admin", adminEmail: "zed@zenith.example" }); expect(a.status).toBe(201); fm = a.body;
    const b = await call("post", "/system/clients", sys, { name: "Delta Offshore", sector: "oil_gas", adminName: "Dee Admin", adminEmail: "dee@delta.example" }); expect(b.status).toBe(201); og2 = b.body;
    expect((await call("post", "/system/clients", sys, { name: "zenith foods", sector: "fmcg", adminName: "Dup", adminEmail: "d@d.example" })).status).toBe(409);
    expect((await call("post", "/system/clients", sys, { name: "Bad Sector", sector: "retail", adminName: "Dup", adminEmail: "e@d.example" })).status).toBe(400);
    fmAdmin = await login("zed@zenith.example", fm.temporaryPassword); og2Admin = await login("dee@delta.example", og2.temporaryPassword);
    for (const t of [fmAdmin, og2Admin]) { expect((await call("get", "/me", t)).body.mustChangePassword).toBe(true); }
    await call("post", "/auth/change-password", fmAdmin, { current: fm.temporaryPassword, next: "Zenith#Strong2026" }); await call("post", "/auth/change-password", og2Admin, { current: og2.temporaryPassword, next: "Delta#Strong2026" });
    fmAdmin = await login("zed@zenith.example", "Zenith#Strong2026"); og2Admin = await login("dee@delta.example", "Delta#Strong2026");
    for (const t of [fmAdmin, og2Admin]) { expect((await call("get", "/assets", t)).body.total).toBe(0); expect((await call("get", "/org", t)).body.length ?? 1).toBeLessThanOrEqual(1); }
    expect((await db.query<any>(`SELECT count(*)::int n FROM org_units WHERE client_id=$1`, [og2.id])).rows[0].n).toBe(1); // only its root
  });
  it("shows no data from another client", async () => {
    const heirsAsset = (await db.query<any>(`SELECT a.id FROM assets a LIMIT 1`)).rows[0].id;
    expect((await call("get", `/assets/${heirsAsset}`, fmAdmin)).status).toBeGreaterThanOrEqual(403);
    expect((await call("get", `/assets/${heirsAsset}/audit`, og2Admin)).status).toBeGreaterThanOrEqual(403);
    const users = (await call("get", "/admin/users", fmAdmin)).body; const emails = (users.rows ?? users).map((u: any) => u.email); expect(emails).toEqual(["zed@zenith.example"]);
    const heirsUsers = (await call("get", "/admin/users", await login("admin@heirs.example"))).body; expect(JSON.stringify(heirsUsers)).not.toContain("zenith");
    expect(JSON.stringify((await call("get", "/audit", fmAdmin)).body)).not.toContain("heirs.example");
    expect((await call("get", "/admin/webhooks", fmAdmin)).body).toEqual([]);
    expect((await call("get", "/admin/countries", fmAdmin)).body).toEqual([]);
  });
  it("gives each client the categories for its sector, and its own", async () => {
    const names = async (t: string) => (await call("get", "/categories", t)).body.map((c: any) => c.id);
    const fmc = await names(fmAdmin), ogc = await names(og2Admin);
    expect(fmc.some((c: string) => c.startsWith("fm_"))).toBe(true); expect(fmc.some((c: string) => c.startsWith("og_"))).toBe(false);
    expect(ogc.some((c: string) => c.startsWith("og_"))).toBe(true); expect(ogc.some((c: string) => c.startsWith("fm_"))).toBe(false);
    const mk = await call("post", "/admin/categories", fmAdmin, { id: "zenith_vat", name: "Mixing vat", fields: [], requiresExpiry: false, obligations: [] }); expect(mk.status).toBe(201);
    expect(await names(fmAdmin)).toContain("zenith_vat"); expect(await names(og2Admin)).not.toContain("zenith_vat"); expect(await names(await login("admin@heirs.example"))).not.toContain("zenith_vat");
    expect((await call("put", "/admin/categories/og_pressure", await login("admin@heirs.example"), { id: "og_pressure", name: "Hacked", fields: [], requiresExpiry: false, obligations: [] })).status).toBe(404); // shared catalogue is not editable by a client
  });
  it("keeps branding and theme colour per client, accepting any hex colour", async () => {
    expect((await call("patch", "/admin/branding", await enter(fm.id), { themeColor: "#7c3aed" })).status).toBe(200);
    expect((await call("patch", "/admin/branding", await enter(fm.id), { themeColor: "purple" })).status).toBe(400);
    expect((await call("patch", "/admin/branding", fmAdmin, { themeColor: "#000000" })).status).toBe(403); // the client's own Global Admin cannot change branding
    expect((await call("get", "/me", fmAdmin)).body.themeColor).toBe("#7C3AED");
    expect((await call("get", "/me", og2Admin)).body.themeColor).toBeNull(); expect((await call("get", "/me", await login("admin@heirs.example"))).body.themeColor).not.toBe("#7C3AED");
    expect((await request(app).get("/api/branding?portal=zenith-foods")).body.themeColor).toBe("#7C3AED"); expect((await request(app).get("/api/branding?portal=heirs-energies")).body.logoUrl).toContain("/brand/heirs-logo.png");
  });
  it("keeps settings per client", async () => {
    expect((await call("put", "/admin/alert-settings", fmAdmin, { thresholds: [90, 30, 0], escalateAfterDays: [2, 4], emailEnabled: false, smsEnabled: false, maintenanceLeadDays: 3 })).status).toBeLessThan(300);
    expect((await call("get", "/admin/alert-settings", og2Admin)).body.settings.thresholds).not.toEqual([0, 30, 90]);
  });
  it("lets only the System Admin add countries to a client", async () => {
    const body = { name: "Ghana", code: "gh", currency: "ghs", timezone: "Africa/Accra" };
    expect((await call("post", "/admin/countries", fmAdmin, body)).status).toBe(403);
    expect((await call("post", `/system/clients/${fm.id}/countries`, fmAdmin, body)).status).toBe(403);
    expect((await call("post", `/system/clients/${fm.id}/countries`, sys, body)).status).toBe(201);
    expect((await call("post", `/system/clients/${fm.id}/countries`, sys, body)).status).toBe(409);
    expect((await call("post", `/system/clients/${og2.id}/countries`, sys, { ...body, name: "Ghana" })).status).toBe(201); // same code, another client: allowed
    expect((await call("get", "/admin/countries", fmAdmin)).body.map((c: any) => c.code)).toEqual(["GH"]);
    expect((await call("get", "/system/clients", sys)).body.find((c: any) => c.name === "Heirs Energies").countryCount).toBe(1);
  });
  it("lets the System Admin switch portals and return to the console", async () => {
    const f = await enter(fm.id); expect((await call("get", "/me", f)).body.portal).toMatchObject({ name: "Zenith Foods", sector: "fmcg" });
    expect((await call("get", "/assets", f)).body.total).toBe(0);
    const h = await enter(heirsId); expect((await call("get", "/assets", h)).body.total).toBeGreaterThan(200);
    const back = await enter(null); expect((await call("get", "/me", back)).body.portal).toBeNull(); expect((await call("get", "/assets", back)).body.total).toBe(0);
    expect((await call("post", "/system/portal", fmAdmin, { clientId: heirsId })).status).toBe(403);
  });
  it("blocks sign-in work for a suspended client", async () => {
    expect((await call("put", `/system/clients/${og2.id}/status`, sys, { status: "suspended" })).status).toBe(200);
    expect((await call("get", "/assets", og2Admin)).status).toBe(403);
    await call("put", `/system/clients/${og2.id}/status`, sys, { status: "active" }); expect((await call("get", "/assets", og2Admin)).status).toBe(200);
  });
});

describe("asset Status history", () => {
  it("returns the status history of an individual asset", async () => {
    const t = await login("admin@heirs.example"); const a = (await call("get", "/assets?pageSize=1", t)).body.rows[0];
    const r = await call("get", `/assets/${a.id}/audit`, t); expect(r.status).toBe(200); expect(Array.isArray(r.body)).toBe(true); expect(r.body.length).toBeGreaterThan(0);
  });
});
