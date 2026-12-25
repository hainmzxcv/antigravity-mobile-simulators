#!/usr/bin/env node
/**
 * Synchronize plugin & package versions across the entire repository.
 *
 * Usage:
 *   node scripts/bump-version.mjs 1.2.0
 *   npm run version:bump -- 1.2.0
 *   npm run version:bump -- 1.3.0-beta.1 --dry-run
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const JSON_MANIFESTS = [
  "package.json",
  "plugins/android-emulator/package.json",
  "plugins/android-emulator/plugin.json",
  "plugins/android-emulator/orca-plugin.json",
  "plugins/ios-simulator/package.json",
  "plugins/ios-simulator/plugin.json",
  "plugins/ios-simulator/orca-plugin.json",
];

const SOURCE_VERSION_TARGETS = [
  {
    file: "plugins/android-emulator/server/index.mjs",
    pattern: /(name:\s*"android-emulator",\s*\n\s*version:\s*")([^"]+)(")/g,
    expectedMatches: 3,
  },
  {
    file: "plugins/ios-simulator/server/index.mjs",
    pattern: /(name:\s*"ios-simulator",\s*\n\s*version:\s*")([^"]+)(")/g,
    expectedMatches: 3,
  },
  {
    file: "plugins/android-emulator/ui/src/main.js",
    pattern: /(createHostApp\(\{\s*name:\s*"Android Emulator",\s*version:\s*")([^"]+)("\s*\}\))/g,
    expectedMatches: 1,
  },
  {
    file: "plugins/ios-simulator/ui/src/main.js",
    pattern: /(createHostApp\(\{\s*name:\s*"iOS Simulator",\s*version:\s*")([^"]+)("\s*\}\))/g,
    expectedMatches: 1,
  },
];

function parseArgs(argv) {
  let rawVersion = null;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--dry-run" || arg === "-n") {
      dryRun = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log("Usage: node scripts/bump-version.mjs <semver> [--dry-run]");
      process.exit(0);
    } else if (!arg.startsWith("-") && !rawVersion) {
      rawVersion = arg.replace(/^v/, "").trim();
    }
  }
  return { rawVersion, dryRun };
}

async function main() {
  const { rawVersion, dryRun } = parseArgs(process.argv.slice(2));
  if (!rawVersion || !SEMVER_RE.test(rawVersion)) {
    console.error(
      `Invalid or missing semver version: "${rawVersion || ""}". Expected format like 1.2.0 or 1.3.0-beta.1`
    );
    process.exit(1);
  }
  const prerelease = rawVersion.split("-")[1];
  if (prerelease && prerelease.split(".").some((id) => /^0\d+$/.test(id))) {
    console.error(`Invalid prerelease numeric identifier with leading zero: "${rawVersion}"`);
    process.exit(1);
  }

  const updates = [];

  for (const rel of JSON_MANIFESTS) {
    const abs = path.join(REPO_ROOT, rel);
    const raw = await fs.readFile(abs, "utf8");
    const parsed = JSON.parse(raw);
    const prev = parsed.version;
    if (prev !== rawVersion) {
      const next = raw.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${rawVersion}$3`);
      if (JSON.parse(next).version !== rawVersion) {
        throw new Error(`Failed to update version field cleanly in ${rel}`);
      }
      updates.push({ rel, prev, nextContent: next });
    } else {
      updates.push({ rel, prev, unchanged: true });
    }
  }

  for (const target of SOURCE_VERSION_TARGETS) {
    const abs = path.join(REPO_ROOT, target.file);
    const raw = await fs.readFile(abs, "utf8");
    let count = 0;
    const prevVersions = new Set();
    const next = raw.replace(target.pattern, (_, prefix, prev, suffix) => {
      count += 1;
      prevVersions.add(prev);
      return `${prefix}${rawVersion}${suffix}`;
    });
    if (count !== target.expectedMatches) {
      throw new Error(
        `Expected ${target.expectedMatches} version match(es) in ${target.file}, found ${count}`
      );
    }
    const prevLabel = [...prevVersions].join(", ");
    if (next !== raw) {
      updates.push({ rel: target.file, prev: prevLabel, nextContent: next });
    } else {
      updates.push({ rel: target.file, prev: prevLabel, unchanged: true });
    }
  }

  for (const item of updates) {
    if (item.unchanged) {
      console.log(`  = ${item.rel} (already ${rawVersion})`);
      continue;
    }
    if (!dryRun) {
      await fs.writeFile(path.join(REPO_ROOT, item.rel), item.nextContent, "utf8");
    }
    console.log(`  ${dryRun ? "~" : "✓"} ${item.rel}: ${item.prev} -> ${rawVersion}`);
  }

  console.log(
    dryRun
      ? `\nDry run complete for v${rawVersion} (no files modified).`
      : `\nSynced all manifests & entrypoints to v${rawVersion}. Next: npm run build`
  );
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
