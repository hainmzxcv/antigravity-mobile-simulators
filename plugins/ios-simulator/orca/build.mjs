import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(__dirname, "src/worker.mjs");
const outfile = path.join(__dirname, "worker.mjs");

// Keep bundle unminified per Orca's plugin listing policy (readable source & auditability).
await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  minify: false,
  format: "esm",
  platform: "node",
  target: ["node22"],
  external: ["node:sqlite"],
  define: {
    "process.env.ORCA_PLUGIN_WORKER": '"1"',
  },
  banner: {
    js: [
      "// Bundled Orca trusted-worker entry (built from orca/src/worker.mjs + server/).",
      "// Unminified intentionally per Orca plugin listing policy.",
      'import { createRequire as __orcaCreateRequire } from "node:module";',
      "const require = __orcaCreateRequire(import.meta.url);",
    ].join("\n"),
  },
});

const stat = await fs.stat(outfile);
console.log(`[build:orca] Wrote ${outfile} (${(stat.size / 1024).toFixed(1)} KB)`);
