import { beforeAll, afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { openDb, type Db } from "../src/db.js";
import { SCHEMA } from "../src/schema.js";
import { seed, DEMO_PASSWORD } from "../src/seed.js";
import { createApp } from "../src/app.js";
import { authorize } from "../src/s3.js";
import { storeFile, loadFile, validateFile, migrateFilesToObjectStorage, removeFile } from "../src/files.js";
import { runFolderImports } from "../src/folderimport.js";

let db: Db, app: any, ids: Record<string, string>, srv: http.Server;
const objects = new Map<string, Buffer>();
const login = async (e: string) => `Bearer ${(await request(app).post("/api/auth/login").send({ email: `${e}@heirs.example`, password: DEMO_PASSWORD })).body.token}`;
const useS3 = (on: boolean) => { for (const k of ["S3_BUCKET", "S3_ACCESS_KEY", "S3_SECRET_KEY", "S3_ENDPOINT"]) delete process.env[k]; if (on) Object.assign(process.env, { S3_BUCKET: "cats", S3_ACCESS_KEY: "AK", S3_SECRET_KEY: "SK", S3_ENDPOINT: `http://127.0.0.1:${(srv.address() as any).port}` }); };

beforeAll(async () => {
  process.env.NODE_ENV = "test"; db = await openDb(undefined, undefined); await db.exec(SCHEMA); ids = await seed(db); app = createApp(db);
  srv = http.createServer((req, res) => {
    const chunks: Buffer[] = []; req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      if (!String(req.headers.authorization).startsWith("AWS4-HMAC-SHA256 Credential=AK/")) { res.statusCode = 403; return res.end(); }
      const k = req.url!;
      if (req.method === "PUT") { objects.set(k, Buffer.concat(chunks)); res.end(); } else if (req.method === "GET") { const o = objects.get(k); if (!o) { res.statusCode = 404; return res.end(); } res.end(o); } else if (req.method === "DELETE") { objects.delete(k); res.statusCode = 204; res.end(); } else res.end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
}, 60000);
afterAll(async () => { useS3(false); srv.close(); await db.close(); });

describe("object storage", () => {
  it("signs requests exactly as AWS documents (published GET-object test vector)", () => {
    const a = authorize({ accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", region: "us-east-1" }, "GET", "/test.txt", "",
      { host: "examplebucket.s3.amazonaws.com", range: "bytes=0-9", "x-amz-content-sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "x-amz-date": "20130524T000000Z" }, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(a).toContain("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });
  it("migrates, serves, verifies and deletes files", async () => {
    const csv = Buffer.from("a,b\n1,2\n"); const chk = validateFile("t.csv", csv); const uid = ids.admin ?? (await db.query<any>(`SELECT id FROM users LIMIT 1`)).rows[0].id;
    useS3(false); const dbId = await storeFile(db, chk, csv, { purpose: "report", userId: uid });
    expect((await db.query<any>(`SELECT storage FROM files WHERE id=$1`, [dbId])).rows[0].storage).toBe("db");
    useS3(true);
    const s3Id = await storeFile(db, chk, csv, { purpose: "report", userId: uid });
    expect((await db.query<any>(`SELECT storage, size FROM files WHERE id=$1`, [s3Id])).rows[0].storage).toBe("s3");
    expect((await db.query<any>(`SELECT octet_length(data) AS n FROM files WHERE id=$1`, [s3Id])).rows[0].n).toBe(0);
    expect((await loadFile(db, s3Id))!.data.equals(csv)).toBe(true);
    const mig = await migrateFilesToObjectStorage(db, 1000); expect(mig.moved).toBeGreaterThan(0); expect(mig.remaining).toBe(0);
    expect((await loadFile(db, dbId))!.data.equals(csv)).toBe(true);
    // tampering in the bucket is detected
    const key = [...objects.keys()].find((k) => k.endsWith(s3Id))!; objects.set(key, Buffer.from("tampered"));
    await expect(loadFile(db, s3Id)).rejects.toThrow(/integrity/);
    await removeFile(db, dbId); expect([...objects.keys()].some((k) => k.endsWith(dbId))).toBe(false);
  });
  it("shows storage status to global admins only, and health reports it", async () => {
    const ok = await request(app).get("/api/admin/storage").set("Authorization", await login("admin")); expect(ok.status).toBe(200); expect(ok.body.mode).toBe("s3"); expect(ok.body.ok).toBe(true); expect(ok.body.files.s3).toBeGreaterThan(0);
    expect((await request(app).get("/api/admin/storage").set("Authorization", await login("custodian"))).status).toBe(403);
    const m = await request(app).post("/api/admin/storage/migrate").set("Authorization", await login("admin")); expect(m.status).toBe(200); expect(m.body.remaining).toBe(0);
    useS3(false); expect((await request(app).post("/api/admin/storage/migrate").set("Authorization", await login("admin"))).status).toBe(400);
  });
});

describe("scheduled folder import", () => {
  it("imports dropped files as the named account, then files them away with a result", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cats-imp-")); Object.assign(process.env, { IMPORT_DIR: dir, IMPORT_AS: "admin@heirs.example" });
    await fs.mkdir(path.join(dir, "users"), { recursive: true });
    await fs.writeFile(path.join(dir, "users", "hr.csv"), "email,name,role,unit_code\nfolder1@heirs.example,Folder One,custodian,LOS-DEP\nbad,Bad,custodian,LOS-DEP\n");
    await fs.writeFile(path.join(dir, "users", "notes.txt"), "not allowed");
    expect((await runFolderImports(db, 60_000)).files).toBe(0); // too fresh: may still be mid-write
    const r: any = await runFolderImports(db, 0); expect(r.files).toBe(2);
    expect((await db.query<any>(`SELECT 1 FROM users WHERE email='folder1@heirs.example'`)).rows).toHaveLength(1);
    const processed = await fs.readdir(path.join(dir, "processed")); expect(processed.some((f) => f.endsWith("hr.csv"))).toBe(true);
    const res = JSON.parse(await fs.readFile(path.join(dir, "processed", processed.find((f) => f.endsWith("hr.csv.result.json"))!), "utf8")); expect(res.ok).toBe(1); expect(res.failed).toBe(1);
    expect((await fs.readdir(path.join(dir, "failed"))).some((f) => f.endsWith("notes.txt"))).toBe(true);
    expect((await db.query<any>(`SELECT 1 FROM audit_events WHERE action='import.folder.done'`)).rows.length).toBeGreaterThan(0);
    const sec = await request(app).get("/api/admin/security").set("Authorization", await login("admin")); expect(sec.body.folderImport.as).toBe("admin@heirs.example");
    expect((await runFolderImports(db, 0) as any).files).toBe(0); // nothing is imported twice
    delete process.env.IMPORT_DIR; delete process.env.IMPORT_AS; expect((await runFolderImports(db)).enabled).toBe(false);
  });
});

describe("monitoring and hardening", () => {
  it("serves liveness, readiness and protected metrics", async () => {
    expect((await request(app).get("/api/health")).body.ok).toBe(true); expect((await request(app).get("/api/ready")).body.ok).toBe(true);
    delete process.env.METRICS_TOKEN; expect((await request(app).get("/api/metrics")).status).toBe(404);
    process.env.METRICS_TOKEN = "t0k"; expect((await request(app).get("/api/metrics")).status).toBe(401);
    const m = await request(app).get("/api/metrics").set("Authorization", "Bearer t0k"); expect(m.status).toBe(200); expect(m.text).toContain("cats_up 1"); expect(m.text).toContain("cats_http_requests_total"); expect(m.text).toContain("cats_open_alerts");
    delete process.env.METRICS_TOKEN;
  });
  it("answers an oversized request with 413, not a server error", async () => {
    const r = await request(app).post("/api/auth/login").send({ email: "a@b.co", password: "x".repeat(3 * 1024 * 1024) }); expect(r.status).toBe(413);
  });
});
