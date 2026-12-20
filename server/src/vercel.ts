// Vercel entry for the `server` service: exports a request handler instead of listening on a port.
// Needs DATABASE_URL (hosted PostgreSQL) and JWT_SECRET. Background timers in server.ts do not run on serverless (see docs/VERCEL.md).
import type { IncomingMessage, ServerResponse } from "node:http";
import { openDb } from "./db.js";
import { SCHEMA } from "./schema.js";
import { ensurePlatform } from "./clients.js";
import { createApp } from "./app.js";

let ready: Promise<ReturnType<typeof createApp>> | undefined;
function init() {
  ready ??= (async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required on Vercel (in-memory PGlite loses data on every cold start)");
    if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is required");
    const db = await openDb();
    await db.exec(SCHEMA);
    await ensurePlatform(db);
    return createApp(db);
  })().catch((e) => { ready = undefined; throw e; });
  return ready;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try { (await init())(req as any, res as any); }
  catch (e: any) { console.error(e); res.statusCode = 500; res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ error: "startup_failed", message: String(e?.message ?? e) })); }
}
