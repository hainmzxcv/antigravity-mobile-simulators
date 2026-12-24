#!/usr/bin/env node
/**
 * Standalone Perfetto Automation & PerfettoSQL Analyzer CLI
 *
 * Usage:
 *   node scripts/perfetto-auto.mjs list-presets
 *   node scripts/perfetto-auto.mjs run <presetId|scenario.json> [--device <serial>] [--package <pkg>] [--iterations N] [--warmup] [--compare <baseline.json>] [--out <report.json>]
 *   node scripts/perfetto-auto.mjs analyze <trace.perfetto-trace> [--package <pkg>] [--budgets '{"maxP95Ms":16.6}'] [--out <report.json>]
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const { AndroidManager } = await import(path.join(REPO_ROOT, "plugins/android-emulator/server/android.mjs"));
const { AndroidProfiler } = await import(path.join(REPO_ROOT, "plugins/android-emulator/server/profiler.mjs"));
const {
  BUILTIN_SCENARIOS,
  analyzePerfettoTrace,
  compareAutomationRuns,
  evaluateBudgets,
} = await import(path.join(REPO_ROOT, "plugins/android-emulator/server/perfetto_automation.mjs"));

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[k] = true;
      } else {
        flags[k] = next;
        i++;
      }
    } else {
      pos.push(a);
    }
  }
  return { pos, flags };
}

function pad(str, len, alignRight = false) {
  const s = String(str ?? "");
  if (s.length >= len) return s;
  return alignRight ? " ".repeat(len - s.length) + s : s + " ".repeat(len - s.length);
}

function printUsage() {
  console.log(`
Perfetto Automation & SQL Analyzer CLI

Commands:
  list-presets
      List built-in Android Perfetto benchmark presets.

  run <presetId|scenario.json> [options]
      Run an automated benchmark scenario on a connected Android Emulator or USB device.
      --device <serial>       Target ADB serial or AVD name (defaults to active device)
      --package <pkg>         Target Android package name (defaults to foreground app)
      --iterations <N>        Measured iterations (median/P90 aggregated)
      --warmup                Run one untraced warmup pass before measured runs
      --label <text>          Human-readable run label
      --compare <file.json>   Compare results against a previously exported run JSON
      --out <report.json>     Save full JSON report to file
      --json                  Emit raw JSON to stdout

  analyze <trace.perfetto-trace> [options]
      Analyze any existing .perfetto-trace file via PerfettoSQL TraceProcessor.
      --package <pkg>         Target Android package name
      --budgets '<json>'      Performance budgets JSON (e.g. '{"maxP95Ms":16.6,"maxJankPct":5}')
      --out <report.json>     Save full JSON analysis to file
      --json                  Emit raw JSON to stdout
`.trim());
}

function printRunSummary(run) {
  const s = run.summary || {};
  console.log(`\n=== Perfetto Automation Report: ${run.scenarioName} ===`);
  console.log(`Device:   ${run.device} (${run.serial})`);
  console.log(`Package:  ${run.packageName} · Iterations: ${s.iterations || 1} · Elapsed: ${run.elapsedSec}s`);
  console.log(`Budget:   ${String(run.budget?.status || "info").toUpperCase()}`);
  if (run.tracePath) console.log(`Trace:    ${run.tracePath} (${run.sizeKB} KB)`);

  console.log("\nMetrics (Median across iterations):");
  const metricRows = [
    s.ttidMs != null && ["Startup TTID", `${s.ttidMs} ms`, run.stats?.ttidMs ? `min ${run.stats.ttidMs.min} / max ${run.stats.ttidMs.max}` : ""],
    s.jankyPct != null && ["Frame Jank", `${s.jankyPct}% (${s.jankyFrames}/${s.totalFrames})`, s.fps != null ? `${s.fps} fps` : ""],
    s.p95Ms != null && ["Frame Time", `P50 ${s.p50Ms ?? "-"} / P95 ${s.p95Ms} / P99 ${s.p99Ms ?? "-"} ms`, s.maxFrameMs != null ? `max ${s.maxFrameMs} ms` : ""],
    s.mainStallMaxMs != null && ["Main Stall Max", `${s.mainStallMaxMs} ms`, s.binderMainTotalMs ? `Binder ${s.binderMainTotalMs} ms` : ""],
    s.rnDetected && ["RN JS Stall Max", `${s.rnJsStallMaxMs ?? 0} ms`, "React Native detected"],
    s.peakRssMB != null && ["Peak Memory RSS", `${s.peakRssMB} MB`, s.deltaRssMB != null ? `Δ ${s.deltaRssMB >= 0 ? "+" : ""}${s.deltaRssMB} MB` : ""],
  ].filter(Boolean);
  for (const [k, v, extra] of metricRows) {
    console.log(`  ${pad(k, 18)} ${pad(v, 36)} ${extra}`);
  }

  if (run.budget?.checks?.length) {
    console.log("\nPerformance Budgets:");
    for (const ch of run.budget.checks) {
      const tag = ch.passed ? "[PASS]" : ch.status === "warn" ? "[WARN]" : "[FAIL]";
      console.log(`  ${tag} ${pad(ch.label, 18)} ${ch.actual}${ch.unit} <= ${ch.limit}${ch.unit}`);
    }
  }

  if (run.bottlenecks?.length) {
    console.log("\nTop Bottlenecks:");
    for (const b of run.bottlenecks.slice(0, 6)) {
      console.log(`  [${String(b.severity || "info").toUpperCase()}] ${b.title}`);
      if (b.detail) console.log(`         ${b.detail}`);
    }
  }

  if (run.diff?.rows?.length) {
    console.log(`\nBefore vs After Diff (${String(run.diff.verdict).toUpperCase()}):`);
    console.log(`  ${pad("Metric", 18)} ${pad("Baseline", 12, true)} ${pad("Candidate", 12, true)} ${pad("Delta", 14, true)}  Status`);
    for (const r of run.diff.rows) {
      const sign = r.delta > 0 ? "+" : "";
      console.log(
        `  ${pad(r.label, 18)} ${pad(`${r.baseline}${r.unit}`, 12, true)} ${pad(`${r.candidate}${r.unit}`, 12, true)} ${pad(`${sign}${r.delta}${r.unit} (${sign}${r.deltaPct}%)`, 14, true)}  ${r.status}`
      );
    }
  }
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0];

  if (!cmd || flags.help || flags.h) {
    printUsage();
    process.exit(0);
  }

  if (cmd === "list-presets") {
    if (flags.json) {
      console.log(JSON.stringify(BUILTIN_SCENARIOS, null, 2));
      return;
    }
    console.log("\nBuilt-in Perfetto Automation Presets:\n");
    for (const sc of BUILTIN_SCENARIOS) {
      console.log(`  ${pad(sc.id, 20)} ${sc.name} (${sc.tracePreset}, ${sc.defaultIterations}×)`);
      console.log(`  ${pad("", 20)} ${sc.description}\n`);
    }
    return;
  }

  if (cmd === "analyze") {
    const tracePath = pos[1];
    if (!tracePath) {
      console.error("Error: specify a .perfetto-trace file path.");
      process.exit(2);
    }
    let budgets = {};
    if (flags.budgets) {
      budgets = JSON.parse(String(flags.budgets));
    }
    const res = await analyzePerfettoTrace(path.resolve(tracePath), {
      packageName: flags.package ? String(flags.package) : "",
      budgets,
    });
    if (flags.out) {
      await fs.writeFile(path.resolve(String(flags.out)), JSON.stringify(res, null, 2), "utf8");
    }
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else if (!res.ok) {
      console.error(`Analysis failed: ${res.error || "unknown error"}`);
      process.exit(1);
    } else {
      console.log(`\n=== PerfettoSQL Trace Analysis: ${path.basename(tracePath)} ===`);
      console.log(`Package: ${res.packageName || "(all)"} · Duration: ${res.traceDurationMs}ms`);
      if (res.startup?.detected) {
        console.log(`Startup: ${res.startup.startupType} TTID ${res.startup.ttidMs}ms`);
      }
      if (res.frames) {
        console.log(
          `Frames:  ${res.frames.totalFrames} total · ${res.frames.jankyFrames} janky (${res.frames.jankyPct}%) · P50 ${res.frames.p50Ms}ms / P95 ${res.frames.p95Ms}ms / P99 ${res.frames.p99Ms}ms`
        );
      }
      if (res.memory?.peakRssMB) {
        console.log(`Memory:  Peak RSS ${res.memory.peakRssMB} MB (Δ ${res.memory.deltaRssMB >= 0 ? "+" : ""}${res.memory.deltaRssMB} MB)`);
      }
      if (res.bottlenecks?.length) {
        console.log("\nTop Bottlenecks:");
        for (const b of res.bottlenecks) {
          console.log(`  [${String(b.severity).toUpperCase()}] ${b.title} — ${b.detail}`);
        }
      }
      if (res.budget?.checks?.length) {
        const evalRes = evaluateBudgets(
          {
            ttidMs: res.startup?.detected ? res.startup.ttidMs : null,
            jankyPct: res.frames?.jankyPct,
            p95Ms: res.frames?.p95Ms,
            mainStallMaxMs: res.stalls?.mainStallMaxMs,
            binderMainTotalMs: res.stalls?.binderMainTotalMs,
            peakRssMB: res.memory?.peakRssMB,
          },
          budgets
        );
        console.log(`\nBudget:  ${evalRes.status.toUpperCase()}`);
        for (const c of evalRes.checks) {
          console.log(`  [${c.passed ? "PASS" : "FAIL"}] ${c.label}: ${c.actual}${c.unit} <= ${c.limit}${c.unit}`);
        }
        if (evalRes.status === "fail") process.exit(1);
      }
    }
    return;
  }

  if (cmd === "run") {
    const targetArg = pos[1];
    if (!targetArg) {
      console.error("Error: specify a preset ID (e.g. cold_startup) or path to a scenario.json file.");
      process.exit(2);
    }

    let scenarioId = undefined;
    let scenario = undefined;
    const maybeFile = path.resolve(targetArg);
    try {
      const raw = await fs.readFile(maybeFile, "utf8");
      scenario = JSON.parse(raw);
    } catch {
      scenarioId = targetArg;
    }

    const dataDir = path.join(os.homedir(), ".gemini/config/plugins/android-emulator/data");
    const android = new AndroidManager();
    const profiler = new AndroidProfiler(android, dataDir);

    try {
      const dev = await android.resolveDevice(flags.device ? String(flags.device) : undefined);
      const res = await profiler.automation.runScenario(dev.serial, {
        scenarioId,
        scenario,
        packageName: flags.package ? String(flags.package) : undefined,
        iterations: flags.iterations ? Number(flags.iterations) : undefined,
        warmup: Boolean(flags.warmup),
        label: flags.label ? String(flags.label) : undefined,
        compareToBaseline: !flags.compare,
      });

      const run = res.run;
      if (!run) {
        console.error("Run cancelled or produced no output.");
        process.exit(1);
      }

      if (flags.compare) {
        const baseRaw = JSON.parse(await fs.readFile(path.resolve(String(flags.compare)), "utf8"));
        const baselineRun = baseRaw.run || baseRaw;
        run.diff = compareAutomationRuns(baselineRun, run);
      }

      if (flags.out) {
        await fs.writeFile(path.resolve(String(flags.out)), JSON.stringify(run, null, 2), "utf8");
      }

      if (flags.json) {
        console.log(JSON.stringify(run, null, 2));
      } else {
        printRunSummary(run);
      }

      if (run.budget?.status === "fail") {
        process.exit(1);
      }
    } finally {
      profiler.dispose();
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printUsage();
  process.exit(2);
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
