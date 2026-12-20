import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import type { Express, Request, Response } from "express";
import type { Db } from "./db.js";
import { HttpError } from "./errors.js";
import { audit } from "./audit.js";
import { samlConfig } from "./saml.js";

const env = () => ({ issuer: process.env.OIDC_ISSUER?.replace(/\/$/, ""), id: process.env.OIDC_CLIENT_ID, secret: process.env.OIDC_CLIENT_SECRET, name: process.env.OIDC_NAME ?? "Single sign-on" });
export const ssoEnabled = () => { const e = env(); return !!(e.issuer && e.id && e.secret); };
const pub = () => (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
const redirectUri = () => `${pub() || "http://localhost:4000"}/api/auth/sso/callback`;
let disc: { at: number; v: any } | null = null;
async function discover() { if (disc && Date.now() - disc.at < 3600_000) return disc.v; const r = await fetch(`${env().issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error("discovery failed"); const v = await r.json(); disc = { at: Date.now(), v }; return v; }
export const resetDiscoveryCache = () => { disc = null; };

async function verifyIdToken(idToken: string, nonce: string) {
  const d = await discover(); const e = env(); const head = jwt.decode(idToken, { complete: true })?.header as any;
  if (!head || head.alg !== "RS256" || !head.kid) throw new Error("unsupported token");
  const jwks = await (await fetch(d.jwks_uri, { signal: AbortSignal.timeout(8000) })).json() as any; const jwk = jwks.keys?.find((k: any) => k.kid === head.kid && k.kty === "RSA"); if (!jwk) throw new Error("unknown signing key");
  const claims = jwt.verify(idToken, crypto.createPublicKey({ key: jwk, format: "jwk" }), { algorithms: ["RS256"], issuer: d.issuer ?? e.issuer, audience: e.id }) as any;
  if (claims.nonce !== nonce) throw new Error("nonce mismatch");
  return claims;
}

export function registerSso(app: Express, db: Db, wrap: (fn: (req: Request, res: Response) => Promise<any>) => any, secret: string, issue: (u: any, o: { sso: boolean }) => any) {
  const fail = (res: Response, msg: string) => res.redirect(`${pub()}/login?sso_error=${encodeURIComponent(msg)}`);
  app.get("/api/auth/sso/config", (_req, res) => { const sc = samlConfig(); res.json({ ...(ssoEnabled() ? { enabled: true, name: env().name } : { enabled: false }), saml: sc ? { enabled: true, name: sc.name } : { enabled: false } }); });
  app.get("/api/auth/sso/start", wrap(async (_req, res) => {
    if (!ssoEnabled()) throw new HttpError(404, "Single sign-on is not set up.", "SSO-001");
    const d = await discover(); const nonce = crypto.randomBytes(16).toString("hex");
    const state = jwt.sign({ purpose: "sso", nonce }, secret, { expiresIn: "10m" });
    const u = new URL(d.authorization_endpoint); u.search = new URLSearchParams({ response_type: "code", client_id: env().id!, redirect_uri: redirectUri(), scope: "openid email profile", state, nonce }).toString();
    res.redirect(u.toString()); return undefined;
  }));
  app.get("/api/auth/sso/callback", async (req, res) => {
    try {
      if (!ssoEnabled()) return fail(res, "Single sign-on is not set up.");
      if (req.query.error) return fail(res, "The sign-in was cancelled or refused.");
      let st: any; try { st = jwt.verify(String(req.query.state), secret); } catch { return fail(res, "The sign-in session expired. Try again."); }
      if (st.purpose !== "sso") return fail(res, "Invalid sign-in state.");
      const d = await discover(); const e = env();
      const tr = await fetch(d.token_endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: String(req.query.code), redirect_uri: redirectUri(), client_id: e.id!, client_secret: e.secret! }), signal: AbortSignal.timeout(10000) });
      if (!tr.ok) return fail(res, "The identity provider refused the sign-in.");
      const claims = await verifyIdToken(((await tr.json()) as any).id_token, st.nonce);
      const email = String(claims.email ?? "").toLowerCase();
      if (!email || claims.email_verified === false) return fail(res, "Your identity provider did not confirm your email address.");
      const u = (await db.query<any>(`SELECT * FROM users WHERE lower(email)=$1 AND status='active' AND NOT is_service`, [email])).rows[0];
      if (!u) { await audit(db, null, { objectType: "auth", action: "auth.sso_denied", after: { email } }); return fail(res, "No CATS account exists for this email. Ask an administrator to create one."); }
      await audit(db, { id: u.id, email: u.email }, { objectType: "auth", objectId: u.id, action: "auth.login", after: { method: "sso" } });
      const out = await issue(u, { sso: true });
      res.redirect(`${pub()}/sso-complete#token=${out.token}${out.wipe ? "&wipe=1" : ""}`);
    } catch { fail(res, "Single sign-on failed. Try again or use your password."); }
  });
}
