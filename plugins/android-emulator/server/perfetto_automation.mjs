import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveAnalyzerScript() {
  const candidates = [
    process.env.AGY_PERFETTO_ANALYZER,
    path.join(__dirname, "perfetto_analyzer.py"),
    path.resolve(__dirname, "../server/perfetto_analyzer.py"),
  ].filter(Boolean);
  for (const p of candidates) {
    if (fsSync.existsSync(p)) return p;
  }
  return path.join(__dirname, "perfetto_analyzer.py");
}
const ANALYZER_SCRIPT = resolveAnalyzerScript();

const EXEC_ENV = {
  ...process.env,
  PATH: `${process.env.PATH || ""}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
};

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function calcStats(values) {
  const nums = (values || []).filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return null;
  const n = nums.length;
  const median = n % 2 === 1 ? nums[(n - 1) >> 1] : (nums[n / 2 - 1] + nums[n / 2]) / 2;
  const p90Idx = Math.min(n - 1, Math.max(0, Math.ceil(0.9 * n) - 1));
  const avg = nums.reduce((a, b) => a + b, 0) / n;
  return {
    median: round1(median),
    avg: round1(avg),
    min: round1(nums[0]),
    max: round1(nums[n - 1]),
    p90: round1(nums[p90Idx]),
    samples: nums.map((x) => round1(x)),
  };
}

// =============================================================================
// Built-in Production Scenarios (Platform-Agnostic Schema v1)
// =============================================================================
export const BUILTIN_SCENARIOS = [
  {
    schemaVersion: 1,
    id: "cold_startup",
    name: "Cold Startup (TTID)",
    description: "Force-stops target app, performs a cold launch inside Perfetto, and extracts TTID & opinionated startup phases.",
    platform: "android",
    builtin: true,
    tracePreset: "startup",
    defaultIterations: 3,
    preSteps: [
      { type: "force_stop" },
      { type: "wait", ms: 600 },
    ],
    steps: [
      { type: "launch" },
      { type: "wait", ms: 3400 },
    ],
    budgets: {
      maxStartupMs: 1000,
      maxP95Ms: 24,
      maxJankPct: 10,
      maxMainStallMs: 80,
    },
  },
  {
    schemaVersion: 1,
    id: "scroll_jank",
    name: "Scroll / List Jank Stress",
    description: "Runs 7 alternating high-velocity vertical flings to stress RecyclerView / FlatList frame rendering and RN JS bridge.",
    platform: "android",
    builtin: true,
    tracePreset: "ui_jank",
    defaultIterations: 2,
    preSteps: [],
    steps: [
      { type: "wait", ms: 300 },
      { type: "swipe", startRx: 0.5, startRy: 0.78, endRx: 0.5, endRy: 0.24, durationMs: 220 },
      { type: "wait", ms: 420 },
      { type: "swipe", startRx: 0.5, startRy: 0.78, endRx: 0.5, endRy: 0.24, durationMs: 220 },
      { type: "wait", ms: 420 },
      { type: "swipe", startRx: 0.5, startRy: 0.78, endRx: 0.5, endRy: 0.24, durationMs: 220 },
      { type: "wait", ms: 420 },
      { type: "swipe", startRx: 0.5, startRy: 0.78, endRx: 0.5, endRy: 0.24, durationMs: 220 },
      { type: "wait", ms: 450 },
      { type: "swipe", startRx: 0.5, startRy: 0.26, endRx: 0.5, endRy: 0.78, durationMs: 240 },
      { type: "wait", ms: 420 },
      { type: "swipe", startRx: 0.5, startRy: 0.26, endRx: 0.5, endRy: 0.78, durationMs: 240 },
      { type: "wait", ms: 420 },
      { type: "swipe", startRx: 0.5, startRy: 0.26, endRx: 0.5, endRy: 0.78, durationMs: 240 },
      { type: "wait", ms: 350 },
    ],
    budgets: {
      maxP95Ms: 16.6,
      maxJankPct: 5,
      maxMainStallMs: 32,
      maxRnJsStallMs: 32,
    },
  },
  {
    schemaVersion: 1,
    id: "tab_nav_churn",
    name: "Navigation / Tab Churn",
    description: "Cycles through bottom navigation tabs repeatedly to surface layout inflation spikes, sync Binder IPC, and memory churn.",
    platform: "android",
    builtin: true,
    tracePreset: "ui_jank",
    defaultIterations: 2,
    preSteps: [],
    steps: [
      { type: "wait", ms: 300 },
      { type: "tap", rx: 0.5, ry: 0.93 },
      { type: "wait", ms: 650 },
      { type: "tap", rx: 0.82, ry: 0.93 },
      { type: "wait", ms: 650 },
      { type: "tap", rx: 0.18, ry: 0.93 },
      { type: "wait", ms: 650 },
      { type: "tap", rx: 0.5, ry: 0.93 },
      { type: "wait", ms: 650 },
      { type: "tap", rx: 0.18, ry: 0.93 },
      { type: "wait", ms: 550 },
    ],
    budgets: {
      maxP95Ms: 20,
      maxJankPct: 8,
      maxMainStallMs: 40,
    },
  },
  {
    schemaVersion: 1,
    id: "full_system_soak",
    name: "Full System + Power Soak",
    description: "6-second full ftrace, Binder IPC, ART lock contention, memory RSS, and SurfaceFlinger capture for active foreground workload.",
    platform: "android",
    builtin: true,
    tracePreset: "full",
    defaultIterations: 1,
    preSteps: [],
    steps: [{ type: "wait", ms: 6000 }],
    budgets: {
      maxP95Ms: 16.6,
      maxJankPct: 5,
      maxMainStallMs: 32,
      maxBinderMainMs: 50,
    },
  },
];

export const DEFAULT_AUTO_TRIGGER = {
  enabled: false,
  jankPctThreshold: 20,
  p95MsThreshold: 40,
  rnJsPctThreshold: 80,
  durationSec: 5,
  cooldownSec: 45,
  lastTriggeredAt: 0,
  triggerCount: 0,
};

// =============================================================================
// Scenario Normalization & Helpers
// =============================================================================
const VALID_STEP_TYPES = new Set([
  "force_stop",
  "launch",
  "open_url",
  "tap",
  "swipe",
  "type",
  "button",
  "wait",
  "force_gc",
  "repeat",
]);

export function sanitizeSteps(steps, depth = 0) {
  if (!Array.isArray(steps) || depth > 3) return [];
  const out = [];
  for (const raw of steps) {
    if (!raw || typeof raw !== "object") continue;
    const type = String(raw.type || "").trim().toLowerCase();
    if (!VALID_STEP_TYPES.has(type)) continue;

    if (type === "wait") {
      out.push({ type: "wait", ms: clamp(Math.round(Number(raw.ms) || 500), 50, 30000) });
    } else if (type === "force_stop" || type === "force_gc") {
      out.push({
        type,
        ...(raw.packageName ? { packageName: String(raw.packageName).trim() } : {}),
      });
    } else if (type === "launch") {
      out.push({
        type: "launch",
        ...(raw.packageName ? { packageName: String(raw.packageName).trim() } : {}),
        ...(raw.activity ? { activity: String(raw.activity).trim() } : {}),
      });
    } else if (type === "open_url") {
      if (!raw.url) continue;
      out.push({ type: "open_url", url: String(raw.url).trim() });
    } else if (type === "tap") {
      const s = { type: "tap" };
      if (raw.rx !== undefined && raw.ry !== undefined) {
        s.rx = round2(clamp(Number(raw.rx) || 0.5, 0, 1));
        s.ry = round2(clamp(Number(raw.ry) || 0.5, 0, 1));
      } else if (raw.x !== undefined && raw.y !== undefined) {
        s.x = Math.round(Number(raw.x) || 0);
        s.y = Math.round(Number(raw.y) || 0);
      } else if (raw.id || raw.text || raw.desc) {
        if (raw.id) s.id = String(raw.id);
        if (raw.text) s.text = String(raw.text);
        if (raw.desc) s.desc = String(raw.desc);
      } else {
        continue;
      }
      if (raw.count && Number(raw.count) > 1) s.count = clamp(Math.round(Number(raw.count)), 1, 5);
      if (raw.holdMs && Number(raw.holdMs) >= 100) s.holdMs = clamp(Math.round(Number(raw.holdMs)), 100, 5000);
      if (raw.label) s.label = String(raw.label).slice(0, 48);
      out.push(s);
    } else if (type === "swipe") {
      const s = { type: "swipe" };
      if (
        raw.startRx !== undefined &&
        raw.startRy !== undefined &&
        raw.endRx !== undefined &&
        raw.endRy !== undefined
      ) {
        s.startRx = round2(clamp(Number(raw.startRx) || 0.5, 0, 1));
        s.startRy = round2(clamp(Number(raw.startRy) || 0.75, 0, 1));
        s.endRx = round2(clamp(Number(raw.endRx) || 0.5, 0, 1));
        s.endRy = round2(clamp(Number(raw.endRy) || 0.25, 0, 1));
      } else if (
        raw.startX !== undefined &&
        raw.startY !== undefined &&
        raw.endX !== undefined &&
        raw.endY !== undefined
      ) {
        s.startX = Math.round(Number(raw.startX) || 0);
        s.startY = Math.round(Number(raw.startY) || 0);
        s.endX = Math.round(Number(raw.endX) || 0);
        s.endY = Math.round(Number(raw.endY) || 0);
      } else if (raw.gesture || raw.direction) {
        s.gesture = String(raw.gesture || raw.direction).toLowerCase();
      } else {
        continue;
      }
      s.durationMs = clamp(Math.round(Number(raw.durationMs) || 240), 60, 4000);
      if (raw.label) s.label = String(raw.label).slice(0, 48);
      out.push(s);
    } else if (type === "type") {
      const s = { type: "type" };
      if (raw.text !== undefined) s.text = String(raw.text);
      if (raw.key) s.key = String(raw.key);
      if (raw.keycode !== undefined) s.keycode = Math.round(Number(raw.keycode));
      if (raw.clearFirst) s.clearFirst = true;
      if (raw.pressEnter) s.pressEnter = true;
      out.push(s);
    } else if (type === "button") {
      if (!raw.button) continue;
      out.push({
        type: "button",
        button: String(raw.button).trim().toLowerCase(),
        ...(raw.longPress ? { longPress: true } : {}),
      });
    } else if (type === "repeat") {
      const inner = sanitizeSteps(raw.steps, depth + 1);
      if (!inner.length) continue;
      out.push({
        type: "repeat",
        count: clamp(Math.round(Number(raw.count) || 2), 1, 50),
        steps: inner,
      });
    }
  }
  return out;
}

export function flattenSteps(steps) {
  const flat = [];
  for (const s of steps || []) {
    if (s.type === "repeat") {
      const count = clamp(Number(s.count) || 1, 1, 50);
      const inner = flattenSteps(s.steps || []);
      for (let i = 0; i < count; i++) flat.push(...inner);
    } else {
      flat.push(s);
    }
  }
  return flat;
}

export function estimateStepsDurationSec(steps) {
  let ms = 0;
  for (const s of flattenSteps(steps)) {
    if (s.type === "wait") ms += s.ms || 500;
    else if (s.type === "swipe") ms += (s.durationMs || 240) + 180;
    else if (s.type === "tap") ms += (s.holdMs || 0) + 220;
    else if (s.type === "launch") ms += 600;
    else if (s.type === "type") ms += 350;
    else ms += 250;
  }
  return Math.max(3, Math.min(58, Math.ceil(ms / 1000) + 3));
}

export function normalizeScenario(raw = {}) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid scenario payload: expected an object.");
  }
  const name = String(raw.name || "").trim() || "Custom Scenario";
  const slug =
    String(raw.id || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "") ||
    `custom_${crypto.randomBytes(3).toString("hex")}`;

  const presetRaw = String(raw.tracePreset || "ui_jank").trim().toLowerCase();
  const tracePreset = ["ui_jank", "startup", "full", "memory"].includes(presetRaw) ? presetRaw : "ui_jank";

  const preSteps = sanitizeSteps(raw.preSteps || []);
  const steps = sanitizeSteps(raw.steps || []);
  if (!steps.length) {
    throw new Error("Scenario must contain at least one valid measured step.");
  }

  const budgets = {};
  if (raw.budgets && typeof raw.budgets === "object") {
    for (const k of [
      "maxStartupMs",
      "maxP95Ms",
      "maxJankPct",
      "maxMainStallMs",
      "maxRnJsStallMs",
      "maxBinderMainMs",
      "maxPeakRssMB",
    ]) {
      if (raw.budgets[k] !== undefined && raw.budgets[k] !== null && raw.budgets[k] !== "") {
        const num = Number(raw.budgets[k]);
        if (Number.isFinite(num) && num > 0) budgets[k] = round1(num);
      }
    }
  }

  return {
    schemaVersion: 1,
    id: slug,
    name: name.slice(0, 72),
    description: String(raw.description || "").trim().slice(0, 240),
    platform: raw.platform === "ios" ? "ios" : "android",
    builtin: Boolean(raw.builtin),
    packageName: raw.packageName ? String(raw.packageName).trim() : undefined,
    tracePreset,
    defaultIterations: clamp(Math.round(Number(raw.defaultIterations) || 1), 1, 10),
    preSteps,
    steps,
    budgets,
    updatedAt: Date.now(),
  };
}

// =============================================================================
// PerfettoSQL Trace Analyzer Bridge
// =============================================================================
export async function analyzePerfettoTrace(tracePath, { packageName = "", budgets = {} } = {}) {
  if (!tracePath) {
    return { ok: false, available: false, error: "No trace path provided." };
  }
  const args = [ANALYZER_SCRIPT, tracePath];
  if (packageName && packageName !== "__foreground__" && packageName !== "__system__" && packageName !== "System") {
    args.push("--package", packageName);
  }
  if (budgets && Object.keys(budgets).length > 0) {
    args.push("--budgets", JSON.stringify(budgets));
  }
  try {
    const { stdout } = await execFileAsync("python3", args, {
      env: EXEC_ENV,
      timeout: 45000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout.trim());
    return parsed;
  } catch (err) {
    // If analyzer wrote JSON to stdout even on non-zero exit, parse it
    if (err?.stdout) {
      try {
        return JSON.parse(String(err.stdout).trim());
      } catch {}
    }
    return {
      ok: false,
      available: false,
      engine: "perfetto_trace_processor",
      error: err?.message || String(err),
    };
  }
}

// =============================================================================
// Multi-Iteration Statistical Aggregation & Budget Evaluator
// =============================================================================
export function evaluateBudgets(metrics, budgets = {}) {
  const checks = [];
  const checkMetric = (key, budgetKey, label, unit) => {
    const limit = Number(budgets?.[budgetKey]);
    const actual = metrics?.[key];
    if (!Number.isFinite(limit) || limit <= 0 || actual === null || actual === undefined || !Number.isFinite(actual)) {
      return;
    }
    const passed = actual <= limit;
    const warn = !passed && actual <= limit * 1.15;
    checks.push({
      metric: key,
      label,
      actual: round1(actual),
      limit: round1(limit),
      unit,
      passed,
      status: passed ? "pass" : warn ? "warn" : "fail",
    });
  };

  checkMetric("ttidMs", "maxStartupMs", "Startup TTID", "ms");
  checkMetric("jankyPct", "maxJankPct", "Janky Frames", "%");
  checkMetric("p95Ms", "maxP95Ms", "P95 Frame Time", "ms");
  checkMetric("mainStallMaxMs", "maxMainStallMs", "Max Main Stall", "ms");
  checkMetric("rnJsStallMaxMs", "maxRnJsStallMs", "Max RN JS Stall", "ms");
  checkMetric("binderMainTotalMs", "maxBinderMainMs", "Main Binder IPC", "ms");
  checkMetric("peakRssMB", "maxPeakRssMB", "Peak Memory RSS", "MB");

  let status = "pass";
  if (checks.some((c) => c.status === "fail")) status = "fail";
  else if (checks.some((c) => c.status === "warn")) status = "warn";
  else if (!checks.length) status = "info";

  return { status, checks };
}

function extractIterationMetrics(it) {
  const a = it.analysis;
  const fallback = it.captureSummary || {};
  if (a && a.ok && a.available) {
    const rnMax = (a.stalls?.rnJsSlowSlices || []).reduce((m, s) => Math.max(m, Number(s.maxMs) || 0), 0);
    const lockTotal = (a.stalls?.lockContention || []).reduce((s, r) => s + (Number(r.totalMs) || 0), 0);
    return {
      ttidMs: a.startup?.detected ? Number(a.startup.ttidMs) : null,
      startupType: a.startup?.startupType || null,
      totalFrames: Number(a.frames?.totalFrames) || 0,
      jankyFrames: Number(a.frames?.jankyFrames) || 0,
      jankyPct: a.frames?.totalFrames > 0 ? Number(a.frames.jankyPct) : fallback.jankyPct ?? null,
      fps: a.frames?.totalFrames > 0 ? Number(a.frames.fps) : fallback.fps ?? null,
      p50Ms: a.frames?.totalFrames > 0 ? Number(a.frames.p50Ms) : null,
      p90Ms: a.frames?.totalFrames > 0 ? Number(a.frames.p90Ms) : null,
      p95Ms: a.frames?.totalFrames > 0 ? Number(a.frames.p95Ms) : fallback.p95Ms ?? null,
      p99Ms: a.frames?.totalFrames > 0 ? Number(a.frames.p99Ms) : null,
      maxFrameMs: a.frames?.totalFrames > 0 ? Number(a.frames.maxMs) : null,
      mainStallMaxMs: Number(a.stalls?.mainStallMaxMs) || 0,
      rnDetected: Boolean(a.stalls?.rnDetected),
      rnJsStallMaxMs: rnMax > 0 ? round1(rnMax) : null,
      binderMainTotalMs: Number(a.stalls?.binderMainTotalMs) || 0,
      lockBlockedMs: round1(lockTotal),
      gcTotalMs: Number(a.stalls?.gcPauses?.totalMs) || 0,
      gcCount: Number(a.stalls?.gcPauses?.count) || 0,
      runnablePct: a.stalls?.threadStates?.main?.runnablePctOfActive ?? null,
      peakRssMB: a.memory?.peakRssMB || fallback.peakMemMB || null,
      deltaRssMB: a.memory?.deltaRssMB ?? null,
      avgCpuPct: fallback.avgCpuPct ?? null,
    };
  }

  return {
    ttidMs: null,
    startupType: null,
    totalFrames: 0,
    jankyFrames: 0,
    jankyPct: fallback.jankyPct ?? null,
    fps: fallback.fps ?? null,
    p50Ms: null,
    p90Ms: null,
    p95Ms: fallback.p95Ms ?? null,
    p99Ms: null,
    maxFrameMs: null,
    mainStallMaxMs: null,
    rnDetected: false,
    rnJsStallMaxMs: null,
    binderMainTotalMs: null,
    lockBlockedMs: null,
    gcTotalMs: null,
    gcCount: 0,
    runnablePct: null,
    peakRssMB: fallback.peakMemMB ?? null,
    deltaRssMB: null,
    avgCpuPct: fallback.avgCpuPct ?? null,
  };
}

export function aggregateIterationReports(iterations, budgets = {}) {
  const valid = (iterations || []).filter(Boolean);
  const perIterMetrics = valid.map(extractIterationMetrics);

  const metricKeys = [
    "ttidMs",
    "jankyPct",
    "fps",
    "p50Ms",
    "p90Ms",
    "p95Ms",
    "p99Ms",
    "maxFrameMs",
    "mainStallMaxMs",
    "rnJsStallMaxMs",
    "binderMainTotalMs",
    "lockBlockedMs",
    "gcTotalMs",
    "runnablePct",
    "peakRssMB",
    "deltaRssMB",
    "avgCpuPct",
  ];

  const stats = {};
  const summary = {};
  for (const k of metricKeys) {
    const s = calcStats(perIterMetrics.map((m) => m[k]));
    if (s) {
      stats[k] = s;
      summary[k] = s.median;
    } else {
      summary[k] = null;
    }
  }

  // Integer sums/medians
  const totalFramesStats = calcStats(perIterMetrics.map((m) => m.totalFrames));
  const jankyFramesStats = calcStats(perIterMetrics.map((m) => m.jankyFrames));
  summary.totalFrames = totalFramesStats ? Math.round(totalFramesStats.median) : 0;
  summary.jankyFrames = jankyFramesStats ? Math.round(jankyFramesStats.median) : 0;
  summary.rnDetected = perIterMetrics.some((m) => m.rnDetected);
  summary.startupType = perIterMetrics.find((m) => m.startupType)?.startupType || null;
  summary.iterations = valid.length;
  summary.analyzerAvailable = valid.some((it) => it.analysis?.ok && it.analysis?.available);

  // Pick the representative iteration closest to median primary metric
  let repIdx = 0;
  if (valid.length > 1) {
    const primaryKey = summary.ttidMs !== null ? "ttidMs" : summary.p95Ms !== null ? "p95Ms" : "jankyPct";
    const targetVal = summary[primaryKey];
    if (targetVal !== null && targetVal !== undefined) {
      let bestDist = Infinity;
      for (let i = 0; i < perIterMetrics.length; i++) {
        const v = perIterMetrics[i][primaryKey];
        if (v === null || v === undefined) continue;
        const d = Math.abs(v - targetVal);
        if (d < bestDist) {
          bestDist = d;
          repIdx = i;
        }
      }
    }
  }

  const rep = valid[repIdx] || valid[0] || null;
  const repAnalysis = rep?.analysis || null;
  const budget = evaluateBudgets(summary, budgets);

  return {
    summary,
    stats,
    budget,
    representativeIndex: repIdx,
    representativeTracePath: rep?.tracePath || null,
    representativeSizeKB: rep?.sizeKB || 0,
    startup: repAnalysis?.startup || null,
    worstFrames: repAnalysis?.frames?.worstFrames || [],
    stalls: repAnalysis?.stalls || null,
    memory: repAnalysis?.memory || null,
    bottlenecks: repAnalysis?.bottlenecks || [],
  };
}

// =============================================================================
// Before vs After Regression Diff Engine
// =============================================================================
const DIFF_METRICS = [
  { key: "ttidMs", label: "Startup TTID", unit: "ms", lowerIsBetter: true, noiseAbs: 15, noisePct: 3 },
  { key: "jankyPct", label: "Janky Frames", unit: "%", lowerIsBetter: true, noiseAbs: 1.0, noisePct: 8 },
  { key: "p95Ms", label: "P95 Frame Time", unit: "ms", lowerIsBetter: true, noiseAbs: 1.2, noisePct: 5 },
  { key: "p50Ms", label: "P50 Frame Time", unit: "ms", lowerIsBetter: true, noiseAbs: 0.8, noisePct: 5 },
  { key: "fps", label: "Active FPS", unit: "fps", lowerIsBetter: false, noiseAbs: 1.5, noisePct: 3 },
  { key: "mainStallMaxMs", label: "Max Main Stall", unit: "ms", lowerIsBetter: true, noiseAbs: 5.0, noisePct: 8 },
  { key: "rnJsStallMaxMs", label: "Max RN JS Stall", unit: "ms", lowerIsBetter: true, noiseAbs: 5.0, noisePct: 8 },
  { key: "binderMainTotalMs", label: "Main Binder IPC", unit: "ms", lowerIsBetter: true, noiseAbs: 5.0, noisePct: 10 },
  { key: "peakRssMB", label: "Peak Memory RSS", unit: "MB", lowerIsBetter: true, noiseAbs: 5.0, noisePct: 4 },
];

export function compareAutomationRuns(baselineRun, candidateRun) {
  if (!baselineRun || !candidateRun) return null;
  const baseM = baselineRun.summary || {};
  const candM = candidateRun.summary || {};

  const rows = [];
  let improvedCount = 0;
  let regressedCount = 0;

  for (const def of DIFF_METRICS) {
    const bVal = baseM[def.key];
    const cVal = candM[def.key];
    if (bVal === null || bVal === undefined || cVal === null || cVal === undefined) continue;
    if (!Number.isFinite(Number(bVal)) || !Number.isFinite(Number(cVal))) continue;

    const baseNum = round1(bVal);
    const candNum = round1(cVal);
    const delta = round1(candNum - baseNum);
    const deltaPct = baseNum !== 0 ? round1(((candNum - baseNum) / Math.abs(baseNum)) * 100) : candNum === 0 ? 0 : 100;

    const significant = Math.abs(delta) >= def.noiseAbs && Math.abs(deltaPct) >= def.noisePct;
    let status = "unchanged";
    if (significant) {
      const isGood = def.lowerIsBetter ? delta < 0 : delta > 0;
      status = isGood ? "improved" : "regressed";
      if (isGood) improvedCount += 1;
      else regressedCount += 1;
    }

    rows.push({
      key: def.key,
      label: def.label,
      unit: def.unit,
      lowerIsBetter: def.lowerIsBetter,
      baseline: baseNum,
      candidate: candNum,
      delta,
      deltaPct,
      status,
    });
  }

  let verdict = "unchanged";
  if (regressedCount > 0 && improvedCount === 0) verdict = "regressed";
  else if (improvedCount > 0 && regressedCount === 0) verdict = "improved";
  else if (improvedCount > 0 && regressedCount > 0) verdict = "mixed";

  const headlineParts = rows
    .filter((r) => r.status !== "unchanged")
    .slice(0, 3)
    .map((r) => `${r.label} ${r.delta > 0 ? "+" : ""}${r.delta}${r.unit} (${r.deltaPct > 0 ? "+" : ""}${r.deltaPct}%)`);

  return {
    baselineId: baselineRun.id,
    baselineLabel: baselineRun.label || baselineRun.scenarioName,
    baselineTs: baselineRun.ts,
    candidateId: candidateRun.id,
    candidateLabel: candidateRun.label || candidateRun.scenarioName,
    candidateTs: candidateRun.ts,
    verdict,
    improvedCount,
    regressedCount,
    headline: headlineParts.length ? headlineParts.join(" · ") : "No statistically significant change vs baseline.",
    rows,
  };
}

// =============================================================================
// PerfettoAutomation Engine (Scenarios, Runner, Store, Diff, Auto-Trigger)
// =============================================================================
export class PerfettoAutomation {
  constructor(androidManager, profiler, rootDataDir) {
    this.android = androidManager;
    this.profiler = profiler;
    this.dataDir = path.join(rootDataDir, "profiler");

    this.scenariosFile = path.join(this.dataDir, "scenarios.json");
    this.runsFile = path.join(this.dataDir, "automation_runs.json");
    this.baselinesFile = path.join(this.dataDir, "baselines.json");
    this.autoTriggerFile = path.join(this.dataDir, "auto_trigger.json");

    this.customScenarios = [];
    this.runs = [];
    this.baselines = {}; // { [scenarioId]: runId }
    this.autoTrigger = { ...DEFAULT_AUTO_TRIGGER };
    this.loaded = false;

    this.activeRun = null;
    this.cancelRequested = false;
    this._anomalyBusy = false;
    this.onEvent = null;
  }

  setDataDir(rootDataDir) {
    this.dataDir = path.join(rootDataDir, "profiler");
    this.scenariosFile = path.join(this.dataDir, "scenarios.json");
    this.runsFile = path.join(this.dataDir, "automation_runs.json");
    this.baselinesFile = path.join(this.dataDir, "baselines.json");
    this.autoTriggerFile = path.join(this.dataDir, "auto_trigger.json");
    this.loaded = false;
  }

  _emitEvent(event) {
    if (typeof this.onEvent === "function") {
      try {
        this.onEvent(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  async ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    await fs.mkdir(this.dataDir, { recursive: true }).catch(() => {});

    const readJson = async (fp, fallback) => {
      try {
        const raw = await fs.readFile(fp, "utf8");
        return JSON.parse(raw);
      } catch {
        return fallback;
      }
    };

    const savedScenarios = await readJson(this.scenariosFile, []);
    if (Array.isArray(savedScenarios)) {
      this.customScenarios = savedScenarios.filter((s) => s && s.id && !s.builtin);
    }
    const savedRuns = await readJson(this.runsFile, []);
    if (Array.isArray(savedRuns)) {
      this.runs = savedRuns.slice(0, 30);
    }
    const savedBaselines = await readJson(this.baselinesFile, {});
    if (savedBaselines && typeof savedBaselines === "object") {
      this.baselines = savedBaselines;
    }
    const savedTrigger = await readJson(this.autoTriggerFile, null);
    if (savedTrigger && typeof savedTrigger === "object") {
      this.autoTrigger = { ...DEFAULT_AUTO_TRIGGER, ...savedTrigger };
    }
  }

  async _persist(filePath, data) {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmp = `${filePath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await fs.rename(tmp, filePath);
  }

  listScenarios() {
    return [...BUILTIN_SCENARIOS, ...this.customScenarios];
  }

  getScenario(id) {
    return this.listScenarios().find((s) => s.id === id) || null;
  }

  async saveScenario(rawScenario) {
    await this.ensureLoaded();
    const norm = normalizeScenario({ ...rawScenario, builtin: false });
    // Prevent overwriting a builtin ID; suffix custom if colliding
    if (BUILTIN_SCENARIOS.some((b) => b.id === norm.id)) {
      norm.id = `${norm.id}_custom_${crypto.randomBytes(2).toString("hex")}`;
    }
    const idx = this.customScenarios.findIndex((s) => s.id === norm.id);
    if (idx >= 0) this.customScenarios[idx] = norm;
    else this.customScenarios.unshift(norm);
    await this._persist(this.scenariosFile, this.customScenarios);
    return { ok: true, scenario: norm, scenarios: this.listScenarios() };
  }

  async deleteScenario(id) {
    await this.ensureLoaded();
    if (BUILTIN_SCENARIOS.some((b) => b.id === id)) {
      throw new Error(`Built-in scenario "${id}" cannot be deleted.`);
    }
    const before = this.customScenarios.length;
    this.customScenarios = this.customScenarios.filter((s) => s.id !== id);
    if (this.customScenarios.length !== before) {
      await this._persist(this.scenariosFile, this.customScenarios);
    }
    return { ok: true, id, scenarios: this.listScenarios() };
  }

  async setBaseline(scenarioId, runId) {
    await this.ensureLoaded();
    const run = this.runs.find((r) => r.id === runId);
    if (!run) throw new Error(`Run "${runId}" not found.`);
    const key = scenarioId || run.scenarioId;
    if (!key) throw new Error("Missing scenarioId for baseline.");
    this.baselines[key] = run.id;
    await this._persist(this.baselinesFile, this.baselines);
    return { ok: true, scenarioId: key, baselineRunId: run.id, baselines: { ...this.baselines } };
  }

  async deleteRun(runId) {
    await this.ensureLoaded();
    const target = this.runs.find((r) => r.id === runId);
    this.runs = this.runs.filter((r) => r.id !== runId);
    for (const [scId, bId] of Object.entries(this.baselines)) {
      if (bId === runId) delete this.baselines[scId];
    }
    // Remove trace files belonging solely to this run
    if (target?.iterations) {
      for (const it of target.iterations) {
        if (it.tracePath) await fs.unlink(it.tracePath).catch(() => {});
      }
    }
    await this._persist(this.runsFile, this.runs);
    await this._persist(this.baselinesFile, this.baselines);
    return { ok: true, deletedId: runId };
  }

  getRun(runId) {
    return this.runs.find((r) => r.id === runId) || null;
  }

  listRuns({ scenarioId, limit = 20 } = {}) {
    let list = this.runs;
    if (scenarioId) list = list.filter((r) => r.scenarioId === scenarioId);
    return list.slice(0, clamp(Number(limit) || 20, 1, 50));
  }

  compareRuns(baselineId, candidateId) {
    const b = this.getRun(baselineId);
    const c = this.getRun(candidateId);
    if (!b) throw new Error(`Baseline run "${baselineId}" not found.`);
    if (!c) throw new Error(`Candidate run "${candidateId}" not found.`);
    return compareAutomationRuns(b, c);
  }

  async updateAutoTrigger(patch = {}) {
    await this.ensureLoaded();
    const next = { ...this.autoTrigger };
    if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
    if (patch.jankPctThreshold !== undefined) {
      next.jankPctThreshold = clamp(Number(patch.jankPctThreshold) || 20, 3, 95);
    }
    if (patch.p95MsThreshold !== undefined) {
      next.p95MsThreshold = clamp(Number(patch.p95MsThreshold) || 40, 16, 250);
    }
    if (patch.rnJsPctThreshold !== undefined) {
      next.rnJsPctThreshold = clamp(Number(patch.rnJsPctThreshold) || 80, 30, 100);
    }
    if (patch.durationSec !== undefined) {
      next.durationSec = clamp(Math.round(Number(patch.durationSec) || 5), 3, 15);
    }
    if (patch.cooldownSec !== undefined) {
      next.cooldownSec = clamp(Math.round(Number(patch.cooldownSec) || 45), 15, 600);
    }
    this.autoTrigger = next;
    await this._persist(this.autoTriggerFile, this.autoTrigger);
    return { ok: true, autoTrigger: { ...this.autoTrigger } };
  }

  getPollState() {
    return {
      scenarios: this.listScenarios(),
      baselines: { ...this.baselines },
      activeRun: this.activeRun ? { ...this.activeRun } : null,
      autoTrigger: { ...this.autoTrigger },
      runs: this.runs.slice(0, 20),
    };
  }

  async _sleepCooperative(ms) {
    const end = Date.now() + Math.max(0, ms);
    while (Date.now() < end) {
      if (this.cancelRequested) throw new Error("CANCELLED");
      await new Promise((r) => setTimeout(r, Math.min(100, Math.max(10, end - Date.now()))));
    }
  }

  async _executeStep(serial, step, { packageName, display }) {
    if (this.cancelRequested) throw new Error("CANCELLED");
    const pkg = step.packageName || packageName;
    const w = display?.width || 1080;
    const h = display?.height || 2400;

    switch (step.type) {
      case "wait":
        await this._sleepCooperative(step.ms || 500);
        return;
      case "force_stop":
        if (!pkg) throw new Error("force_stop step requires a target packageName.");
        await this.android.appControl(serial, { action: "force-stop", packageName: pkg });
        return;
      case "launch":
        if (!pkg) throw new Error("launch step requires a target packageName.");
        await this.android.appControl(serial, {
          action: "launch",
          packageName: pkg,
          activity: step.activity,
        });
        return;
      case "open_url":
        await this.android.appControl(serial, { action: "open_url", url: step.url });
        return;
      case "tap": {
        const args = {};
        if (step.rx !== undefined && step.ry !== undefined) {
          args.x = Math.round(step.rx * w);
          args.y = Math.round(step.ry * h);
        } else if (step.x !== undefined && step.y !== undefined) {
          args.x = step.x;
          args.y = step.y;
        } else {
          if (step.id) args.id = step.id;
          if (step.text) args.text = step.text;
          if (step.desc) args.desc = step.desc;
        }
        if (step.count) args.count = step.count;
        if (step.holdMs) args.hold = round2(step.holdMs / 1000);
        await this.android.tap(serial, args);
        return;
      }
      case "swipe": {
        const args = { duration: round2((step.durationMs || 240) / 1000) };
        if (step.startRx !== undefined && step.startRy !== undefined && step.endRx !== undefined && step.endRy !== undefined) {
          args.startX = Math.round(step.startRx * w);
          args.startY = Math.round(step.startRy * h);
          args.endX = Math.round(step.endRx * w);
          args.endY = Math.round(step.endRy * h);
        } else if (step.startX !== undefined && step.startY !== undefined && step.endX !== undefined && step.endY !== undefined) {
          args.startX = step.startX;
          args.startY = step.startY;
          args.endX = step.endX;
          args.endY = step.endY;
        } else if (step.gesture) {
          args.gesture = step.gesture;
        }
        await this.android.swipe(serial, args);
        return;
      }
      case "type":
        await this.android.typeText(serial, {
          text: step.text,
          key: step.key,
          keycode: step.keycode,
          clearFirst: Boolean(step.clearFirst),
          pressEnter: Boolean(step.pressEnter),
        });
        return;
      case "button":
        await this.android.pressButton(serial, {
          button: step.button,
          longPress: Boolean(step.longPress),
        });
        return;
      case "force_gc":
        if (pkg) await this.profiler.forceGc(serial, pkg).catch(() => {});
        return;
      default:
        return;
    }
  }

  async cancelRun() {
    if (!this.activeRun) return { ok: true, cancelled: false };
    this.cancelRequested = true;
    this.activeRun.phase = "Cancelling…";
    if (this.profiler.systemRecording) {
      await this.profiler.stopSystemTrace().catch(() => {});
    }
    return { ok: true, cancelled: true };
  }

  async runScenario(
    serial,
    {
      scenarioId,
      scenario: inlineScenario,
      packageName,
      iterations,
      warmup = false,
      budgets: budgetOverride,
      label,
      compareToBaseline = true,
      trigger = "manual",
      triggerReason = "",
    } = {}
  ) {
    await this.ensureLoaded();
    if (this.activeRun) {
      throw new Error(`Automation run "${this.activeRun.scenarioName}" is already in progress.`);
    }
    if (this.profiler.systemRecording) {
      throw new Error("A Perfetto trace is already recording. Stop it before starting an automation run.");
    }

    let scenario = null;
    if (inlineScenario && typeof inlineScenario === "object") {
      scenario = normalizeScenario(inlineScenario);
    } else if (scenarioId) {
      scenario = this.getScenario(scenarioId);
      if (!scenario) throw new Error(`Scenario "${scenarioId}" not found.`);
    } else {
      throw new Error("Provide either scenarioId or an inline scenario definition.");
    }

    // Resolve target package name
    let pkg =
      packageName && packageName !== "__foreground__" && packageName !== "__system__"
        ? packageName
        : scenario.packageName || this.profiler.resolvedPackage;
    if (!pkg) {
      const { foregroundPackage } = await this.profiler.listProcesses(serial);
      pkg = foregroundPackage || "";
    }

    const totalIterations = clamp(Math.round(Number(iterations) || scenario.defaultIterations || 1), 1, 10);
    const mergedBudgets = { ...(scenario.budgets || {}), ...(budgetOverride || {}) };
    const preFlat = flattenSteps(scenario.preSteps || []);
    const stepsFlat = flattenSteps(scenario.steps || []);
    const estDurSec = estimateStepsDurationSec(stepsFlat);
    const display = await this.android.getDisplayInfo(serial).catch(() => ({ width: 1080, height: 2400 }));
    const hw = await this.profiler.getHardwareInfo(serial).catch(() => null);

    const runId = `run_${crypto.randomBytes(4).toString("hex")}`;
    const startedAt = Date.now();
    this.cancelRequested = false;
    this.activeRun = {
      id: runId,
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      packageName: pkg || "System",
      iteration: 0,
      totalIterations,
      stepIndex: 0,
      totalSteps: stepsFlat.length,
      phase: warmup ? "Warmup…" : "Starting…",
      startedAt,
      trigger,
    };

    const iterResults = [];
    let cancelled = false;

    try {
      // Optional warmup iteration (not traced)
      if (warmup) {
        this.activeRun.phase = "Warmup pass…";
        for (const st of preFlat) await this._executeStep(serial, st, { packageName: pkg, display });
        for (const st of stepsFlat) await this._executeStep(serial, st, { packageName: pkg, display });
        await this._sleepCooperative(400);
      }

      for (let iter = 1; iter <= totalIterations; iter++) {
        if (this.cancelRequested) throw new Error("CANCELLED");
        this.activeRun.iteration = iter;
        this.activeRun.stepIndex = 0;

        // 1. Pre-steps (outside Perfetto trace)
        if (preFlat.length) {
          this.activeRun.phase = `Run ${iter}/${totalIterations} · Setup`;
          for (const st of preFlat) {
            await this._executeStep(serial, st, { packageName: pkg, display });
          }
        }

        // 2. Start Perfetto trace with margin
        this.activeRun.phase = `Run ${iter}/${totalIterations} · Recording Perfetto`;
        await this.profiler.startSystemTrace(serial, {
          preset: scenario.tracePreset || "ui_jank",
          durationSec: estDurSec,
          packageName: pkg || undefined,
          skipAutoAnalyze: true,
        });
        // Give traced daemon a brief settle window so first ftrace/startup events are captured
        await this._sleepCooperative(350);

        // 3. Execute measured steps
        for (let si = 0; si < stepsFlat.length; si++) {
          const st = stepsFlat[si];
          this.activeRun.stepIndex = si + 1;
          this.activeRun.phase = `Run ${iter}/${totalIterations} · Step ${si + 1}/${stepsFlat.length} (${st.type})`;
          await this._executeStep(serial, st, { packageName: pkg, display });
        }

        // Brief tail settle so final frame presents flush into FrameTimeline
        await this._sleepCooperative(350);

        // 4. Stop & pull trace
        this.activeRun.phase = `Run ${iter}/${totalIterations} · Pulling trace`;
        const stopped = await this.profiler.stopSystemTrace();
        const cap = stopped?.capture || null;
        if (!cap?.filePath) {
          throw new Error(cap?.note || "Perfetto trace failed to pull from device.");
        }

        // 5. Run PerfettoSQL TraceProcessor auto-analysis
        this.activeRun.phase = `Run ${iter}/${totalIterations} · Running PerfettoSQL`;
        const analysis = await analyzePerfettoTrace(cap.filePath, {
          packageName: pkg,
          budgets: mergedBudgets,
        });

        // Attach analysis back onto the saved Perfetto capture too
        cap.analysis = analysis;

        iterResults.push({
          iteration: iter,
          captureId: cap.id,
          tracePath: cap.filePath,
          sizeKB: cap.sizeKB || 0,
          durationSec: cap.durationSec || 0,
          captureSummary: cap.summary || null,
          analysis,
        });
      }
    } catch (err) {
      if (err?.message === "CANCELLED" || this.cancelRequested) {
        cancelled = true;
        if (this.profiler.systemRecording) {
          await this.profiler.stopSystemTrace().catch(() => {});
        }
      } else {
        if (this.profiler.systemRecording) {
          await this.profiler.stopSystemTrace().catch(() => {});
        }
        throw err;
      }
    } finally {
      this.activeRun = null;
      this.cancelRequested = false;
    }

    if (cancelled && !iterResults.length) {
      return { ok: true, cancelled: true, run: null };
    }

    const agg = aggregateIterationReports(iterResults, mergedBudgets);
    const baselineId = this.baselines[scenario.id] || null;
    const baselineRun = compareToBaseline && baselineId ? this.getRun(baselineId) : null;

    const run = {
      id: runId,
      ts: Date.now(),
      elapsedSec: round1((Date.now() - startedAt) / 1000),
      cancelled,
      trigger,
      triggerReason,
      label: label || scenario.name,
      scenarioId: scenario.id,
      scenarioName: scenario.name,
      tracePreset: scenario.tracePreset || "ui_jank",
      packageName: pkg || "System",
      device: hw?.model || serial,
      serial,
      budgets: mergedBudgets,
      summary: agg.summary,
      stats: agg.stats,
      budget: agg.budget,
      representativeIndex: agg.representativeIndex,
      tracePath: agg.representativeTracePath,
      sizeKB: agg.representativeSizeKB,
      startup: agg.startup,
      worstFrames: agg.worstFrames,
      stalls: agg.stalls,
      memory: agg.memory,
      bottlenecks: agg.bottlenecks,
      iterations: iterResults.map((it) => ({
        iteration: it.iteration,
        captureId: it.captureId,
        tracePath: it.tracePath,
        sizeKB: it.sizeKB,
        durationSec: it.durationSec,
        ttidMs: it.analysis?.startup?.detected ? it.analysis.startup.ttidMs : null,
        jankyPct: it.analysis?.frames?.jankyPct ?? it.captureSummary?.jankyPct ?? null,
        p95Ms: it.analysis?.frames?.p95Ms ?? it.captureSummary?.p95Ms ?? null,
        fps: it.analysis?.frames?.fps ?? it.captureSummary?.fps ?? null,
        mainStallMaxMs: it.analysis?.stalls?.mainStallMaxMs ?? null,
        peakRssMB: it.analysis?.memory?.peakRssMB ?? it.captureSummary?.peakMemMB ?? null,
      })),
      diff: null,
    };

    if (baselineRun) {
      run.diff = compareAutomationRuns(baselineRun, run);
    }

    this.runs.unshift(run);
    if (this.runs.length > 30) this.runs.pop();
    await this._persist(this.runsFile, this.runs);

    this.profiler.events.push({
      ts: Date.now(),
      kind: run.budget?.status === "fail" ? "error" : run.budget?.status === "warn" ? "warn" : "info",
      code: "perfetto_auto",
      label: `Auto ${scenario.name} · ${String(run.budget?.status || "done").toUpperCase()}`,
    });

    this._emitEvent({ type: "run_complete", run, cancelled });

    return { ok: true, cancelled, run };
  }

  // ===========================================================================
  // Anomaly Auto-Trigger (Flight Recorder)
  // ===========================================================================
  shouldAutoTrigger(sample) {
    if (!this.autoTrigger.enabled || !sample) return null;
    if (this.activeRun || this._anomalyBusy || this.profiler.systemRecording) return null;
    const now = Date.now();
    const cooldownMs = Math.max(15, Number(this.autoTrigger.cooldownSec) || 45) * 1000;
    if (now - (this.autoTrigger.lastTriggeredAt || 0) < cooldownMs) return null;

    const jankPct = Number(sample.graphics?.jankyPct) || 0;
    const p95Ms = Number(sample.graphics?.p95) || 0;
    const rnJsPct = sample.cpu?.rnDetected ? Number(sample.cpu?.rnJsThreadPct) || 0 : 0;

    if (jankPct >= this.autoTrigger.jankPctThreshold && (sample.graphics?.totalFrames || 0) >= 10) {
      return `Live Jank ${jankPct}% >= ${this.autoTrigger.jankPctThreshold}%`;
    }
    if (p95Ms >= this.autoTrigger.p95MsThreshold && (sample.graphics?.totalFrames || 0) >= 10) {
      return `Live P95 ${p95Ms}ms >= ${this.autoTrigger.p95MsThreshold}ms`;
    }
    if (rnJsPct >= this.autoTrigger.rnJsPctThreshold) {
      return `RN JS Thread ${rnJsPct}% >= ${this.autoTrigger.rnJsPctThreshold}%`;
    }
    return null;
  }

  async triggerAnomalyTrace(serial, { packageName, reason }) {
    if (this._anomalyBusy || this.activeRun || this.profiler.systemRecording) return null;
    this._anomalyBusy = true;
    try {
      await this.ensureLoaded();
      this.autoTrigger.lastTriggeredAt = Date.now();
      this.autoTrigger.triggerCount = (this.autoTrigger.triggerCount || 0) + 1;
      await this._persist(this.autoTriggerFile, this.autoTrigger).catch(() => {});

      const durMs = clamp(Math.round(Number(this.autoTrigger.durationSec) || 5), 3, 15) * 1000;
      const res = await this.runScenario(serial, {
        scenario: {
          schemaVersion: 1,
          id: "anomaly_flight_recorder",
          name: "Anomaly Auto-Capture",
          description: `Auto-triggered Perfetto capture: ${reason}`,
          platform: "android",
          tracePreset: "ui_jank",
          defaultIterations: 1,
          preSteps: [],
          steps: [{ type: "wait", ms: durMs }],
          budgets: {
            maxP95Ms: this.autoTrigger.p95MsThreshold,
            maxJankPct: this.autoTrigger.jankPctThreshold,
            maxMainStallMs: 32,
          },
        },
        packageName,
        iterations: 1,
        label: `Auto-Capture (${reason})`,
        compareToBaseline: false,
        trigger: "auto_anomaly",
        triggerReason: reason,
      });
      return res?.run || null;
    } catch {
      return null;
    } finally {
      this._anomalyBusy = false;
    }
  }
}
