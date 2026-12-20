import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export interface Queryable {
  query<T = any>(sql: string, params?: any[]): Promise<{ rows: T[] }>;
}
export interface Db extends Queryable {
  kind: "postgres" | "pglite";
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** PGlite (embedded Postgres) when no DATABASE_URL is set; node-postgres otherwise. Same SQL for both. */
export async function openDb(url = process.env.DATABASE_URL, dataDir = process.env.PGLITE_DIR): Promise<Db> {
  if (url) {
    const pool = new pg.Pool({ connectionString: url });
    return {
      kind: "postgres" as const,
      query: (sql, params) => pool.query(sql, params) as any,
      exec: async (sql) => { await pool.query(sql); },
      async tx(fn) {
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const r = await fn({ query: (s, p) => c.query(s, p) as any });
          await c.query("COMMIT");
          return r;
        } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
      },
      close: () => pool.end(),
    };
  }
  const lite = dataDir ? new PGlite(dataDir) : new PGlite();
  await lite.waitReady;
  return {
    kind: "pglite" as const,
    query: (sql, params) => lite.query(sql, params) as any,
    exec: async (sql) => { await lite.exec(sql); },
    tx: (fn) => lite.transaction((t) => fn({ query: (s, p) => t.query(s, p) as any })),
    close: () => lite.close(),
  };
}
