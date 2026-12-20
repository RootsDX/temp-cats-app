import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { endLapsedDelegations } from "../src/delegations.js";

let db: Db, app: any; const tok: Record<string, string> = {};
const login = async (e: string, fresh = false) => { if (fresh) delete tok[e]; return (tok[e] ??= `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`); };
const get = async (p: string, who: string) => request(app).get("/api" + p).set("Authorization", await login(who));
const send = async (m: "post" | "put" | "delete", p: string, who: string, body: any = {}) => (request(app) as any)[m]("/api" + p).set("Authorization", await login(who)).send(body);
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); });
const id = async (email: string) => (await db.query<any>(`SELECT id FROM users WHERE email=$1`, [`${email}@heirs.example`])).rows[0].id;
const scopeOf = async (email: string, role: string) => (await db.query<any>(`SELECT ra.scope_unit_id s FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE u.email=$1 AND ra.role=$2`, [`${email}@heirs.example`, role])).rows[0]?.s;
const today = new Date().toISOString().slice(0, 10); const plus = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

describe("delegated cover (IAM-009)", () => {
  it("gives a colleague a dated copy of the role, which they can use and which ends by itself", async () => {
    const scope = await scopeOf("approver", "approver"); const to = await id("auditor");
    const r = await send("post", "/delegations", "approver", { toUserId: to, role: "approver", scopeUnitId: scope, endsOn: plus(5), reason: "Annual leave" }); expect(r.status).toBe(201);
    const me = (await request(app).post("/api/auth/login").send({ email: "auditor@heirs.example", password: DEMO_PASSWORD })).body.token;
    const m = (await request(app).get("/api/me").set("Authorization", `Bearer ${me}`)).body; expect(m.assignments.map((a: any) => a.role)).toContain("approver");
    expect((await request(app).get("/api/approvals").set("Authorization", `Bearer ${me}`)).status).not.toBe(403);
    const list = (await get("/delegations", "auditor")).body; expect(list[0].forMe).toBe(true); expect(list[0].canRevoke).toBe(false);
    expect((await send("delete", `/delegations/${r.body.id}`, "auditor")).status).toBe(404);
    await db.tx((q) => endLapsedDelegations(q, plus(6)));
    expect((await get("/delegations", "approver")).body[0].status).toBe("ended");
    const after = (await request(app).post("/api/auth/login").send({ email: "auditor@heirs.example", password: DEMO_PASSWORD })).body.token;
    expect((await request(app).get("/api/me").set("Authorization", `Bearer ${after}`)).body.assignments.map((a: any) => a.role)).not.toContain("approver");
    expect((await request(app).get("/api/me").set("Authorization", `Bearer ${me}`)).status).toBe(401); // old session ended with the delegation
  });
  it("can be withdrawn by the delegator or an administrator", async () => {
    const scope = await scopeOf("approver", "approver"); const to = await id("hse");
    const r = await send("post", "/delegations", "approver", { toUserId: to, role: "approver", scopeUnitId: scope, endsOn: plus(3), reason: "Site visit week" });
    expect((await send("delete", `/delegations/${r.body.id}`, "approver")).status).toBe(200); expect((await send("delete", `/delegations/${r.body.id}`, "approver")).status).toBe(409);
    expect((await db.query<any>(`SELECT count(*)::int n FROM role_assignments WHERE delegation_id=$1`, [r.body.id])).rows[0].n).toBe(0);
    const r2 = await send("post", "/delegations", "approver", { toUserId: to, role: "approver", scopeUnitId: scope, endsOn: plus(3), reason: "Another trip" });
    expect((await send("delete", `/delegations/${r2.body.id}`, "admin")).status).toBe(200);
  });
  it("refuses roles you do not hold, long or past periods, administrators and re-delegation", async () => {
    const scope = await scopeOf("approver", "approver"); const to = await id("hse");
    const b = (o: any) => send("post", "/delegations", "approver", { toUserId: to, role: "approver", scopeUnitId: scope, endsOn: plus(3), reason: "Cover", ...o });
    expect((await b({ role: "global_admin" })).status).toBe(400); expect((await b({ role: "custodian" })).status).toBe(403);
    expect((await b({ endsOn: plus(45) })).status).toBe(400); expect((await b({ startsOn: plus(-2) })).status).toBe(400); expect((await b({ endsOn: plus(-1) })).status).toBe(400);
    expect((await b({ toUserId: await id("admin") })).status).toBe(400); expect((await b({ toUserId: await id("approver") })).status).toBe(400); expect((await b({ reason: "x" })).status).toBe(400);
    const ok = await b({}); expect(ok.status).toBe(201); expect((await b({})).status).toBe(409);
    const again = await send("post", "/delegations", "hse", { toUserId: await id("auditor"), role: "approver", scopeUnitId: scope, endsOn: plus(2), reason: "Pass it on" }); expect(again.status).toBe(403);
    expect((await get("/delegations/candidates", "approver")).body.some((x: any) => x.email === "admin@heirs.example")).toBe(false);
    expect((await db.query<any>(`SELECT count(*)::int n FROM audit_events WHERE action LIKE 'delegation.%'`)).rows[0].n).toBeGreaterThan(3);
  });
});

describe("API description", () => {
  it("has a hand-written summary for every operation", async () => {
    const spec = (await request(app).get("/api/openapi.json")).body; const derived: string[] = [];
    for (const [p, ops] of Object.entries<any>(spec.paths)) for (const [m, o] of Object.entries<any>(ops)) if (o["x-summary-derived"]) derived.push(`${m} ${p}`);
    expect(derived).toEqual([]);
  });
});
