// Bundles server/src/vercel.ts into one ES module (.mjs) so Vercel always loads it as ESM.
// Dependencies stay external and are traced from node_modules.
import { build } from "esbuild";
await build({ entryPoints: ["src/vercel.ts"], outfile: "vercel-dist/index.mjs", bundle: true, platform: "node", format: "esm", target: "node20", packages: "external", sourcemap: false });
console.log("bundled vercel-dist/index.mjs");
