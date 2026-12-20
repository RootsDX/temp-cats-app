// Usage: npm run restore -w server -- path/to/cats-backup.json.gz   (needs DATABASE_URL or PGLITE_DIR; target must be empty)
import fs from "node:fs";
import { openDb } from "./db.js";
import { SCHEMA } from "./schema.js";
import { restoreBackup } from "./platform.js";
const file = process.argv[2]; if (!file) { console.error("Give the backup file path."); process.exit(1); }
const db = await openDb(); await db.exec(SCHEMA);
console.log("Restored:", await restoreBackup(db, fs.readFileSync(file))); await db.close();
