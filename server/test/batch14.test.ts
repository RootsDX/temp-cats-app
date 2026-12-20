import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import fs from "node:fs";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { SignedXml } from "xml-crypto";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { createBackup } from "../src/platform.js";
import { runDrill } from "../src/restore-drill.js";
import { loadUser } from "../src/scan.js";

const KEY = fs.readFileSync(new URL("./fixtures/idp.key", import.meta.url), "utf8"); const CERT = fs.readFileSync(new URL("./fixtures/idp.crt", import.meta.url), "utf8");
const SP = "http://localhost:4000/api/auth/saml/metadata"; const ACS = "http://localhost:4000/api/auth/saml/acs";
let db: Db, app: any;
beforeAll(async () => { process.env.NODE_ENV = "test"; process.env.SAML_ENTRY_POINT = "https://idp.example/sso"; process.env.SAML_IDP_CERT = CERT; db = await openDb(undefined, undefined); await db.exec(SCHEMA); await seed(db); app = createApp(db); }, 60000);
afterAll(async () => { await db.close(); delete process.env.SAML_ENTRY_POINT; delete process.env.SAML_IDP_CERT; await db.close().catch(() => {}); });

const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
function response(email: string, o: { id?: string; sign?: boolean; tamper?: string; audience?: string; expired?: boolean } = {}) {
  const id = o.id ?? "_" + crypto.randomBytes(12).toString("hex");
  const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" Version="2.0" IssueInstant="${iso(0)}"><saml:Issuer>https://idp.example</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${iso(o.expired ? -600000 : 300000)}" Recipient="${ACS}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${iso(-60000)}" NotOnOrAfter="${iso(o.expired ? -300000 : 300000)}"><saml:AudienceRestriction><saml:Audience>${o.audience ?? SP}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${iso(0)}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement></saml:Assertion>`;
  let a = assertion;
  if (o.sign !== false) { const s = new SignedXml({ privateKey: KEY, publicCert: CERT, signatureAlgorithm: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", canonicalizationAlgorithm: "http://www.w3.org/2001/10/xml-exc-c14n#" }); s.addReference({ xpath: "//*[local-name(.)='Assertion']", transforms: ["http://www.w3.org/2000/09/xmldsig#enveloped-signature", "http://www.w3.org/2001/10/xml-exc-c14n#"], digestAlgorithm: "http://www.w3.org/2001/04/xmlenc#sha256" }); s.computeSignature(assertion, { location: { reference: "//*[local-name(.)='Issuer']", action: "after" } }); a = s.getSignedXml(); }
  if (o.tamper) a = a.replace(email, o.tamper);
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_r${id}" Version="2.0" IssueInstant="${iso(0)}" Destination="${ACS}"><saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">https://idp.example</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${a}</samlp:Response>`;
  return Buffer.from(xml).toString("base64");
}
const relay = (purpose = "saml") => jwt.sign({ purpose }, process.env.JWT_SECRET ?? "dev-secret-change-me-dev-secret-change-me", { expiresIn: "10m" });
const post = (saml: string, rs: string | null) => request(app).post("/api/auth/saml/acs").type("form").send({ SAMLResponse: saml, ...(rs ? { RelayState: rs } : {}) });
let secretUsed = ""; const relayFromStart = async () => { const r = await request(app).get("/api/auth/saml/start"); return new URL(r.headers.location).searchParams.get("RelayState")!; };

describe("SAML sign-in", () => {
  it("is advertised, publishes metadata and redirects to the identity provider", async () => {
    const c = (await request(app).get("/api/auth/sso/config")).body; expect(c.saml.enabled).toBe(true);
    const m = await request(app).get("/api/auth/saml/metadata"); expect(m.status).toBe(200); expect(m.text).toContain(ACS); expect(m.text).toContain(SP);
    const s = await request(app).get("/api/auth/saml/start"); expect(s.status).toBe(302); const u = new URL(s.headers.location); expect(u.origin + u.pathname).toBe("https://idp.example/sso"); expect(u.searchParams.get("SAMLRequest")).toBeTruthy(); expect(u.searchParams.get("RelayState")).toBeTruthy();
  });
  it("signs a known person in once, and refuses a replay", async () => {
    const rs = await relayFromStart(); const resp = response("approver@heirs.example"); const ok = await post(resp, rs);
    expect(ok.status).toBe(303); const tok = /token=([^&]+)/.exec(ok.headers.location)![1];
    const me = await request(app).get("/api/me").set("Authorization", `Bearer ${tok}`); expect(me.status).toBe(200); expect(me.body.email).toBe("approver@heirs.example");
    const again = await post(resp, rs); expect(again.status).toBe(302); expect(decodeURIComponent(again.headers.location)).toMatch(/already used|could not be verified/);
    expect((await db.query<any>(`SELECT count(*)::int n FROM audit_events WHERE action='auth.login' AND after->>'method'='saml'`)).rows[0].n).toBe(1);
  });
  it("refuses unsigned, tampered, wrong-audience, expired, unknown-user and unsolicited responses", async () => {
    const rs = await relayFromStart(); const bad = async (b64: string, relayState: string | null = rs) => { const r = await post(b64, relayState); expect(r.status).toBe(302); expect(r.headers.location).toContain("sso_error"); return decodeURIComponent(r.headers.location); };
    await bad(response("approver@heirs.example", { sign: false })); await bad(response("approver@heirs.example", { tamper: "admin@heirs.example" }));
    await bad(response("approver@heirs.example", { audience: "https://someone-else" })); await bad(response("approver@heirs.example", { expired: true }));
    expect(await bad(response("nobody@heirs.example"))).toMatch(/No CATS account/);
    expect(await bad(response("approver@heirs.example"), null)).toMatch(/did not start here|expired/); expect(await bad(response("approver@heirs.example"), relay("other"))).toMatch(/did not start here|expired/);
    await db.query(`UPDATE users SET status='suspended' WHERE email='auditor@heirs.example'`); expect(await bad(response("auditor@heirs.example"))).toMatch(/No CATS account/);
  });
});

describe("recovery readiness and drill", () => {
  it("reports the embedded database honestly and is admin only", async () => {
    const t = (await request(app).post("/api/auth/login").send({ email: "admin@heirs.example", password: DEMO_PASSWORD })).body.token;
    const r = await request(app).get("/api/admin/recovery").set("Authorization", `Bearer ${t}`); expect(r.status).toBe(200); expect(r.body.mode).toBe("embedded"); expect(r.body.pitrReady).toBeNull(); expect(r.body.summary).toMatch(/restoring the scheduled copies/);
    const c = (await request(app).post("/api/auth/login").send({ email: "custodian@heirs.example", password: DEMO_PASSWORD })).body.token; expect((await request(app).get("/api/admin/recovery").set("Authorization", `Bearer ${c}`)).status).toBe(403);
  });
  it("restores a backup into a scratch database and verifies it", async () => {
    const admin = await loadUser(db, (await db.query<any>(`SELECT id FROM users WHERE email='admin@heirs.example'`)).rows[0].id); const gz = await db.tx((q) => createBackup(q, admin!));
    const d = await runDrill(gz); expect(d.checks.filter((c) => !c.ok)).toEqual([]); expect(d.ok).toBe(true); expect(d.rows).toBeGreaterThan(50);
    const broken = JSON.parse(require("node:zlib").gunzipSync(gz).toString()); broken.tables.audit_events = []; const d2 = await runDrill(require("node:zlib").gzipSync(Buffer.from(JSON.stringify(broken)))); expect(d2.ok).toBe(false);
  });
});
