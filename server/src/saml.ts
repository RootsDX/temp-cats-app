/** SAML 2.0 service provider (SP-initiated, HTTP-Redirect out, HTTP-POST back). Assertions must be signed; each assertion is accepted once. */
import express, { type Express, type Request, type Response } from "express";
import jwt from "jsonwebtoken";
import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import type { Db } from "./db.js";
import { audit } from "./audit.js";
import { HttpError } from "./errors.js";

const pub = () => (process.env.PUBLIC_URL ?? "").replace(/\/$/, "") || "http://localhost:4000";
const pem = (c: string) => (c.includes("BEGIN") ? c : c.replace(/\s+/g, "").match(/.{1,64}/g)!.join("\n").replace(/^/, "-----BEGIN CERTIFICATE-----\n") + "\n-----END CERTIFICATE-----");
export const samlConfig = () => {
  const entry = process.env.SAML_ENTRY_POINT, cert = process.env.SAML_IDP_CERT; if (!entry || !cert) return null;
  return { entry, certs: cert.split(/\s*\|\s*/).filter(Boolean).map(pem), issuer: process.env.SAML_ISSUER || `${pub()}/api/auth/saml/metadata`, name: process.env.SAML_NAME ?? "Single sign-on (SAML)", emailAttr: process.env.SAML_EMAIL_ATTR };
};
export const samlEnabled = () => !!samlConfig();
const make = () => {
  const c = samlConfig()!;
  return new SAML({ entryPoint: c.entry, issuer: c.issuer, callbackUrl: `${pub()}/api/auth/saml/acs`, idpCert: c.certs.length === 1 ? c.certs[0] : c.certs, audience: c.issuer,
    wantAssertionsSigned: true, wantAuthnResponseSigned: false, validateInResponseTo: ValidateInResponseTo.never, acceptedClockSkewMs: 120_000, disableRequestedAuthnContext: true, identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress", signatureAlgorithm: "sha256", digestAlgorithm: "sha256" });
};
const MAIL = ["email", "mail", "emailaddress", "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress", "urn:oid:0.9.2342.19200300.100.1.3"];
export function emailFrom(profile: any, attr?: string): string {
  const pick = (k: string) => { const v = profile?.[k] ?? profile?.attributes?.[k]; return Array.isArray(v) ? v[0] : v; };
  const keys = attr ? [attr] : MAIL; for (const k of keys) { const v = pick(k); if (typeof v === "string" && v.includes("@")) return v.trim().toLowerCase(); }
  const n = profile?.nameID; return typeof n === "string" && n.includes("@") ? n.trim().toLowerCase() : "";
}

export function registerSaml(app: Express, db: Db, wrap: (fn: (req: Request, res: Response) => Promise<any>) => any, secret: string, issue: (u: any, o: { sso: boolean }) => any) {
  const fail = (res: Response, msg: string) => res.redirect(`${pub()}/login?sso_error=${encodeURIComponent(msg)}`);
  app.get("/api/auth/saml/start", wrap(async (_req, res) => {
    if (!samlEnabled()) throw new HttpError(404, "SAML sign-in is not set up.", "SSO-002");
    const relay = jwt.sign({ purpose: "saml" }, secret, { expiresIn: "10m" });
    res.redirect(await make().getAuthorizeUrlAsync(relay, undefined, {})); return undefined;
  }));
  app.get("/api/auth/saml/metadata", wrap(async (_req, res) => {
    if (!samlEnabled()) throw new HttpError(404, "SAML sign-in is not set up.", "SSO-002");
    res.type("application/xml").send(make().generateServiceProviderMetadata(null, null)); return undefined;
  }));
  app.post("/api/auth/saml/acs", express.urlencoded({ extended: false, limit: "300kb" }), async (req, res) => {
    try {
      if (!samlEnabled()) return fail(res, "SAML sign-in is not set up.");
      try { const st: any = jwt.verify(String(req.body?.RelayState ?? ""), secret); if (st.purpose !== "saml") throw 0; } catch { return fail(res, "The sign-in session expired or did not start here. Start again from the CATS sign-in page."); }
      let r: any; try { r = await make().validatePostResponseAsync({ SAMLResponse: String(req.body?.SAMLResponse ?? "") }); } catch (e) { if (process.env.SAML_DEBUG) console.error("saml verify:", e); return fail(res, "The identity provider's response could not be verified."); }
      if (r.loggedOut || !r.profile) return fail(res, "The identity provider did not sign you in.");
      const aid = /<(?:[\w-]+:)?Assertion\b[^>]*?\sID="([^"]+)"/.exec(String(r.profile.getAssertionXml?.() ?? ""))?.[1] ?? ""; if (!aid) return fail(res, "The assertion has no identifier.");
      const exp = new Date(Date.now() + 3600_000);
      const ins = await db.query(`INSERT INTO saml_assertions (id, expires_at) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id`, [aid, exp]);
      if (!ins.rows.length) { await audit(db, null, { objectType: "auth", action: "auth.saml_replay", after: { assertion: aid } }); return fail(res, "This sign-in was already used. Start again."); }
      await db.query(`DELETE FROM saml_assertions WHERE expires_at < now()`);
      const email = emailFrom(r.profile, samlConfig()!.emailAttr); if (!email) return fail(res, "Your identity provider did not send an email address.");
      const u = (await db.query<any>(`SELECT * FROM users WHERE lower(email)=$1 AND status='active' AND NOT is_service`, [email])).rows[0];
      if (!u) { await audit(db, null, { objectType: "auth", action: "auth.sso_denied", after: { email, method: "saml" } }); return fail(res, "No CATS account exists for this email. Ask an administrator to create one."); }
      await audit(db, { id: u.id, email: u.email }, { objectType: "auth", objectId: u.id, action: "auth.login", after: { method: "saml" } });
      const out = await issue(u, { sso: true });
      res.redirect(303, `${pub()}/sso-complete#token=${out.token}${out.wipe ? "&wipe=1" : ""}`);
    } catch { fail(res, "SAML sign-in failed. Try again or use your password."); }
  });
}
