import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { ensurePlatform } from "../src/clients.js";
import { runBackupIfDue } from "../src/backupjob.js";
import { createApp } from "../src/app.js";

let db: Db, app: any; const PW = "Cats@2026!";
const login = async (email: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email, password: PW })).body.token}`;
const call = (m: "get" | "post", p: string, t: string, b?: any) => (request(app) as any)[m]("/api" + p).set("Authorization", t).send(b);
beforeAll(async () => { process.env.NODE_ENV = "test"; db = await openDb(); await db.exec(SCHEMA); await ensurePlatform(db); app = createApp(db); });
afterAll(async () => { await db.close(); });

describe("empty platform and upgrades", () => {
  it("backs up against the System Admin when no client administrator exists", async () => {
    process.env.BACKUP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cats-bk-"));
    const r: any = await runBackupIfDue(db, true); expect(r.ran).toBe(true); expect(fs.readdirSync(process.env.BACKUP_DIR!).length).toBe(1);
  });
  it("an empty platform shows no clients and can load the Heirs Energies sample client once", async () => {
    const sys = await login("system@rootsdx.example"); expect((await call("get", "/system/clients", sys)).body).toEqual([]);
    const r = await call("post", "/system/sample-client", sys); expect(r.status).toBe(200); expect(r.body.loaded).toBe(true);
    expect((await call("get", "/system/clients", sys)).body.map((c: any) => c.name)).toEqual(["Heirs Energies"]);
    expect((await call("post", "/system/sample-client", sys)).body.loaded).toBe(false);
    expect((await call("post", "/system/sample-client", await login("admin@heirs.example"))).status).toBe(403);
  });
  it("organisations that pre-date clients all appear in the System console", async () => {
    const root = (await db.query<any>(`INSERT INTO org_units (type,name,code) VALUES ('global','Older Group','OLD') RETURNING id`)).rows[0].id;
    await ensurePlatform(db);
    const sys = await login("system@rootsdx.example"); const names = (await call("get", "/system/clients", sys)).body.map((c: any) => c.name);
    expect(names).toEqual(expect.arrayContaining(["Heirs Energies", "Older"]));
    expect((await db.query<any>(`SELECT client_id FROM org_units WHERE id=$1`, [root])).rows[0].client_id).not.toBeNull();
  });
});
