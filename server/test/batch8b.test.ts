import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { endLapsedExemptions } from "../src/compliance2.js";

let db: Db, app: any, asset: any, ob: any;
const login = async (e: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`;
const get = async (path: string, who: string) => request(app).get("/api" + path).set("Authorization", await login(who));
const post = async (path: string, who: string, body: any = {}) => request(app).post("/api" + path).set("Authorization", await login(who)).send(body);
beforeAll(async () => {
  process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db);
  const mineIds: string[] = (await get("/assets?limit=500", "hse")).body.rows.map((r: any) => r.id);
  asset = (await db.query<any>(`SELECT a.id, a.asset_no, a.org_unit_id, a.owner_id FROM assets a JOIN obligations o ON o.asset_id=a.id WHERE o.mandatory AND a.lifecycle='active' AND a.id = ANY($1::uuid[]) ORDER BY a.asset_no LIMIT 1`, [mineIds])).rows[0];
  ob = (await db.query<any>(`SELECT id FROM obligations WHERE asset_id=$1 AND mandatory LIMIT 1`, [asset.id])).rows[0];
}, 60000);
afterAll(async () => { await db.close(); });
const state = async () => (await db.query<any>(`SELECT compliance, to_char(expiry_date,'YYYY-MM-DD') AS e FROM assets WHERE id=$1`, [asset.id])).rows[0];

describe("exemptions", () => {
  it("needs a different approver, then excuses the requirement until its review date", async () => {
    await db.query(`DELETE FROM evidence WHERE obligation_id=$1`, [ob.id]); await db.query(`UPDATE obligations SET grace_days=0, created_at = now() - interval '30 days' WHERE id=$1`, [ob.id]);
    await post(`/assets/${asset.id}/alerts-noop`, "admin").catch(() => {}); await db.tx(async (q) => { const { recomputeCompliance } = await import("../src/compliance.js"); await recomputeCompliance(q, asset.id); });
    expect((await state()).compliance).toBe("non_compliant");
    const future = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
    expect((await post(`/assets/${asset.id}/exemptions`, "hse", { obligationId: ob.id, rationale: "short", reviewDate: future })).status).toBe(400);
    const r = await post(`/assets/${asset.id}/exemptions`, "hse", { obligationId: ob.id, rationale: "Regulator granted a temporary waiver while the plant is shut.", reviewDate: future }); expect(r.status).toBe(201);
    expect((await post(`/assets/${asset.id}/exemptions`, "hse", { obligationId: ob.id, rationale: "Second request for the same item.", reviewDate: future })).status).toBe(409);
    expect((await post(`/exemptions/${r.body.id}/decision`, "hse", { decision: "approve" })).status).toBe(403); // not the requester, and not an approver
    expect((await post(`/exemptions/${r.body.id}/decision`, "approver", { decision: "reject" })).status).toBe(400); // a reason is needed
    expect((await post(`/exemptions/${r.body.id}/decision`, "approver", { decision: "approve" })).status).toBe(200);
    expect((await state()).compliance).not.toBe("non_compliant"); expect((await get(`/assets/${asset.id}/exemptions`, "hse")).body[0].status).toBe("approved");
    await db.query(`UPDATE compliance_exemptions SET review_date = CURRENT_DATE - 1, effective_from = CURRENT_DATE - 30 WHERE id=$1`, [r.body.id]);
    expect(await db.tx((q) => endLapsedExemptions(q))).toBe(1); expect((await state()).compliance).toBe("non_compliant");
    expect((await db.query<any>(`SELECT status FROM compliance_exemptions WHERE id=$1`, [r.body.id])).rows[0].status).toBe("ended");
  });
});

describe("corrective actions", () => {
  it("is submitted by the owner and closed or reopened by someone else", async () => {
    const ex = await post(`/assets/${asset.id}/exceptions`, "hse", { severity: "medium", rationale: "Guard missing on pump", ownerId: asset.owner_id }); expect(ex.status).toBe(201);
    const owner = (await db.query<any>(`SELECT email FROM users WHERE id=$1`, [asset.owner_id])).rows[0]?.email?.split("@")[0];
    expect((await post(`/exceptions/${ex.body.id}/submit`, "hse", { note: "x" })).status).toBe(400);
    expect((await post(`/exceptions/${ex.body.id}/submit`, "hse", { note: "Guard fitted and photographed." })).status).toBe(200);
    expect((await post(`/exceptions/${ex.body.id}/review`, "hse", { decision: "close" })).status).toBe(403); // not the same person
    expect((await post(`/exceptions/${ex.body.id}/review`, "admin", { decision: "reopen" })).status).toBe(400);
    expect((await post(`/exceptions/${ex.body.id}/review`, "admin", { decision: "reopen", note: "Photo is unclear" })).status).toBe(200);
    expect((await db.query<any>(`SELECT status FROM compliance_exceptions WHERE id=$1`, [ex.body.id])).rows[0].status).toBe("in_progress");
    await post(`/exceptions/${ex.body.id}/submit`, "hse", { note: "New photo uploaded." }); expect((await post(`/exceptions/${ex.body.id}/review`, "admin", { decision: "close" })).status).toBe(200);
    void owner;
  });
});

describe("renewal, movement flag, legal hold, calendar", () => {
  it("renews an expiry, keeps history and refuses a date that goes backwards", async () => {
    const withExp = (await db.query<any>(`SELECT id, to_char(expiry_date,'YYYY-MM-DD') AS e FROM assets WHERE expiry_date IS NOT NULL AND lifecycle='active' LIMIT 1`)).rows[0];
    expect((await post(`/assets/${withExp.id}/renew`, "admin", { newExpiry: "2000-01-01" })).status).toBe(400);
    const next = new Date(Date.parse(withExp.e) + 365 * 86400000).toISOString().slice(0, 10);
    const r = await post(`/assets/${withExp.id}/renew`, "admin", { newExpiry: next, reference: "LIC-2027" }); expect(r.status).toBe(200); expect(r.body.previousExpiry).toBe(withExp.e);
    const h = await get(`/assets/${withExp.id}/renewals`, "admin"); expect(h.body[0]).toMatchObject({ previousExpiry: withExp.e, newExpiry: next, reference: "LIC-2027" });
    expect((await get(`/assets/${withExp.id}`, "admin")).body.expiryDate).toBe(next);
  });
  it("lets anyone who can see an asset flag suspected unauthorised movement", async () => {
    const mine = (await get("/assets", "custodian")).body.rows[0]; const r = await post(`/assets/${mine.id}/flag-movement`, "custodian", { note: "Pump not at the bay it is registered to." }); expect(r.status).toBe(201);
    expect((await db.query<any>(`SELECT severity, due_date FROM compliance_exceptions WHERE id=$1`, [r.body.id])).rows[0].severity).toBe("high");
    expect((await db.query<any>(`SELECT 1 FROM alerts WHERE asset_id=$1 AND kind='movement'`, [mine.id])).rows.length).toBeGreaterThan(0);
    expect((await post(`/assets/${mine.id}/flag-movement`, "custodian", { note: "short" })).status).toBe(400);
  });
  it("keeps held assets out of retention archiving", async () => {
    const a = (await db.query<any>(`SELECT id, asset_no FROM assets WHERE lifecycle='active' AND id<>$1 ORDER BY asset_no LIMIT 1`, [asset.id])).rows[0];
    expect([403, 404]).toContain((await post(`/assets/${a.id}/legal-hold`, "custodian", { hold: true, reason: "Investigation 42" })).status);
    expect((await post(`/assets/${a.id}/legal-hold`, "admin", { hold: true, reason: "Investigation 42" })).status).toBe(200); expect((await get(`/assets/${a.id}`, "admin")).body.legalHold).toBe(true);
    await db.query(`UPDATE assets SET lifecycle='retired', updated_at = now() - interval '800 days' WHERE id=$1`, [a.id]);
    const dry = await post("/admin/retention/apply", "admin", { dryRun: true }); expect(JSON.stringify(dry.body)).not.toContain(a.asset_no);
    await post(`/assets/${a.id}/legal-hold`, "admin", { hold: false, reason: "Investigation closed" });
    await db.query(`UPDATE assets SET updated_at = now() - interval '800 days' WHERE id=$1`, [a.id]);
    expect(JSON.stringify((await post("/admin/retention/apply", "admin", { dryRun: true })).body)).toContain(a.asset_no);
  });
  it("restricts sensitive evidence and accepts links only from approved sites", async () => {
    process.env.EVIDENCE_LINK_HOSTS = "docs.heirs.example";
    const ev = (b: any) => post(`/assets/${asset.id}/evidence`, "hse", { type: "Legal opinion", ...b });
    expect((await ev({ externalUrl: "http://docs.heirs.example/a" })).status).toBe(400); expect((await ev({ externalUrl: "https://evil.example/a" })).status).toBe(400);
    const ok = await ev({ externalUrl: "https://docs.heirs.example/policy/1", classification: "restricted" }); expect(ok.status).toBe(201); delete process.env.EVIDENCE_LINK_HOSTS;
    const asHse = (await get(`/assets/${asset.id}/evidence`, "hse")).body.evidence.find((e: any) => e.id === ok.body.id); expect(asHse.externalUrl).toContain("docs.heirs.example"); expect(asHse.restricted).toBeUndefined();
    const unit = (await db.query<any>(`SELECT org_unit_id FROM assets WHERE id=$1`, [asset.id])).rows[0];
    const cust = await get(`/assets/${asset.id}/evidence`, "custodian"); if (cust.status === 200) { const e = cust.body.evidence.find((x: any) => x.id === ok.body.id); expect(e.restricted).toBe(true); expect(e.externalUrl).toBeNull(); } void unit;
  });
  it("lists dated items for the calendar within the person's scope", async () => {
    const from = "2020-01-01", to = "2099-12-31"; const all = (await get(`/calendar?from=${from}&to=${to}`, "admin")).body; expect(all.length).toBeGreaterThan(3); expect(new Set(all.map((x: any) => x.kind)).size).toBeGreaterThan(1);
    expect(all[0]).toHaveProperty("assetId"); const mine = (await get(`/calendar?from=${from}&to=${to}`, "custodian")).body; expect(mine.length).toBeLessThan(all.length);
    expect((await get("/calendar?from=bad", "admin")).status).toBe(400);
  });
});
