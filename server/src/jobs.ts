import type { Db } from "./db.js";

/**
 * Runs a background job on only one server at a time.
 * With several CATS servers on one PostgreSQL database, each job takes a short-lived advisory lock; servers that do not get it skip that round.
 * The embedded database only ever has one server, so the job simply runs.
 */
export async function asLeader<T>(db: Db, name: string, fn: () => Promise<T>): Promise<T | undefined> {
  if (db.kind === "pglite") return fn();
  return db.tx(async (q) => {
    const r = await q.query<any>(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, ["cats:" + name]);
    if (!r.rows[0].ok) return undefined;
    return fn();
  });
}
