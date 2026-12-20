import { openDb } from "./db.js";
import { SCHEMA } from "./schema.js";
import { seed } from "./seed.js";
const db = await openDb();
await db.exec(SCHEMA);
await seed(db);
console.log("Seeded.");
await db.close();
