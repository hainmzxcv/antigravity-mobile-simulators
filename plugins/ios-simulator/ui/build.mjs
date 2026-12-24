import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

async function build() {
  const result = await esbuild.build({
    entryPoints: [path.join(__dirname, "src/main.js")],
    bundle: true,
    format: "iife",
    target: ["es2022"],
    minify: true,
    write: false,
    platform: "browser",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });

  const jsCode = result.outputFiles[0].text;
  const cssCode = await fs.readFile(path.join(__dirname, "src/styles.css"), "utf8");
  const template = await fs.readFile(path.join(__dirname, "src/template.html"), "utf8");

  const safeJs = jsCode.replace(/<\/script>/gi, "<\\/script>");
  const html = template
    .replace("/*__INLINE_CSS__*/", () => cssCode)
    .replace("/*__INLINE_JS__*/", () => safeJs);

  const outPath = path.join(__dirname, "app.html");
  await fs.writeFile(outPath, html, "utf8");
  const stat = await fs.stat(outPath);
  console.log(`Built ${path.relative(root, outPath)} (${(stat.size / 1024).toFixed(1)} KB)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
