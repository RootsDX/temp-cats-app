// Vercel serverless entry: serves the Express API (/api/*). The static PWA is served by Vercel from client/dist.
// Requires DATABASE_URL (hosted PostgreSQL, e.g. Neon or Supabase) and JWT_SECRET. Background jobs
// (alert scan, outbox, backups...) do not run on serverless; see docs/VERCEL.md.
import { openDb } from "../server/dist/db.js";
import { SCHEMA } from "../server/dist/schema.js";
import { ensurePlatform } from "../server/dist/clients.js";
import { createApp } from "../server/dist/app.js";

let ready;
function init() {
  ready ??= (async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required on Vercel (in-memory PGlite would lose data on every cold start)");
    if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is required");
    const db = await openDb();
    await db.exec(SCHEMA);
    await ensurePlatform(db);
    return createApp(db);
  })().catch((e) => { ready = undefined; throw e; });
  return ready;
}

export default async function handler(req, res) {
  try { (await init())(req, res); }
  catch (e) { console.error(e); res.statusCode = 500; res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ error: "startup_failed", message: String(e.message ?? e) })); }
}
