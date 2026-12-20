import type { Queryable } from "./db.js";

/** Settings belong to one client. A request on the platform console (no client) uses the plain key. */
export const settingKey = (key: string, clientId?: string | null) => (clientId ? `${key}@${clientId}` : key);
export async function readSetting<T = any>(q: Queryable, key: string, clientId?: string | null): Promise<{ value: T | null; updatedAt?: string }> {
  const r = (await q.query<any>(`SELECT value, updated_at AS "updatedAt" FROM app_settings WHERE key=$1`, [settingKey(key, clientId)])).rows[0];
  return { value: r?.value ?? null, updatedAt: r?.updatedAt };
}
export async function writeSetting(q: Queryable, key: string, clientId: string | null | undefined, value: unknown, userId?: string | null) {
  await q.query(`INSERT INTO app_settings (key,value,updated_by) VALUES ($1,$2::jsonb,$3) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()`, [settingKey(key, clientId), JSON.stringify(value), userId ?? null]);
}
