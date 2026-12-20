// One-command local run: node scripts/local.mjs   (or: npm run local)
// Installs nothing itself; `npm install` does that. It builds on first run, keeps data in ./data, and loads ./.env if present.
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const major = Number(process.versions.node.split(".")[0]);
if (major < 20) { console.error(`CATS needs Node.js 20 or newer (you have ${process.versions.node}). Install the current LTS from https://nodejs.org`); process.exit(1); }

// .env (simple KEY=value lines, # comments)
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const dataDir = path.resolve(root, process.env.CATS_DATA_DIR ?? "data"); fs.mkdirSync(dataDir, { recursive: true });
process.env.PGLITE_DIR ??= process.env.DATABASE_URL ? "" : path.join(dataDir, "pgdata");
if (process.env.DATABASE_URL) delete process.env.PGLITE_DIR;
process.env.PORT ??= "4000";
process.env.DEMO_DATA ??= "true"; // the first start loads the Heirs Energies sample data; put DEMO_DATA=false in .env to start empty
// A stable signing key so sign-ins survive a restart. Generated once, stored next to the data.
if (!process.env.JWT_SECRET) { const f = path.join(dataDir, "jwt.secret"); if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString("hex"), { mode: 0o600 }); process.env.JWT_SECRET = fs.readFileSync(f, "utf8").trim(); }
process.env.BACKUP_DIR ??= path.join(dataDir, "backups");

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (args) => { const r = spawnSync(npm, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" }); if (r.status !== 0) process.exit(r.status ?? 1); };
if (!fs.existsSync(path.join(root, "node_modules"))) { console.log("Installing packages (first run only)…");
  const r = spawnSync(npm, ["install"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) { console.log("Install failed; retrying without the lock file…"); run(["install", "--no-package-lock"]); } }
const newest = (dir) => { let t = 0; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else t = Math.max(t, fs.statSync(f).mtimeMs); } }; if (fs.existsSync(dir)) walk(dir); return t; };
const built = (f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
const stale = newest(path.join(root, "server/src")) > built(path.join(root, "server/dist/server.js")) || newest(path.join(root, "client/src")) > built(path.join(root, "client/dist/index.html")); // code changed since the last build
const need = stale || process.argv.includes("--rebuild") || !fs.existsSync(path.join(root, "server/dist/server.js")) || !fs.existsSync(path.join(root, "client/dist/index.html"));
if (need) { console.log("Building (first run, or after an update; about a minute)…"); run(["run", "build"]); }

console.log(`\nCATS starting on http://localhost:${process.env.PORT}\nData folder: ${dataDir}\nDemo sign-in (first run only): admin@heirs.example / Cats@2026!   Press Ctrl+C to stop.\n`);
const child = spawn(process.execPath, ["server/dist/server.js"], { cwd: root, stdio: "inherit", env: process.env });
child.on("exit", (c) => process.exit(c ?? 0)); for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
