#!/usr/bin/env node
// Load test against the PRD targets. Run it against a non-production copy: it signs in, then hammers read endpoints.
// Usage: node scripts/load-test.mjs <base-url> <email> <password> [concurrency=25] [seconds=30]
const [base0 = "http://localhost:4000", email = "admin@heirs.example", password = "Cats@2026!", conc0 = "25", secs0 = "30"] = process.argv.slice(2);
const base = base0.replace(/\/$/, ""), conc = Number(conc0), secs = Number(secs0);
const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) }); const lj = await login.json();
if (!lj.token) { console.error("Sign-in failed (accounts with two-step sign-in or a forced password change cannot be used):", JSON.stringify(lj)); process.exit(2); }
const H = { Authorization: `Bearer ${lj.token}` };
const ids = (await (await fetch(base + "/api/assets?pageSize=50", { headers: H })).json()); const list = ids.rows ?? ids;
const first = Array.isArray(list) && list[0]?.id;
const mix = [["list", "/api/assets?pageSize=50", 5], ["search", "/api/assets?q=pump&pageSize=25", 3], ["dashboard", "/api/dashboard", 2], ["index", "/api/assets-index", 1], ["detail", first ? `/api/assets/${first}` : "/api/me", 3], ["qr-lookup", first ? `/api/assets/${first}` : "/api/me", 3]];
const pool = mix.flatMap(([n, p, w]) => Array(w).fill([n, p])); const lat = Object.fromEntries(mix.map(([n]) => [n, []])); let errors = 0, total = 0; const end = Date.now() + secs * 1000;
async function worker() { while (Date.now() < end) { const [n, p] = pool[Math.floor(Math.random() * pool.length)]; const t = performance.now(); try { const r = await fetch(base + p, { headers: H }); await r.arrayBuffer(); if (!r.ok) errors++; } catch { errors++; } lat[n].push(performance.now() - t); total++; } }
await Promise.all(Array.from({ length: conc }, worker));
const pct = (a, q) => a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))] : 0;
console.log(`\n${total} requests in ${secs}s (${(total / secs).toFixed(1)} req/s), ${conc} concurrent, ${errors} errors\n`); console.log("endpoint     n      p50 ms  p95 ms  p99 ms");
for (const [n, a] of Object.entries(lat)) console.log(`${n.padEnd(12)} ${String(a.length).padEnd(6)} ${pct(a, .5).toFixed(0).padStart(6)}  ${pct(a, .95).toFixed(0).padStart(6)}  ${pct(a, .99).toFixed(0).padStart(6)}`);
const all = Object.values(lat).flat(); const p95 = pct(all, .95); const target = Number(process.env.P95_TARGET_MS ?? 2000);
console.log(`\nOverall p95 ${p95.toFixed(0)} ms against a target of ${target} ms: ${p95 <= target && errors / Math.max(1, total) < 0.01 ? "PASS" : "FAIL"} (set P95_TARGET_MS to the figure in the PRD)`);
process.exit(p95 <= target && errors / Math.max(1, total) < 0.01 ? 0 : 1);
