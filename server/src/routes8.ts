import { z } from "zod";
import jwt from "jsonwebtoken";
import type { Request, Response, Router } from "express";
import type { Db } from "./db.js";
import type { AuthUser } from "./access.js";
import * as C from "./clients.js";
import { forbidden, notFound } from "./errors.js";
import { loadDemoData } from "./demo-data.js";
import { loadTolaramData } from "./demo-tolaram.js";

type W = (fn: (req: Request, res: Response) => Promise<any>) => any;
/** System Admin console: clients, their countries, and entering a client's portal. */
export function registerBatch8(api: Router, db: Db, wrap: W, user: (r: Request) => AuthUser, secret: string) {
  const u = user; const tx = <T>(fn: (q: any) => Promise<T>) => db.tx(fn);
  api.get("/system/clients", wrap(async (req) => C.listClients(db, u(req))));
  api.post("/system/sample-client-fmcg", wrap(async (req) => { C.needSystem(u(req)); return loadTolaramData(db); })); // adds the Tolaram Group sample (FMCG) beside any existing clients
  api.post("/system/sample-client", wrap(async (req) => { C.needSystem(u(req)); return loadDemoData(db); })); // only works while the platform has no clients
  api.post("/system/clients", wrap(async (req, res) => { const r = await tx((q) => C.createClient(q, u(req), req.body)); res.status(201); return r; }));
  api.put("/system/clients/:id/status", wrap(async (req) => tx((q) => C.setClientStatus(q, u(req), req.params.id, String(req.body?.status)))));
  api.get("/system/clients/:id/countries", wrap(async (req) => C.listClientCountries(db, u(req), req.params.id)));
  api.post("/system/clients/:id/countries", wrap(async (req, res) => { const r = await tx((q) => C.createClientCountry(q, u(req), req.params.id, req.body)); res.status(201); return r; }));
  /** Enter a client's portal (clientId) or return to the platform console (null). Returns a new token for the same session. */
  api.post("/system/portal", wrap(async (req) => {
    const me = u(req); C.needSystem(me); const i = z.object({ clientId: z.string().uuid().nullable() }).parse(req.body);
    if (i.clientId) { const c = (await db.query<any>(`SELECT status FROM clients WHERE id=$1`, [i.clientId])).rows[0]; if (!c) throw notFound("Client not found"); }
    const old: any = jwt.decode(String(req.headers.authorization).slice(7)); if (!old) throw forbidden();
    const { cid: _c, iat: _i, ...keep } = old; const token = jwt.sign({ ...keep, ...(i.clientId ? { cid: i.clientId } : {}) }, secret);
    return { token };
  }));
}
