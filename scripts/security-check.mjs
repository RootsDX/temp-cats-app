#!/usr/bin/env node
// Black-box self-check of a running CATS instance. It is not a substitute for an independent penetration test.
// Usage: node scripts/security-check.mjs https://cats.example.com
const base = (process.argv[2] ?? "http://localhost:4000").replace(/\/$/, "");
const results = []; const rec = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " - " + detail : ""}`); };
const get = (p, h = {}) => fetch(base + p, { headers: h, redirect: "manual" });

const r = await get("/api/health"); const h = r.headers;
rec("Responds", r.ok);
rec("HTTPS in use", base.startsWith("https://") || base.includes("localhost"), "serve over TLS in production");
rec("Security headers (CSP, nosniff, frame)", !!h.get("content-security-policy") && h.get("x-content-type-options") === "nosniff" && !!(h.get("x-frame-options") || h.get("content-security-policy")?.includes("frame-ancestors")));
if (base.startsWith("https://")) rec("HSTS", !!h.get("strict-transport-security"));
rec("No framework banner", !h.get("x-powered-by"));
for (const p of ["/api/assets", "/api/users", "/api/audit", "/api/admin/backup", "/api/admin/security", "/api/reports"]) { const x = await get(p); rec(`Unauthenticated ${p} refused`, x.status === 401 || x.status === 403, `HTTP ${x.status}`); }
const bad = await get("/api/assets", { Authorization: "Bearer not.a.token" }); rec("Forged token refused", bad.status === 401);
const m = await get("/api/metrics"); rec("Metrics not public", m.status === 401 || m.status === 404, `HTTP ${m.status}`);
const none = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "nobody@example.invalid", password: "x" }) });
const real = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@heirs.example", password: "wrong-password" }) });
rec("Login does not reveal whether an account exists", none.status === real.status, `${none.status} vs ${real.status}`);
let locked = false; for (let i = 0; i < 8; i++) { const x = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "lockout-probe@example.invalid", password: "x" + i }) }); if (x.status === 429) locked = true; }
rec("Repeated failed sign-ins are throttled", locked);
const demo = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@heirs.example", password: "Cats@2026!" }) });
rec("Demo password is not active", demo.status !== 200, demo.status === 200 ? "DEMO ACCOUNTS ARE LIVE: remove them before go-live" : "")
const bigBody = "x".repeat(3 * 1024 * 1024); const big = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@b.co", password: bigBody }) }); rec("Oversized request body refused", big.status === 413, `HTTP ${big.status}`);
const sw = await get("/sw.js"); if (sw.ok) rec("Service worker is not cached", /no-cache|no-store/.test(sw.headers.get("cache-control") ?? ""));
const failed = results.filter((x) => !x.ok).length; console.log(`\n${results.length - failed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
