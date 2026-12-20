import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import http from "node:http";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { totp } from "../src/security.js";
import { dispatchWebhooks } from "../src/integrations.js";
import { EICAR } from "../src/virus.js";
import { resetDiscoveryCache } from "../src/sso.js";

let db: Db, app: any, ids: Record<string, string>;
const tk: Record<string, string> = {};
const login = (e: string, password = DEMO_PASSWORD) => request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password });
const as = async (e: string) => ({ Authorization: `Bearer ${tk[e] ??= (await login(e)).body.token}` });
const step = () => Math.floor(Date.now() / 30000);
const servers: http.Server[] = [];
const listen = (h: http.RequestListener) => new Promise<{ port: number }>((r) => { const s = http.createServer(h); servers.push(s); s.listen(0, "127.0.0.1", () => r({ port: (s.address() as any).port })); });

beforeAll(async () => { process.env.NODE_ENV = "test"; process.env.PUBLIC_URL = "http://localhost:4000"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); ids = await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { servers.forEach((s) => s.close()); await db.close(); });

describe("two-factor sign-in", () => {
  let secret: string, codes: string[];
  it("enrols with an authenticator app, then requires the second factor", async () => {
    const h = await as("hse");
    const b = await request(app).post("/api/auth/mfa/begin").set(h); expect(b.status).toBe(200); expect(b.body.otpauthUrl).toContain("otpauth://totp/"); expect(b.body.qr).toMatch(/^data:image\/png/); secret = b.body.secret;
    expect((await request(app).post("/api/auth/mfa/enable").set(h).send({ code: "000000" })).status).toBe(400);
    const en = await request(app).post("/api/auth/mfa/enable").set(h).send({ code: totp(secret, step()) }); expect(en.status).toBe(200); expect(en.body.recoveryCodes).toHaveLength(10); codes = en.body.recoveryCodes;
    const l = await login("hse"); expect(l.body.mfaRequired).toBe(true); expect(l.body.token).toBeUndefined();
    const t = l.body.mfaToken;
    expect((await request(app).post("/api/auth/mfa/verify").send({ mfaToken: t, code: "123456" })).status).toBe(401);
    expect((await request(app).get("/api/me").set({ Authorization: `Bearer ${t}` })).status).toBe(401); // the interim token is not a session
    const ok = await request(app).post("/api/auth/mfa/verify").send({ mfaToken: t, code: totp(secret, step() + 1) }); expect(ok.status).toBe(200); expect(ok.body.token).toBeTruthy();
    expect((await request(app).get("/api/me").set({ Authorization: `Bearer ${ok.body.token}` })).status).toBe(200);
    const replay = await request(app).post("/api/auth/mfa/verify").send({ mfaToken: (await login("hse")).body.mfaToken, code: totp(secret, step() + 1) }); expect(replay.status).toBe(401); // same code cannot be reused
  });
  it("accepts each recovery code once", async () => {
    const t1 = (await login("hse")).body.mfaToken; expect((await request(app).post("/api/auth/mfa/verify").send({ mfaToken: t1, code: codes[0] })).status).toBe(200);
    const t2 = (await login("hse")).body.mfaToken; expect((await request(app).post("/api/auth/mfa/verify").send({ mfaToken: t2, code: codes[0] })).status).toBe(401);
    const tok = (await request(app).post("/api/auth/mfa/verify").send({ mfaToken: (await login("hse")).body.mfaToken, code: codes[1] })).body.token;
    expect((await request(app).get("/api/auth/mfa/status").set({ Authorization: `Bearer ${tok}` })).body.recoveryCodesLeft).toBe(8);
  });
  it("an administrator can reset it, which also signs the person out", async () => {
    expect((await request(app).post(`/api/admin/users/${ids.u_hse ?? "x"}/mfa-reset`).set(await as("custodian"))).status).toBe(403);
    const id = (await db.query<any>(`SELECT id FROM users WHERE email='hse@heirs.example'`)).rows[0].id;
    expect((await request(app).post(`/api/admin/users/${id}/mfa-reset`).set(await as("admin"))).status).toBe(200);
    expect((await login("hse")).body.token).toBeTruthy();
  });
  it("can be made compulsory for administrators", async () => {
    expect((await request(app).put("/api/admin/security").set(await as("ng.admin")).send({ mfaRequiredForAdmins: true })).status).toBe(403);
    expect((await request(app).put("/api/admin/security").set(await as("admin")).send({ mfaRequiredForAdmins: true })).status).toBe(400); // the administrator must be enrolled first
    const ab = await request(app).post("/api/auth/mfa/begin").set(await as("admin")); await request(app).post("/api/auth/mfa/enable").set(await as("admin")).send({ code: totp(ab.body.secret, step()) });
    expect((await request(app).put("/api/admin/security").set(await as("admin")).send({ mfaRequiredForAdmins: true })).status).toBe(200);
    const h = await as("ng.admin");
    expect((await request(app).get("/api/assets").set(h)).body.error.code).toBe("SEC-006");
    expect((await request(app).get("/api/me").set(h)).body.mfaSetupRequired).toBe(true);
    const b = await request(app).post("/api/auth/mfa/begin").set(h); expect(b.status).toBe(200);
    expect((await request(app).post("/api/auth/mfa/enable").set(h).send({ code: totp(b.body.secret, step()) })).status).toBe(200);
    expect((await request(app).get("/api/assets").set(h)).status).toBe(200);
    expect((await request(app).post("/api/auth/mfa/disable").set(h).send({ password: DEMO_PASSWORD, code: totp(b.body.secret, step() + 1) })).status).toBe(403);
    expect((await request(app).get("/api/assets").set(await as("custodian"))).status).toBe(200); // non-admin roles unaffected
    await request(app).put("/api/admin/security").set(await as("admin")).send({ mfaRequiredForAdmins: false });
  });
});

describe("emailed links", () => {
  const lastLink = async (to: string) => { const r = (await db.query<any>(`SELECT body FROM notifications WHERE to_addr=$1 ORDER BY created_at DESC LIMIT 1`, [to])).rows[0]; return /token=([\w-]+)/.exec(r.body)![1]; };
  it("invites a person to choose their own password, once", async () => {
    const id = (await db.query<any>(`SELECT id FROM users WHERE email='approver@heirs.example'`)).rows[0].id;
    expect((await request(app).post(`/api/admin/users/${id}/send-link`).set(await as("custodian")).send({ kind: "invite" })).status).toBe(403);
    expect((await request(app).post(`/api/admin/users/${id}/send-link`).set(await as("admin")).send({ kind: "invite" })).status).toBe(200);
    const token = await lastLink("approver@heirs.example");
    expect((await request(app).post("/api/auth/set-password").send({ token, password: "weak" })).status).toBe(400);
    expect((await request(app).post("/api/auth/set-password").send({ token, password: "My-New-Passw0rd" })).status).toBe(200);
    expect((await login("approver", "My-New-Passw0rd")).body.token).toBeTruthy(); expect((await login("approver")).status).toBe(401);
    expect((await request(app).post("/api/auth/set-password").send({ token, password: "Another-Passw0rd1" })).status).toBe(400);
    expect((await db.query<any>(`SELECT 1 FROM audit_events WHERE action='user.invite_accepted'`)).rows).toHaveLength(1);
  });
  it("forgot-password answers identically for known and unknown emails, and is rate limited", async () => {
    const a = await request(app).post("/api/auth/forgot").send({ email: "auditor@heirs.example" }); const b = await request(app).post("/api/auth/forgot").send({ email: "nobody@heirs.example" });
    expect(a.status).toBe(200); expect(a.body).toEqual(b.body);
    expect((await db.query<any>(`SELECT 1 FROM notifications WHERE to_addr='nobody@heirs.example'`)).rows).toHaveLength(0);
    const token = await lastLink("auditor@heirs.example"); expect(token.length).toBeGreaterThan(30);
    await request(app).post("/api/auth/forgot").send({ email: "auditor@heirs.example" }); await request(app).post("/api/auth/forgot").send({ email: "auditor@heirs.example" });
    expect((await request(app).post("/api/auth/forgot").send({ email: "auditor@heirs.example" })).status).toBe(429);
    expect((await request(app).post("/api/auth/set-password").send({ token, password: "Fresh-Passw0rd1" })).status).toBe(400); // superseded by the newer link
    await db.query(`UPDATE auth_tokens SET expires_at = now() - interval '1 minute'`);
    expect((await request(app).post("/api/auth/set-password").send({ token: await lastLink("auditor@heirs.example"), password: "Fresh-Passw0rd1" })).status).toBe(400); // expired
  });
});

describe("remote wipe", () => {
  it("signs the person out and tells the next sign-in to clear local data, once", async () => {
    const id = (await db.query<any>(`SELECT id FROM users WHERE email='ph.custodian@heirs.example'`)).rows[0].id; const old = await as("ph.custodian");
    expect((await request(app).post(`/api/admin/users/${id}/wipe`).set(await as("custodian"))).status).toBe(403);
    expect((await request(app).post(`/api/admin/users/${id}/wipe`).set(await as("admin"))).status).toBe(200);
    expect((await request(app).get("/api/me").set(old)).status).toBe(401);
    const l = await login("ph.custodian"); expect(l.body.wipe).toBe(true);
    expect((await request(app).post("/api/auth/wipe-ack").set({ Authorization: `Bearer ${l.body.token}` })).status).toBe(200);
    expect((await login("ph.custodian")).body.wipe).toBe(false);
  });
});

describe("API keys", () => {
  it("give read-only access limited to one unit, and can be revoked", async () => {
    expect((await request(app).post("/api/admin/api-keys").set(await as("ng.admin")).send({ name: "ERP", scopeUnitId: ids.lagosOps })).status).toBe(403);
    const c = await request(app).post("/api/admin/api-keys").set(await as("admin")).send({ name: "ERP feed", scopeUnitId: ids.lagosOps }); expect(c.status).toBe(201); expect(c.body.key).toMatch(/^cats_[0-9a-f]{8}_/);
    const k = { "X-API-Key": c.body.key };
    const rows = (await request(app).get("/api/assets?pageSize=100").set(k)).body.rows; expect(rows.length).toBeGreaterThan(0); expect(rows.length).toBeLessThan(12);
    expect((await request(app).get("/api/reports/register-summary").set(k)).status).toBe(200);
    expect((await request(app).post("/api/bulk/edit").set(k).send({})).status).toBe(403);
    expect((await request(app).get("/api/admin/users").set(k)).status).toBe(403);
    expect((await request(app).get("/api/assets").set({ "X-API-Key": "cats_00000000_nope" })).status).toBe(401);
    expect(JSON.stringify((await request(app).get("/api/admin/api-keys").set(await as("admin"))).body)).not.toContain(c.body.key);
    expect((await request(app).delete(`/api/admin/api-keys/${c.body.id}`).set(await as("admin"))).status).toBe(200);
    expect((await request(app).get("/api/assets").set(k)).status).toBe(401);
    expect((await request(app).get("/api/users").set(await as("admin"))).body.some((x: any) => /api\.local/.test(x.email))).toBe(false);
  });
});

describe("webhooks", () => {
  it("deliver signed events for business objects, retry failures, and never carry user or login events", async () => {
    const got: any[] = []; let fail = false;
    const { port } = await listen((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { got.push({ h: req.headers, b }); res.statusCode = fail ? 500 : 200; res.end("ok"); }); });
    expect((await request(app).post("/api/admin/webhooks").set(await as("admin")).send({ name: "Bad", url: "ftp://x.example/h", events: ["asset."] })).status).toBe(400);
    expect((await request(app).post("/api/admin/webhooks").set(await as("admin")).send({ name: "Meta", url: "http://169.254.169.254/x", events: ["*"] })).status).toBe(400);
    expect((await request(app).post("/api/admin/webhooks").set(await as("ng.admin")).send({ name: "N", url: `http://127.0.0.1:${port}/h`, events: ["asset."] })).status).toBe(403);
    const w = await request(app).post("/api/admin/webhooks").set(await as("admin")).send({ name: "ERP", url: `http://127.0.0.1:${port}/h`, events: ["asset.", "alert."] }); expect(w.status).toBe(201);
    const a = (await request(app).get("/api/assets?q=Gas detector").set(await as("admin"))).body.rows[0];
    await request(app).patch(`/api/assets/${a.id}`).set(await as("admin")).send({ location: "Dock 4", version: a.version });
    await request(app).post("/api/admin/users").set(await as("admin")).send({ email: "hook.user@heirs.example", name: "Hook User", roles: [{ role: "custodian", scopeUnitId: ids.lagosDepot }] });
    expect(await dispatchWebhooks(db)).toBe(1);
    const d = got[0]; const sig = "sha256=" + crypto.createHmac("sha256", w.body.secret).update(d.b).digest("hex");
    expect(d.h["x-cats-signature"]).toBe(sig); expect(d.h["x-cats-event"]).toBe("asset.updated"); expect(JSON.parse(d.b).data.location).toBe("Dock 4");
    expect(got.some((x) => /user\./.test(x.h["x-cats-event"]))).toBe(false);
    fail = true; await request(app).patch(`/api/assets/${a.id}`).set(await as("admin")).send({ location: "Dock 5" });
    expect(await dispatchWebhooks(db)).toBe(0);
    const del = (await request(app).get("/api/admin/webhooks/deliveries").set(await as("admin"))).body; const bad = del.find((x: any) => x.state === "pending"); expect(bad.attempts).toBe(1); expect(bad.statusCode).toBe(500);
    fail = false; expect((await request(app).post(`/api/admin/webhooks/deliveries/${bad.id}/retry`).set(await as("admin"))).status).toBe(200);
    expect(await dispatchWebhooks(db)).toBe(1);
    expect((await request(app).post(`/api/admin/webhooks/${w.body.id}/test`).set(await as("admin"))).body.ok).toBe(true);
    await request(app).patch(`/api/admin/webhooks/${w.body.id}`).set(await as("admin")).send({ active: false });
    await request(app).patch(`/api/assets/${a.id}`).set(await as("admin")).send({ location: "Dock 6" });
    expect((await db.query<any>(`SELECT 1 FROM webhook_deliveries WHERE state='pending'`)).rows).toHaveLength(0);
  });
});

describe("offline lookup index", () => {
  it("lists only what the person can see, in compact form", async () => {
    const all = (await request(app).get("/api/assets-index").set(await as("admin"))).body.rows; const gh = (await request(app).get("/api/assets-index").set(await as("gh.admin"))).body.rows;
    expect(all.length).toBeGreaterThan(gh.length); expect(gh.length).toBeGreaterThan(0); expect(Object.keys(all[0]).sort()).toEqual(["assetNo", "category", "compliance", "expiryDate", "id", "lifecycle", "name", "risk", "unit", "version"]);
    expect((await request(app).get("/api/assets-index")).status).toBe(401);
  });
});

describe("virus scanning", () => {
  it("rejects a file carrying the standard test signature, even with a valid format", async () => {
    const a = (await request(app).get("/api/assets?q=Gas detector").set(await as("admin"))).body.rows[0];
    const up = (name: string, b: Buffer) => request(app).post(`/api/assets/${a.id}/upload`).set(await_as).set("Content-Type", "application/octet-stream").set("X-File-Name", name).send(b);
    const await_as = await as("admin");
    const bad = await up("report.pdf", Buffer.from("%PDF-1.4\n" + EICAR)); expect(bad.status).toBe(422); expect(bad.body.error.code).toBe("FIL-002");
    expect((await up("ok.pdf", Buffer.from("%PDF-1.4 clean"))).status).toBe(201);
  });
});

describe("single sign-on (OIDC)", () => {
  it("signs in an existing account through an identity provider, and refuses everything else", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }); const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
    const codes = new Map<string, { email: string; nonce: string; verified?: boolean }>(); let issuer = "";
    const { port } = await listen((req, res) => {
      const j = (o: any) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
      if (req.url!.startsWith("/.well-known")) return j({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
      if (req.url === "/jwks") return j({ keys: [jwk] });
      if (req.url === "/token") { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { const p = new URLSearchParams(b); const c = codes.get(p.get("code")!); if (!c || p.get("client_secret") !== "s3cret") { res.statusCode = 400; return j({ error: "invalid_grant" }); }
        j({ id_token: jwt.sign({ email: c.email, email_verified: c.verified ?? true, nonce: c.nonce }, privateKey, { algorithm: "RS256", keyid: "k1", issuer, audience: "cats-client", subject: "u1", expiresIn: "5m" }) }); }); return; }
      res.statusCode = 404; res.end();
    });
    issuer = `http://127.0.0.1:${port}`; Object.assign(process.env, { OIDC_ISSUER: issuer, OIDC_CLIENT_ID: "cats-client", OIDC_CLIENT_SECRET: "s3cret", OIDC_NAME: "Heirs SSO" }); resetDiscoveryCache();
    try {
      expect((await request(app).get("/api/auth/sso/config")).body).toMatchObject({ enabled: true, name: "Heirs SSO" });
      const start = async () => { const r = await request(app).get("/api/auth/sso/start"); expect(r.status).toBe(302); const u = new URL(r.headers.location); return { state: u.searchParams.get("state")!, nonce: u.searchParams.get("nonce")!, u }; };
      const s = await start(); expect(s.u.searchParams.get("client_id")).toBe("cats-client"); expect(s.u.searchParams.get("redirect_uri")).toBe("http://localhost:4000/api/auth/sso/callback");
      codes.set("c1", { email: "Auditor@heirs.example", nonce: s.nonce });
      const ok = await request(app).get(`/api/auth/sso/callback?code=c1&state=${encodeURIComponent(s.state)}`); expect(ok.status).toBe(302); expect(ok.headers.location).toContain("/sso-complete#token=");
      const token = /token=([^&]+)/.exec(ok.headers.location)![1]; expect((await request(app).get("/api/me").set({ Authorization: `Bearer ${token}` })).body.email).toBe("auditor@heirs.example");
      const denied = async (c: any, state?: string) => { const x = await start(); codes.set("c2", { nonce: x.nonce, ...c }); const r = await request(app).get(`/api/auth/sso/callback?code=c2&state=${encodeURIComponent(state ?? x.state)}`); expect(r.headers.location).toContain("/login?sso_error="); return r; };
      await denied({ email: "stranger@elsewhere.example" });                       // no account: never auto-created
      await denied({ email: "auditor@heirs.example", nonce: "wrong" });            // replayed / mismatched nonce
      await denied({ email: "auditor@heirs.example", verified: false });           // unverified email
      await denied({ email: "auditor@heirs.example" }, "tampered." + s.state);     // forged state
      expect((await db.query<any>(`SELECT 1 FROM users WHERE email='stranger@elsewhere.example'`)).rows).toHaveLength(0);
    } finally { for (const k of ["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET", "OIDC_NAME"]) delete process.env[k]; resetDiscoveryCache(); }
    expect((await request(app).get("/api/auth/sso/config")).body).toMatchObject({ enabled: false });
  });
});
