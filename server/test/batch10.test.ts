import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { runFullScan } from "../src/scan.js";
import { runDigests } from "../src/alerts2.js";

let db: Db, app: any;
const tok: Record<string, string> = {};
const login = async (e: string) => (tok[e] ??= `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`);
const get = async (p: string, who: string) => request(app).get("/api" + p).set("Authorization", await login(who));
const send = async (m: "post" | "put" | "patch" | "delete", p: string, who: string, body: any = {}) => (request(app) as any)[m]("/api" + p).set("Authorization", await login(who)).send(body);
const uid = async (e: string) => (await db.query<any>(`SELECT id FROM users WHERE email=$1`, [`${e}@heirs.example`])).rows[0].id;
const today = new Date().toISOString().slice(0, 10);
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db); await db.tx((q) => runFullScan(q, today)); }, 60000);
afterAll(async () => { await db.close(); });
const mine = async (who: string, extra = "") => (await get(`/alerts${extra}`, who)).body as any[];

describe("alert snooze and assignment", () => {
  it("snoozes with a reason, hides the alert, caps critical ones, and brings it back", async () => {
    const list = await mine("custodian"); expect(list.length).toBeGreaterThan(0);
    const a = list.find((x) => x.severity !== "critical" && x.state !== "resolved") ?? list[0];
    expect((await send("post", `/alerts/${a.id}/snooze`, "custodian", { days: 3 })).status).toBe(400); // reason needed
    expect((await send("post", `/alerts/${a.id}/snooze`, "custodian", { days: 30, reason: "Waiting for part" })).status).toBe(400);
    expect((await send("post", `/alerts/${a.id}/snooze`, "hse", { days: 2, reason: "Not mine to snooze" })).status).toBeGreaterThanOrEqual(403);
    expect((await send("post", `/alerts/${a.id}/snooze`, "custodian", { days: 2, reason: "Waiting for the supplier" })).status).toBe(200);
    expect((await mine("custodian")).some((x) => x.id === a.id)).toBe(false);
    expect((await mine("custodian", "?snoozed=only")).find((x) => x.id === a.id).snoozeReason).toBe("Waiting for the supplier");
    expect((await mine("custodian", "?snoozed=include")).some((x) => x.id === a.id)).toBe(true);
    await db.query(`UPDATE alerts SET snoozed_until = now() - interval '1 minute' WHERE id=$1`, [a.id]); expect((await mine("custodian")).some((x) => x.id === a.id)).toBe(true);
    await send("post", `/alerts/${a.id}/snooze`, "custodian", { days: 2, reason: "Again" }); expect((await send("post", `/alerts/${a.id}/unsnooze`, "custodian")).status).toBe(200); expect((await mine("custodian")).some((x) => x.id === a.id)).toBe(true);
  });
  it("limits critical alerts to 3 days", async () => {
    const crit = (await db.query<any>(`SELECT id FROM alerts WHERE severity='critical' AND state<>'resolved' LIMIT 1`)).rows[0]; if (!crit) return;
    expect((await send("post", `/alerts/${crit.id}/snooze`, "admin", { days: 5, reason: "Need time" })).body.error?.message).toMatch(/at most 3 days/);
  });
  it("does not escalate a snoozed alert", async () => {
    const a = (await db.query<any>(`SELECT id FROM alerts WHERE state='new' AND level=0 AND kind IN ('expiry','expired') LIMIT 1`)).rows[0]; if (!a) return;
    await db.query(`UPDATE alerts SET created_at = now() - interval '10 days', snoozed_until = now() + interval '2 days' WHERE id=$1`, [a.id]);
    await db.tx((q) => runFullScan(q, today)); expect((await db.query<any>(`SELECT 1 FROM alerts WHERE dedupe_key LIKE $1`, [`esc:${a.id}%`])).rows.length).toBe(0);
    await db.query(`UPDATE alerts SET snoozed_until=NULL WHERE id=$1`, [a.id]); await db.tx((q) => runFullScan(q, today)); expect((await db.query<any>(`SELECT 1 FROM alerts WHERE dedupe_key LIKE $1`, [`esc:${a.id}%`])).rows.length).toBeGreaterThan(0);
  });
  it("assigns to someone in scope who can then see and acknowledge it", async () => {
    const a = (await mine("custodian")).find((x) => x.state === "new"); expect(a).toBeTruthy();
    const ph = await uid("ph.custodian"), hse = await uid("hse");
    expect((await send("post", `/alerts/${a.id}/assign`, "custodian", { userId: ph })).status).toBeGreaterThanOrEqual(400); // different country: out of scope
    expect((await send("post", `/alerts/${a.id}/assign`, "custodian", { userId: hse, note: "Please chase the certificate" })).status).toBe(200);
    expect((await mine("hse")).find((x) => x.id === a.id)?.assigneeName).toBeTruthy();
    expect((await send("post", `/alerts/${a.id}/ack`, "hse")).status).toBe(200);
    expect((await send("post", `/alerts/${a.id}/assign`, "custodian", { userId: null })).status).toBe(200);
  });
});

describe("grouping and daily digest", () => {
  it("groups alerts by asset, worst severity first", async () => {
    const g = await mine("admin", "?all=true&group=asset"); expect(g.length).toBeGreaterThan(0); expect(g[0]).toHaveProperty("alerts"); expect(g[0].count).toBe(g[0].alerts.length);
    const rank: any = { critical: 0, high: 1, medium: 2, low: 3 }; for (let i = 1; i < g.length; i++) expect(rank[g[i - 1].worst]).toBeLessThanOrEqual(rank[g[i].worst]);
  });
  it("holds non-critical emails for people on the digest and sends one summary", async () => {
    const id = await uid("custodian"); const email = "custodian@heirs.example";
    expect((await send("put", "/me/notifications", "custodian", { emailEnabled: true, smsEnabled: false, digest: true })).status).toBe(200);
    expect((await get("/me/notifications", "custodian")).body.digest).toBe(true);
    await db.query(`DELETE FROM notifications WHERE to_addr=$1`, [email]); await db.query(`UPDATE alerts SET digested_at=NULL WHERE recipient_id=$1`, [id]);
    const asset = (await db.query<any>(`SELECT a.id FROM assets a JOIN custody_records c ON c.asset_id=a.id WHERE c.custodian_id=$1 LIMIT 1`, [id])).rows[0];
    const { createAlert } = await import("../src/alerts.js");
    await db.tx(async (q) => { await createAlert(q, { assetId: asset.id, kind: "expiry", severity: "medium", message: "Digest test medium", recipientIds: [id], dedupeBase: "digest-test-1" }); await createAlert(q, { assetId: asset.id, kind: "expiry", severity: "critical", message: "Digest test critical", recipientIds: [id], dedupeBase: "digest-test-2" }); });
    const sent = (await db.query<any>(`SELECT subject FROM notifications WHERE to_addr=$1`, [email])).rows.map((r: any) => r.subject);
    expect(sent.some((s: string) => /Digest test critical/.test(s))).toBe(true); expect(sent.some((s: string) => /Digest test medium/.test(s))).toBe(false);
    await db.query(`UPDATE alerts SET digested_at=now() WHERE recipient_id=$1 AND message NOT LIKE 'Digest test%'`, [id]);
    const r = await db.tx((q) => runDigests(q, today, true)); expect(r.digests).toBeGreaterThanOrEqual(1);
    const dig = (await db.query<any>(`SELECT subject, body FROM notifications WHERE to_addr=$1 AND subject LIKE '%Daily digest%'`, [email])).rows; expect(dig.length).toBe(1); expect(dig[0].body).toContain("Digest test medium"); expect(dig[0].body).not.toContain("Digest test critical");
    const again = await db.tx((q) => runDigests(q, today, true)); expect(again.alerts).toBe(0);
    expect((await db.tx((q) => runDigests(q, today))).skipped).toBe(true);
  });
});

describe("spares and warranty", () => {
  let site: string, part: string, asset: string;
  beforeAll(async () => { site = (await db.query<any>(`SELECT ra.scope_unit_id AS id FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE u.email='custodian@heirs.example' AND ra.role='custodian' LIMIT 1`)).rows[0].id; asset = (await get("/assets", "custodian")).body.rows[0].id; });
  it("creates parts, enforces scope and unique SKU", async () => {
    const body = { sku: "BRG-6204", name: "Bearing 6204", orgUnitId: site, quantity: 10, reorderLevel: 4, unit: "each" };
    expect((await send("post", "/spares", "auditor", body)).status).toBe(403);
    const r = await send("post", "/spares", "admin", body); expect(r.status).toBe(201); part = r.body.id;
    expect((await send("post", "/spares", "admin", { ...body, sku: "brg-6204" })).status).toBe(409);
    expect((await get("/spares?q=bearing", "admin")).body[0]).toMatchObject({ sku: "BRG-6204", quantity: 10, low: false });
  });
  it("tracks stock, refuses to go negative and flags low stock once", async () => {
    const issue = (n: number, extra: any = {}) => send("post", `/spares/${part}/move`, "admin", { kind: "issue", quantity: n, assetId: asset, ...extra });
    expect((await send("post", `/spares/${part}/move`, "admin", { kind: "issue", quantity: 1 })).status).toBe(400);
    expect((await send("post", `/spares/${part}/move`, "admin", { kind: "adjust", quantity: -1 })).status).toBe(400);
    expect((await issue(20)).status).toBe(409);
    await db.query(`DELETE FROM notifications WHERE subject LIKE '%Low stock%'`);
    expect((await issue(6)).body.balance).toBe(4);
    expect((await get("/spares?low=true", "admin")).body.map((p: any) => p.sku)).toContain("BRG-6204");
    let n1 = 0; for (let i = 0; i < 40 && n1 === 0; i++) { n1 = (await db.query<any>(`SELECT count(*)::int AS n FROM notifications WHERE subject LIKE '%Low stock%'`)).rows[0].n; if (!n1) await new Promise((r) => setTimeout(r, 100)); } expect(n1).toBeGreaterThan(0);
    await issue(1); expect((await db.query<any>(`SELECT count(*)::int AS n FROM notifications WHERE subject LIKE '%Low stock%'`)).rows[0].n).toBe(n1); // no repeat
    expect((await send("post", `/spares/${part}/move`, "admin", { kind: "receive", quantity: 20, reason: "PO 4411" })).body.balance).toBe(23);
    expect((await get("/spares?low=true", "admin")).body.map((p: any) => p.sku)).not.toContain("BRG-6204");
    const mv = (await get(`/spares/${part}/movements`, "admin")).body; expect(mv.map((m: any) => m.kind)).toEqual(["receive", "issue", "issue", "receive"]); expect(mv[0].balance).toBe(23);
  });
  it("links compatible parts to an asset", async () => {
    expect((await send("post", `/assets/${asset}/spares`, "admin", { partId: part, qtyPer: 2 })).status).toBe(200);
    expect((await get(`/assets/${asset}/spares`, "admin")).body[0]).toMatchObject({ sku: "BRG-6204", qtyPer: 2 });
    await send("post", `/assets/${asset}/spares`, "admin", { partId: part, remove: true }); expect((await get(`/assets/${asset}/spares`, "admin")).body.length).toBe(0);
  });
  it("records a warranty, alerts as it nears its end, and shows on the calendar", async () => {
    const end = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
    expect((await send("put", `/assets/${asset}/warranty`, "auditor", { warrantyEnd: end })).status).toBeGreaterThanOrEqual(403);
    expect((await send("put", `/assets/${asset}/warranty`, "admin", { warrantyEnd: end, provider: "Acme Pumps", reference: "W-77" })).status).toBe(200);
    const a = (await get(`/assets/${asset}`, "admin")).body; expect(a).toMatchObject({ warrantyEnd: end, warrantyProvider: "Acme Pumps" });
    await db.tx((q) => runFullScan(q, today)); expect((await db.query<any>(`SELECT 1 FROM alerts WHERE asset_id=$1 AND kind='warranty'`, [asset])).rows.length).toBeGreaterThan(0);
    await db.tx((q) => runFullScan(q, today)); expect((await db.query<any>(`SELECT count(*)::int AS n FROM alerts WHERE asset_id=$1 AND kind='warranty'`, [asset])).rows[0].n).toBeLessThanOrEqual(2); // idempotent
    expect((await get(`/calendar?from=${today}&to=${end}`, "admin")).body.some((x: any) => x.kind === "warranty_end" && x.assetId === asset)).toBe(true);
    expect((await send("put", `/assets/${asset}/warranty`, "admin", { warrantyEnd: null })).status).toBe(200);
    expect((await db.query<any>(`SELECT 1 FROM alerts WHERE asset_id=$1 AND kind='warranty' AND state<>'resolved'`, [asset])).rows.length).toBe(0);
  });
});
