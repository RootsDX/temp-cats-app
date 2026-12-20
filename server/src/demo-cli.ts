import { openDb } from "./db.js";
import { SCHEMA } from "./schema.js";
import { loadDemoData } from "./demo-data.js";
const db = await openDb();
await db.exec(SCHEMA);
console.log("Loading demo data...");
const t = Date.now(); const r = await loadDemoData(db);
console.log(r.loaded ? `Done in ${Math.round((Date.now() - t) / 1000)} s:` : r.reason, r.loaded ? r : "");
await db.close();
