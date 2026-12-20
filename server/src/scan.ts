import { runLicenceJobs } from "./licences.js";
import { runWarrantyScan } from "./spares.js";
import { runDigests } from "./alerts2.js";
import type { Queryable } from "./db.js";
import type { AuthUser } from "./access.js";
import { resolveIdentity } from "./clients.js";
import { runAlertScan } from "./alerts.js";
import { runMaintenanceScan } from "./maintenance.js";
import { runChemicalScan } from "./chemicals.js";
import { runDueSchedules } from "./reports.js";
import { applyRetention, markScan } from "./platform.js";

export const loadUser = async (q: Queryable, id: string): Promise<AuthUser | null> => {
  const u = (await q.query<any>(`SELECT id, email, name FROM users WHERE id=$1 AND status='active'`, [id])).rows[0]; if (!u) return null;
  const idn = await resolveIdentity(q, u.id);
  return { id: u.id, email: u.email, name: u.name, assignments: idn.assignments, clientId: idn.clientId, isSystem: idn.isSystem };
};
/** Everything the hourly job does. Each part is idempotent, so running it twice (or on two nodes) creates no duplicates. */
import { endLapsedExemptions } from "./compliance2.js";
import { endLapsedDelegations } from "./delegations.js";
import { runExportJobs, cleanupExports, cleanupUploads } from "./batch12.js";
export async function runFullScan(q: Queryable, today: string) {
  const r = { ...(await runAlertScan(q, today)), maintenance_plans: await runMaintenanceScan(q, today), chemicals: await runChemicalScan(q),
    exemptionsEnded: await endLapsedExemptions(q, today), licences: await runLicenceJobs(q, today), digest: await runDigests(q, today), delegationsEnded: await endLapsedDelegations(q, today), exports: await runExportJobs(q, loadUser), exportsCleared: await cleanupExports(q), uploadsCleared: await cleanupUploads(q), warranty: await runWarrantyScan(q, today), reports: await runDueSchedules(q, today, loadUser), retention: await applyRetention(q, null, false).then((x) => ({ archived: x.assetsToArchive.length })) };
  await markScan(q, r); return r;
}
