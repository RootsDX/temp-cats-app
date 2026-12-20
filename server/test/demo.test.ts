import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { createApp } from "../src/app.js";
import { verifyChain, sealPending } from "../src/auditseal.js";

let db: Db, app: any, res: any;
beforeAll(async () => { db = await openDb(); await db.exec(SCHEMA); res = await loadDemoData(db); app = createApp(db); }, 120_000);
afterAll(async () => { await db.close(); });
const n = async (sql: string) => Number((await db.query<any>(sql)).rows[0].n);

describe("demo data", () => {
  it("loads a realistic, varied dataset", async () => {
    expect(res.loaded).toBe(true); expect(res.assets).toBeGreaterThan(230);
    expect(await n(`SELECT count(*) AS n FROM assets`)).toBeGreaterThan(230);
    expect(await n(`SELECT count(DISTINCT category) AS n FROM assets`)).toBeGreaterThanOrEqual(8);
    expect(await n(`SELECT count(*) AS n FROM users`)).toBeGreaterThan(18);
    for (const s of ["compliant", "at_risk", "non_compliant"]) expect(await n(`SELECT count(*) AS n FROM assets WHERE compliance='${s}'`)).toBeGreaterThan(15);
    expect(await n(`SELECT count(*) AS n FROM assets WHERE compliance='compliant'`)).toBeGreaterThan(120); // mostly healthy, like a well-run estate
    for (const l of ["active", "draft", "pending_review", "suspended", "retired"]) expect(await n(`SELECT count(*) AS n FROM assets WHERE lifecycle='${l}'`)).toBeGreaterThan(3);
    expect(await n(`SELECT count(*) AS n FROM alerts`)).toBeGreaterThan(30);
    expect(await n(`SELECT count(*) AS n FROM maintenance_plans`)).toBeGreaterThan(40);
    expect(await n(`SELECT count(*) AS n FROM work_orders WHERE status IN ('open','in_progress')`)).toBeGreaterThan(5);
    expect(await n(`SELECT count(*) AS n FROM spare_parts`)).toBeGreaterThan(20);
    expect(await n(`SELECT count(*) AS n FROM transfers WHERE state='requested'`)).toBeGreaterThan(2);
    expect(await n(`SELECT count(*) AS n FROM audit_events`)).toBeGreaterThan(800);
  });
  it("keeps data consistent", async () => {
    expect(await n(`SELECT count(*) AS n FROM (SELECT asset_no FROM assets GROUP BY 1 HAVING count(*)>1) x`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM assets a WHERE NOT EXISTS (SELECT 1 FROM custody_records c WHERE c.asset_id=a.id)`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM (SELECT 1 FROM chemical_transactions GROUP BY asset_id HAVING sum(quantity) < 0) x`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM assets WHERE country_id IS NULL OR org_unit_id IS NULL`)).toBe(0);
    expect((await db.query<any>(`SELECT 1 FROM alerts WHERE kind='storage_conflict'`)).rows.length).toBeGreaterThan(0);
  });
  it("is repeatable and does not duplicate", async () => {
    const again = await loadDemoData(db); expect(again.loaded).toBe(false);
    expect(await n(`SELECT count(*) AS n FROM assets`)).toBeGreaterThan(230);
  });
  it("works through the app: sign-in, filtered list, analytics, audit integrity", async () => {
    const login = await request(app).post("/api/auth/login").send({ email: "segun.balogun@heirs.example", password: "Cats@2026!" }); expect(login.status).toBe(200);
    const mine = await request(app).get("/api/assets?pageSize=100").set("Authorization", `Bearer ${login.body.token}`); expect(mine.status).toBe(200);
    expect(mine.body.total).toBeGreaterThan(10); // Agbada 1 only
    const a = await request(app).post("/api/auth/login").send({ email: "admin@heirs.example", password: "Cats@2026!" }); const t = `Bearer ${a.body.token}`;
    expect((await request(app).get("/api/dashboard").set("Authorization", t)).status).toBe(200);
    expect((await request(app).get("/api/analytics").set("Authorization", t)).status).toBe(200);
    await sealPending(db, 0); expect((await verifyChain(db)).ok).toBe(true);
  });
});
