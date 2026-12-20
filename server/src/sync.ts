import { balanceOf, convert, normalizeUnit } from "./units.js";
import { assertReceiptWithinLimits, checkStorageLimits } from "./storagelimits.js";
import { z } from "zod";
import type { Db, Queryable } from "./db.js";
import { require_, type AuthUser } from "./access.js";
import { audit } from "./audit.js";
import { bad, conflict, forbidden, HttpError, notFound } from "./errors.js";
import { checkLowStock } from "./chemicals.js";
import { createAsset, getAsset, getAssetRow, HIGH_RISK_FIELDS, updateAsset } from "./assets.js";

export const OFFLINE_WINDOW_DAYS = Number(process.env.OFFLINE_WINDOW_DAYS ?? 7);

export const SyncTx = z.object({
  clientTxId: z.string().min(8).max(100), action: z.enum(["asset.create", "asset.update", "work.record", "chem.transaction"]),
  entityId: z.string().optional().nullable(), payload: z.record(z.string(), z.any()), createdAt: z.string().optional(),
});
export const SyncBatch = z.object({ deviceId: z.string().max(100).optional(), userAgent: z.string().max(300).optional(), transactions: z.array(SyncTx).max(200) });

export interface SyncResult { clientTxId: string; state: "synced" | "failed" | "conflict" | "resolved" | "discarded" | "quarantined"; result?: any; error?: string; code?: string; conflict?: any }

const SIGNED: Record<string, 1 | -1 | 0> = { receipt: 1, usage: -1, transfer: -1, disposal: -1, adjustment: 0 };

async function apply(q: Queryable, u: AuthUser, tx: z.infer<typeof SyncTx>, force = false): Promise<{ result?: any; conflict?: any }> {
  const p = tx.payload;
  switch (tx.action) {
    case "asset.create": {
      try { return { result: await createAsset(q, u, p, "offline") }; }
      catch (e: any) { if (e instanceof HttpError && e.code === "VAL-003") return { conflict: { type: "duplicate", duplicates: e.details?.duplicates ?? [] } }; throw e; }
    }
    case "asset.update": {
      const id = String(p.assetId ?? tx.entityId);
      const cur = await getAsset(q, u, id);
      if (["retired", "archived"].includes(cur.lifecycle)) return { conflict: { type: "state", message: `Asset is now ${cur.lifecycle} on the server.`, server: cur } };
      const changes: Record<string, any> = p.changes ?? {}, base: Record<string, any> = p.base ?? {};
      const fields: any[] = [];
      const effective: Record<string, any> = {};
      for (const [k, mine] of Object.entries(changes)) {
        const key = k === "attrs" ? "attrs" : k;
        const server = (cur as any)[key];
        const baseVal = base[key];
        const serverChanged = JSON.stringify(server) !== JSON.stringify(baseVal);
        const same = JSON.stringify(server) === JSON.stringify(mine);
        if (!serverChanged || same || key === "attrs") { effective[key] = mine; continue; }
        if (HIGH_RISK_FIELDS.includes(key)) fields.push({ field: key, base: baseVal, mine, server });
        else effective[key] = mine; // low-risk: last writer wins, audited
      }
      if (fields.length && !force) return { conflict: { type: "fields", assetId: id, fields, serverVersion: cur.version, server: cur } };
      const apply_ = force ? changes : effective;
      const reason = p.reason ?? (Object.keys(apply_).some((k) => ["expiryDate", "ownerId", "risk"].includes(k)) ? "Offline edit" : undefined);
      return { result: await updateAsset(q, u, id, { ...apply_, reason }, undefined, "offline", { force: true }) };
    }
    case "work.record": {
      const id = String(p.assetId ?? tx.entityId);
      const a = await getAsset(q, u, id);
      await require_(q, u, "work.record", a.orgUnitId);
      if (!["inspection", "maintenance"].includes(p.kind)) throw bad("kind must be inspection or maintenance");
      if (!p.outcome) throw bad("outcome is required");
      if (["retired", "archived"].includes(a.lifecycle)) return { conflict: { type: "state", message: `Asset is ${a.lifecycle}; record not applied.` } };
      const w = (await q.query<any>(`INSERT INTO work_records (asset_id, kind, outcome, condition, notes, performed_by, performed_at, next_due, client_tx_id) VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()),$8,$9) RETURNING id`,
        [id, p.kind, p.outcome, p.condition ?? null, p.notes ?? null, u.id, p.performedAt ?? tx.createdAt ?? null, p.nextDue ?? null, tx.clientTxId])).rows[0];
      if (p.condition) await q.query(`UPDATE assets SET condition=$2, version=version+1, updated_at=now() WHERE id=$1`, [id, p.condition]);
      await audit(q, u, { objectType: "asset", objectId: id, unitId: a.orgUnitId, action: `work.${p.kind}`, after: { outcome: p.outcome, condition: p.condition }, source: "offline" });
      return { result: { id: w.id } };
    }
    case "chem.transaction": {
      const id = String(p.assetId ?? tx.entityId);
      const a = await getAsset(q, u, id);
      await require_(q, u, "chem.record", a.orgUnitId);
      if (a.category !== "chemical") throw bad("Quantity transactions apply to chemical assets only.");
      const type = String(p.type); if (type === "disposal") throw bad("Disposals need approval and a waste manifest. Use Chemicals → Request disposal."); if (!(type in SIGNED)) throw bad("Unknown transaction type");
      const qty = Number(p.quantity); if (!Number.isFinite(qty) || qty === 0) throw bad("Quantity must be a non-zero number");
      if (SIGNED[type] !== 0 && qty < 0) throw bad("Enter a positive quantity; direction is set by the type.");
      if (type === "adjustment" && !p.reason) throw bad("A reason is required for adjustments.");
      const base = normalizeUnit(a.attrs?.unit || p.unit || "L"), entered = normalizeUnit(p.unit || base);
      const delta = SIGNED[type] === 0 ? qty : SIGNED[type] * qty;
      const deltaBase = convert(delta, entered, base); // throws a clear message if the units measure different things
      const bal = await balanceOf(q, id);
      if (bal + deltaBase < -1e-9) throw bad(`Insufficient balance: ${bal} ${base} available.`, { balance: bal });
      await assertReceiptWithinLimits(q, { id, orgUnitId: a.orgUnitId, attrs: a.attrs }, deltaBase);
      await q.query(`INSERT INTO chemical_transactions (asset_id, type, quantity, unit, reason, user_id, at, client_tx_id) VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()),$8)`,
        [id, type, delta, entered, p.reason ?? null, u.id, tx.createdAt ?? null, tx.clientTxId]);
      const after = Math.round((bal + deltaBase) * 1e6) / 1e6;
      await q.query(`UPDATE assets SET attrs = jsonb_set(attrs, '{quantity}', to_jsonb($2::float)), version=version+1, updated_at=now() WHERE id=$1`, [id, after]);
      await audit(q, u, { objectType: "asset", objectId: id, unitId: a.orgUnitId, action: `chem.${type}`, before: { quantity: bal }, after: { quantity: after, enteredAs: `${qty} ${entered}` }, reason: p.reason, source: "offline" });
      await checkLowStock(q, id); await checkStorageLimits(q);
      return { result: { balance: after } };
    }
  }
}

/** Each transaction commits (or rolls back) on its own, so one bad item never blocks the rest of the queue. */
export async function processBatch(db: Db, u: AuthUser, batch: z.infer<typeof SyncBatch>): Promise<SyncResult[]> {
  const out: SyncResult[] = [];
  for (const tx of batch.transactions) {
    const prior = (await db.query<any>(`SELECT * FROM sync_transactions WHERE client_tx_id=$1`, [tx.clientTxId])).rows[0];
    if (prior && prior.user_id !== u.id) { out.push({ clientTxId: tx.clientTxId, state: "failed", error: "Transaction id belongs to another user", code: "SYN-005" }); continue; }
    if (prior && prior.state !== "failed") { out.push({ clientTxId: tx.clientTxId, state: prior.state, result: prior.result?.result, conflict: prior.result?.conflict, error: prior.error ?? undefined }); continue; }
    const age = tx.createdAt ? (Date.now() - Date.parse(tx.createdAt)) / 86400000 : 0;
    let res: SyncResult;
    if (age > OFFLINE_WINDOW_DAYS) {
      res = { clientTxId: tx.clientTxId, state: "failed", error: `Recorded more than ${OFFLINE_WINDOW_DAYS} days ago; the offline authorisation window has expired. Re-enter online.`, code: "SYN-004" };
    } else {
      try {
        const r = await db.tx((q) => apply(q, u, tx));
        res = r.conflict ? { clientTxId: tx.clientTxId, state: "conflict", conflict: r.conflict } : { clientTxId: tx.clientTxId, state: "synced", result: r.result };
      } catch (e: any) {
        const known = e instanceof HttpError || e?.name === "ZodError";
        const aid = String(tx.entityId ?? (tx.payload as any)?.assetId ?? ""); const exists = /^[0-9a-f-]{36}$/i.test(aid) && (e instanceof HttpError) && [403, 404].includes(e.status) && !!(await db.query<any>(`SELECT 1 FROM assets WHERE id=$1`, [aid])).rows[0];
        if (exists) { // the asset exists but is no longer in this person's scope // access changed after this was recorded: hold it for an administrator instead of silently failing (FR-IAM-008)
          res = { clientTxId: tx.clientTxId, state: "quarantined", code: "SYN-006", error: "Your access changed after this was recorded, so it was held for an administrator to review." };
        } else
        res = { clientTxId: tx.clientTxId, state: "failed", code: e?.code ?? "SYN-001", error: e?.name === "ZodError" ? e.issues.map((i: any) => `${i.path.join(".")}: ${i.message}`).join("; ") : known ? e.message : "Unexpected server error" };
        if (!known) console.error("sync error", e);
      }
    }
    await db.query(
      `INSERT INTO sync_transactions (client_tx_id, user_id, device_id, action, entity_id, payload, state, result, error, user_agent)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb,$9,$10)
       ON CONFLICT (client_tx_id) DO UPDATE SET state=EXCLUDED.state, result=EXCLUDED.result, error=EXCLUDED.error, payload=EXCLUDED.payload`,
      [tx.clientTxId, u.id, batch.deviceId ?? null, tx.action, tx.entityId ?? null, JSON.stringify(tx.payload), res.state,
       JSON.stringify({ result: res.result, conflict: res.conflict }), res.error ?? null, batch.userAgent ?? null]);
    out.push(res);
  }
  return out;
}

export async function listSync(q: Queryable, u: AuthUser, all: boolean) {
  return (await q.query<any>(
    `SELECT client_tx_id AS "clientTxId", action, entity_id AS "entityId", state, error, result, received_at AS "receivedAt", user_id AS "userId"
     FROM sync_transactions WHERE ($2::boolean OR user_id=$1) AND state IN ('failed','conflict','quarantined') ORDER BY received_at DESC LIMIT 200`, [u.id, all])).rows;
}

export async function resolveSync(db: Db, u: AuthUser, clientTxId: string, resolution: "use_mine" | "use_server" | "discard") {
  return db.tx(async (q) => {
    const t = (await q.query<any>(`SELECT * FROM sync_transactions WHERE client_tx_id=$1`, [clientTxId])).rows[0];
    if (!t) throw notFound("Sync transaction not found");
    const admin = u.assignments.some((a) => ["global_admin", "country_admin", "dept_admin"].includes(a.role));
    if (t.user_id !== u.id && !admin) throw forbidden("You can only resolve your own sync items.");
    if (!["conflict", "failed", "quarantined"].includes(t.state)) throw conflict("This item is already settled.");
    if (t.state === "quarantined" && !admin) throw forbidden("Only an administrator can review held items.");
    if (t.state === "quarantined" && resolution !== "discard") throw bad("Held items can only be discarded. Ask the person to re-enter the change once their access is corrected.");
    if (resolution === "use_mine" && t.state === "failed") throw bad("Failed items must be corrected and re-sent, or discarded.");
    if (resolution === "use_mine") {
      let unitId: string | undefined;
      const aid = t.payload.assetId ?? t.entity_id;
      if (aid) unitId = (await getAssetRow(q, String(aid)))?.orgUnitId;
      if (!unitId) throw bad("Cannot determine the asset for this change.");
      await require_(q, u, "sync.resolve", unitId);
      const owner = { ...u, id: t.user_id } as AuthUser; void owner;
      const r = await apply(q, u, { clientTxId: t.client_tx_id, action: t.action, entityId: t.entity_id, payload: t.payload }, true);
      await audit(q, u, { objectType: "sync", objectId: clientTxId, unitId, action: "sync.resolved_use_mine", after: t.result?.conflict?.fields?.map((f: any) => f.field) });
      await q.query(`UPDATE sync_transactions SET state='resolved', result=$2::jsonb WHERE client_tx_id=$1`, [clientTxId, JSON.stringify({ result: r.result })]);
      return { state: "resolved" };
    }
    await audit(q, u, { objectType: "sync", objectId: clientTxId, action: resolution === "use_server" ? "sync.resolved_use_server" : "sync.discarded", source: "web" });
    await q.query(`UPDATE sync_transactions SET state='discarded' WHERE client_tx_id=$1`, [clientTxId]);
    return { state: "discarded" };
  });
}
