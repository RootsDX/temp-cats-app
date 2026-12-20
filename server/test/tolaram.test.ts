import { describe, it, expect } from "vitest";
import { openDb } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { loadDemoData } from "../src/demo-data.js";
import { loadTolaramData } from "../src/demo-tolaram.js";

describe("Tolaram sample client", () => {
  it("loads 2000+ assets with structure and is idempotent", async () => {
    const db = await openDb();
    await db.exec(SCHEMA);
    await loadDemoData(db);
    const r = await loadTolaramData(db);
    expect(r.loaded).toBe(true);
    expect(r.assets!).toBeGreaterThanOrEqual(2000);
    const c = (await db.query<any>(`SELECT id FROM clients WHERE slug='tolaram-group'`)).rows[0];
    const n = (await db.query<any>(`SELECT count(*) AS n FROM assets a JOIN org_units u ON u.id=a.org_unit_id WHERE u.client_id=$1`, [c.id])).rows[0].n;
    expect(Number(n)).toBeGreaterThanOrEqual(2000);
    const ct = (await db.query<any>(`SELECT count(*) AS n FROM org_units WHERE client_id=$1 AND type='country'`, [c.id])).rows[0].n;
    expect(Number(ct)).toBe(3);
    expect((await loadTolaramData(db)).loaded).toBe(false);
  }, 240000);
});
