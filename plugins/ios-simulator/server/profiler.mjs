import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { resolveNativeBin } from "./native_bins.mjs";

const execFileAsync = promisify(execFile);
const getSimProfilerBin = () => resolveNativeBin("sim-profiler");

const MAX_SAMPLES = 360;
const WATCHDOG_TIMEOUT_MS = 18000;

const RN_THREAD_RE =
  /(facebook\.react|mqt_js|hermes|hades|javascriptcore|jsc|reanimated|worklet|shadowqueue|turbomodule|bridgeless)/i;
const UI_THREAD_RE = /(main-thread|com\.apple\.main|coreanimation|render|metal|ca::|displaylink)/i;

function round1(v) {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round2(v) {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function classifyIosSymbol(sym, appName = "") {
  const s = String(sym || "");
  if (appName && s.includes(appName)) return "app";
  if (/(RCT|hermes|facebook::react|facebook::jsi|YGNode|Yoga|REANodes|Reanimated|TurboModule|Fabric|JSC|JavaScriptCore)/i.test(s)) {
    return "react-native";
  }
  if (/(UIKit|SwiftUI|CoreAnimation|QuartzCore|CoreGraphics|Foundation|CoreFoundation|Metal|AVFoundation|WebKit|CFRunLoop)/i.test(s)) {
    return "framework";
  }
  if (/(libswift|libobjc|objc_msgSend|swift_)/i.test(s)) {
    return "runtime";
  }
  if (/(libsystem_|mach_msg|__psynch|kevent|syscall|dyld|libdispatch)/i.test(s)) {
    return "system";
  }
  return "native";
}

function classifyIosThreadRole(name) {
  const n = String(name || "");
  if (/main-thread|com\.apple\.main/i.test(n)) return "main";
  if (RN_THREAD_RE.test(n)) return "react-native";
  if (UI_THREAD_RE.test(n)) return "render";
  if (/(network|nsurl|cfnetwork|dispatch|worker|queue|io|sqlite)/i.test(n)) return "worker";
  if (/(gc|heap|finalizer|watchdog)/i.test(n)) return "runtime";
  return "other";
}

/**
 * Parse macOS `/usr/bin/sample <pid> <sec>` indented Call graph output
 * into a unified Flame Graph tree + Bottom-Up Hot Functions list.
 */
function parseMacSampleOutput(text, appName = "") {
  const root = { name: "all", value: 0, self: 0, category: "root", children: [] };
  const hotMap = new Map();
  const lines = String(text || "").split(/\r?\n/);

  let inCallGraph = false;
  let stack = [{ depth: -1, node: root }];

  const addChild = (parent, name, count) => {
    let child = parent.children.find((c) => c.name === name);
    if (!child) {
      child = {
        name,
        value: 0,
        self: 0,
        category: classifyIosSymbol(name, appName),
        children: [],
      };
      parent.children.push(child);
    }
    child.value += count;
    return child;
  };

  for (const line of lines) {
    if (line.startsWith("Call graph:")) {
      inCallGraph = true;
      continue;
    }
    if (inCallGraph && (line.startsWith("Total number in stack") || line.startsWith("Sort by top of stack"))) {
      break;
    }
    if (!inCallGraph) continue;

    // Thread header: "    2480 Thread_12345   DispatchQueue_1: com.apple.main-thread  (serial)"
    const thrM = line.match(/^\s{2,6}(\d+)\s+(Thread_\d+.*?)$/);
    if (thrM) {
      const count = Number(thrM[1]) || 0;
      const tLabel = thrM[2].replace(/\s+/g, " ").trim().slice(0, 72);
      const tNode = addChild(root, tLabel, count);
      root.value += count;
      stack = [
        { depth: -1, node: root },
        { depth: 0, node: tNode },
      ];
      continue;
    }

    // Call frame line: "    + 2480 start  (in dyld) + 2360  [0x...]"
    const frameM = line.match(/^(\s+[+|!:\s]+?)\s*(\d+)\s+(.+?)\s*$/);
    if (frameM && stack.length > 1) {
      const prefix = frameM[1];
      const depth = prefix.length;
      const count = Number(frameM[2]) || 0;
      // Strip address suffix "[0x...]" and noisy offsets for crisp flame labels
      let sym = frameM[3]
        .replace(/\s+\[0x[0-9a-fA-F]+\]\s*$/, "")
        .replace(/\s+\+\s+\d+\s*$/, "")
        .trim();
      if (!sym || sym.startsWith("???")) sym = "(anonymous frame)";

      while (stack.length > 1 && stack[stack.length - 1].depth >= depth) {
        stack.pop();
      }
      const parent = stack[stack.length - 1].node;
      const node = addChild(parent, sym, count);
      stack.push({ depth, node });
    }
  }

  // Compute self samples (node.value - sum(children.value)) & convert to %
  const totalSamples = Math.max(1, root.value);
  const finalizeNode = (node) => {
    let childSum = 0;
    for (const c of node.children) {
      childSum += c.value;
      finalizeNode(c);
    }
    const selfCount = Math.max(0, node.value - childSum);
    node.self = round2((selfCount / totalSamples) * 100);
    node.value = round2((node.value / totalSamples) * 100);
    if (node !== root && node.category !== "root" && !node.name.startsWith("Thread_")) {
      const cur = hotMap.get(node.name) || {
        name: node.name,
        selfPct: 0,
        totalPct: 0,
        category: node.category,
      };
      cur.selfPct = round2(cur.selfPct + node.self);
      cur.totalPct = round2(Math.max(cur.totalPct, node.value));
      hotMap.set(node.name, cur);
    }
  };
  finalizeNode(root);

  const hotFunctions = Array.from(hotMap.values())
    .sort((a, b) => b.selfPct - a.selfPct || b.totalPct - a.totalPct)
    .slice(0, 60);

  return { sampleCount: totalSamples, flameRoot: root, hotFunctions };
}

/**
 * Parse `vmmap --summary <pid>` + `footprint -p <pid>` + `leaks <pid>` + `heap <pid>`.
 */
function parseVmmapSummary(text) {
  const regions = [];
  const lines = String(text || "").split(/\r?\n/);
  let inTable = false;
  const parseSizeKB = (str) => {
    const m = String(str || "").trim().match(/^([\d.]+)\s*([KMGTP]?)$/i);
    if (!m) return 0;
    const v = Number(m[1]) || 0;
    switch (m[2].toUpperCase()) {
      case "G": return v * 1024 * 1024;
      case "M": return v * 1024;
      case "K": return v;
      default: return v / 1024;
    }
  };

  for (const line of lines) {
    if (/^REGION TYPE\s+VIRTUAL/i.test(line)) {
      inTable = true;
      continue;
    }
    if (inTable && /^=+\s*$/.test(line.trim())) continue;
    if (inTable && /^TOTAL\b/i.test(line.trim())) break;
    if (!inTable) continue;
    const m = line.match(/^(.+?)\s{2,}([\d.]+[KMGTP]?)\s+([\d.]+[KMGTP]?)\s+([\d.]+[KMGTP]?)\s+([\d.]+[KMGTP]?)\s+([\d.]+[KMGTP]?)\s+(\d+)/i);
    if (m) {
      regions.push({
        name: m[1].trim(),
        virtualKB: round1(parseSizeKB(m[2])),
        residentKB: round1(parseSizeKB(m[3])),
        dirtyKB: round1(parseSizeKB(m[4])),
        swappedKB: round1(parseSizeKB(m[5])),
        count: Number(m[7]) || 0,
      });
    }
  }

  let nativeKB = 0;
  let graphicsKB = 0;
  let codeKB = 0;
  let stackKB = 0;
  let jsKB = 0;
  let otherKB = 0;
  let totalDirtyKB = 0;
  let totalResidentKB = 0;

  for (const r of regions) {
    const k = r.dirtyKB + r.swappedKB;
    totalDirtyKB += r.dirtyKB;
    totalResidentKB += r.residentKB;
    if (/MALLOC|Malloc/i.test(r.name)) nativeKB += k;
    else if (/CoreAnimation|IOSurface|IOAccelerator|Metal|CG |Image IO|Graphics/i.test(r.name)) graphicsKB += k;
    else if (/JS JIT|JavaScript|WebKit|Hermes/i.test(r.name)) jsKB += k;
    else if (/^Stack/i.test(r.name)) stackKB += k;
    else if (/__TEXT|__DATA|mapped file|dylib/i.test(r.name)) codeKB += k;
    else otherKB += k;
  }

  return {
    regions: regions.sort((a, b) => b.dirtyKB - a.dirtyKB).slice(0, 25),
    breakdown: {
      javaHeapKB: round1(jsKB), // Maps JS/Hermes/WebKit JIT into the JS/Managed bucket
      nativeHeapKB: round1(nativeKB),
      graphicsKB: round1(graphicsKB),
      codeKB: round1(codeKB),
      stackKB: round1(stackKB),
      privateOtherKB: round1(otherKB),
      systemKB: 0,
      totalPssKB: round1(totalDirtyKB),
      totalRssKB: round1(totalResidentKB),
      totalSwapPssKB: round1(regions.reduce((s, r) => s + r.swappedKB, 0)),
    },
  };
}

function parseHeapTopClasses(text, topN = 40) {
  const classes = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    // e.g. "   12345     987654     80.0   NSConcreteMallocBlock   CoreFoundation"
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\S.*?)(?:\s{2,}(\S+))?\s*$/);
    if (m) {
      const count = Number(m[1]) || 0;
      const bytes = Number(m[2]) || 0;
      const name = m[4].trim();
      if (count > 0 && bytes > 0 && name !== "COUNT" && !name.startsWith("----")) {
        classes.push({
          name,
          count,
          shallowKB: round1(bytes / 1024),
        });
      }
    }
  }
  return classes.sort((a, b) => b.shallowKB - a.shallowKB).slice(0, topN);
}

function parseLeaksOutput(text) {
  const s = String(text || "");
  const sumM = s.match(/(\d+)\s+leaks?\s+for\s+(\d+)\s+total\s+leaked\s+bytes/i);
  const leakCount = sumM ? Number(sumM[1]) || 0 : 0;
  const leakBytes = sumM ? Number(sumM[2]) || 0 : 0;
  const suspects = [];
  const re = /Leak:\s+0x[0-9a-f]+\s+size=(\d+)\s+zone:\s+[^\r\n]+\r?\n\s*([^\r\n]+)/gi;
  let m;
  const grouped = new Map();
  while ((m = re.exec(s)) !== null) {
    const bytes = Number(m[1]) || 0;
    const label = m[2].trim().slice(0, 80);
    const cur = grouped.get(label) || { name: label, count: 0, bytes: 0 };
    cur.count += 1;
    cur.bytes += bytes;
    grouped.set(label, cur);
  }
  for (const g of Array.from(grouped.values()).sort((a, b) => b.bytes - a.bytes).slice(0, 15)) {
    suspects.push({
      type: "ios_leak",
      name: g.name,
      count: g.count,
      shallowKB: round1(g.bytes / 1024),
      reason: `${g.count} leaked allocation(s) (${g.bytes} bytes) detected by Apple leaks`,
    });
  }
  return { leakCount, leakKB: round1(leakBytes / 1024), suspects };
}

export class IosProfiler {
  constructor(simulatorManager, dataDir) {
    this.sim = simulatorManager;
    this.dataDir = path.join(dataDir, "profiler");

    this.running = false;
    this.udid = null;
    this.targetPid = 0; // 0 = auto user app
    this.targetPackage = "__foreground__";
    this.resolvedName = null;
    this.resolvedPid = null;
    this.intervalMs = 1000;

    this.daemonProc = null;
    this.daemonBuf = "";
    this.fallbackTimer = null;
    this.watchdogTimer = null;
    this.lastPollAt = 0;

    this.hardwareInfo = null;
    this.hardwareUdid = null;
    this.latestProcesses = [];
    this.prevNetStats = null;
    this.prevSampleTs = 0;

    this.samples = [];
    this.events = [];
    this.anomalies = [];
    this.nextSampleSeq = 1;

    this.cpuRecording = null;
    this.systemRecording = null;
    this.captures = [];
  }

  setDataDir(rootDataDir) {
    this.dataDir = path.join(rootDataDir, "profiler");
  }

  dispose() {
    this.stop();
    if (this.cpuRecording?.proc) {
      try { this.cpuRecording.proc.kill("SIGTERM"); } catch {}
    }
    if (this.systemRecording?.proc) {
      try { this.systemRecording.proc.kill("SIGTERM"); } catch {}
    }
  }

  async getHardwareInfo(udid) {
    if (this.hardwareInfo && this.hardwareUdid === udid) {
      return this.hardwareInfo;
    }
    let chip = "Apple Silicon";
    let cores = os.cpus().length;
    let hostRamMB = Math.round(os.totalmem() / (1024 * 1024));
    let xctraceVer = "";
    try {
      const { stdout } = await execFileAsync("sysctl", ["-n", "machdep.cpu.brand_string"], { timeout: 3000 });
      if (stdout.trim()) chip = stdout.trim();
    } catch {}
    try {
      const { stdout } = await execFileAsync("xcrun", ["xctrace", "version"], { timeout: 4000 });
      xctraceVer = stdout.trim().split(/\r?\n/)[0] || "";
    } catch {}

    let devName = "iOS Simulator";
    let runtime = "iOS";
    let displayStr = "";
    try {
      const devs = await this.sim.listDevices();
      const d = devs.find((x) => x.udid === udid);
      if (d) {
        devName = d.name;
        runtime = d.runtime;
      }
      const disp = this.sim.getDisplayMetrics?.(udid);
      if (disp?.width && disp?.height) {
        displayStr = `${disp.width}×${disp.height}pt (@${disp.scale || 3}x)`;
      }
    } catch {}

    const hasNativeProfiler = Boolean(getSimProfilerBin());

    this.hardwareInfo = {
      platform: "ios",
      udid,
      isEmulator: true,
      connectionType: "iOS Simulator (macOS Native Process)",
      model: devName,
      manufacturer: "Apple",
      soc: `${chip} (Host)`,
      abi: process.arch,
      osVersion: runtime,
      cpuCores: cores,
      totalRamMB: hostRamMB,
      gpuRenderer: `Metal (${chip})`,
      displaySize: displayStr,
      refreshRateHz: 120,
      tools: {
        nativeProfiler: hasNativeProfiler,
        xctrace: Boolean(xctraceVer),
        xctraceVersion: xctraceVer,
      },
    };
    this.hardwareUdid = udid;
    return this.hardwareInfo;
  }

  async start(udid, opts = {}) {
    const reqTarget = opts.packageName || this.targetPackage || "__foreground__";
    const intervalMs = Math.max(500, Math.min(5000, Number(opts.intervalMs) || 1000));
    const parsedPid = /^\d+$/.test(String(reqTarget)) ? Number(reqTarget) : 0;

    this.lastPollAt = Date.now();
    this._resetWatchdog();

    // Fast live PID retarget without restarting daemon
    if (this.running && this.udid === udid && this.intervalMs === intervalMs && this.daemonProc?.stdin?.writable) {
      this.targetPackage = reqTarget;
      this.targetPid = parsedPid;
      try {
        this.daemonProc.stdin.write(`PID=${parsedPid}\n`);
      } catch {}
      return this.getSnapshotStatus();
    }

    const switchingDev = this.udid && this.udid !== udid;
    this.stop();
    if (switchingDev) {
      this.samples = [];
      this.events = [];
      this.anomalies = [];
    }

    this.udid = udid;
    this.targetPackage = reqTarget;
    this.targetPid = parsedPid;
    this.intervalMs = intervalMs;
    this.running = true;

    await this.getHardwareInfo(udid).catch(() => {});

    // Prefer compiled native `sim-profiler` (<0.5ms/tick)
    const hasBin = Boolean(getSimProfilerBin());

    if (hasBin) {
      this._spawnNativeDaemon();
    } else {
      // Fallback lightweight polling via `ps`
      this._startPsFallback();
    }

    this._resetWatchdog();
    return this.getSnapshotStatus();
  }

  stop() {
    this.running = false;
    if (this.fallbackTimer) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.daemonProc) {
      try {
        this.daemonProc.kill("SIGTERM");
      } catch {}
      this.daemonProc = null;
    }
    this.daemonBuf = "";
  }

  clear() {
    this.samples = [];
    this.events = [];
    this.anomalies = [];
  }

  _resetWatchdog() {
    if (this.watchdogTimer) clearTimeout(this.watchdogTimer);
    this.watchdogTimer = setTimeout(() => {
      if (this.running && Date.now() - this.lastPollAt >= WATCHDOG_TIMEOUT_MS - 500) {
        this.stop();
      }
    }, WATCHDOG_TIMEOUT_MS);
  }

  _spawnNativeDaemon() {
    const args = ["--udid", this.udid, "--interval", String(this.intervalMs)];
    if (this.targetPid > 0) args.push("--pid", String(this.targetPid));
    const bin = getSimProfilerBin();
    if (!bin) {
      this._startPsFallback();
      return;
    }
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "ignore"] });
    this.daemonProc = child;
    this.daemonBuf = "";

    child.stdout.on("data", (chunk) => {
      if (this.daemonProc !== child) return;
      this.daemonBuf += chunk.toString("utf8");
      let nl;
      while ((nl = this.daemonBuf.indexOf("\n")) !== -1) {
        const line = this.daemonBuf.slice(0, nl).trim();
        this.daemonBuf = this.daemonBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const data = JSON.parse(line);
          this._ingestNativeTick(data);
        } catch {}
      }
    });

    child.on("close", () => {
      if (this.daemonProc === child) this.daemonProc = null;
    });
  }

  _startPsFallback() {
    const tick = async () => {
      if (!this.running || !this.udid) return;
      try {
        const { stdout: lpid } = await execFileAsync("pgrep", ["-f", `launchd_sim.*${this.udid}`], { timeout: 2500 }).catch(() => ({ stdout: "" }));
        const launchdPid = Number(lpid.trim().split(/\r?\n/)[0]) || 0;
        if (!launchdPid) return;
        const { stdout } = await execFileAsync("ps", ["-eo", "pid,ppid,%cpu,rss,comm"], { timeout: 3000 });
        const procs = [];
        let simCpu = 0;
        let simFootprint = 0;
        for (const line of stdout.split(/\r?\n/).slice(1)) {
          const m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
          if (!m || Number(m[2]) !== launchdPid) continue;
          const cpuPct = Number(m[3]) || 0;
          const rssMB = round1((Number(m[4]) || 0) / 1024);
          const execPath = m[5].trim();
          const name = path.basename(execPath);
          const isUserApp = execPath.includes("/Containers/Bundle/Application/");
          simCpu += cpuPct;
          simFootprint += rssMB;
          procs.push({ pid: Number(m[1]), name, isUserApp, cpuPct, footprintMB: rssMB, threads: 0 });
        }
        procs.sort((a, b) => Number(b.isUserApp) - Number(a.isUserApp) || b.cpuPct - a.cpuPct);
        const target = (this.targetPid ? procs.find((p) => p.pid === this.targetPid) : null) || procs[0] || null;
        this._ingestNativeTick({
          ts: Date.now(),
          ncpu: os.cpus().length,
          hostMemTotalMB: Math.round(os.totalmem() / (1024 * 1024)),
          hostMemUsedMB: Math.round((os.totalmem() - os.freemem()) / (1024 * 1024)),
          simCpuPct: round1(simCpu),
          simFootprintMB: round1(simFootprint),
          simDiskReadKBps: 0,
          simDiskWriteKBps: 0,
          simWakeupsPerSec: 0,
          target: target ? { ...target, rssMB: target.footprintMB, diskReadKBps: 0, diskWriteKBps: 0, wakeupsPerSec: 0 } : null,
          processes: procs.slice(0, 30),
          threads: [],
        });
      } catch {}
    };
    tick();
    this.fallbackTimer = setInterval(tick, this.intervalMs);
  }

  _ingestNativeTick(d) {
    const now = d.ts || Date.now();
    const dtSec = this.prevSampleTs ? Math.max(0.2, (now - this.prevSampleTs) / 1000) : this.intervalMs / 1000;
    this.prevSampleTs = now;

    // Network throughput from built-in iOS Network Proxy (if active)
    let netRxKBps = 0;
    let netTxKBps = 0;
    try {
      const proxy = this.sim.networkProxy;
      if (proxy?.entries?.length) {
        let totalRx = 0;
        let totalTx = 0;
        for (const e of proxy.entries) {
          totalRx += Number(e.resSize || 0);
          totalTx += Number(e.reqSize || 0);
        }
        if (this.prevNetStats) {
          netRxKBps = round1(Math.max(0, totalRx - this.prevNetStats.rx) / 1024 / dtSec);
          netTxKBps = round1(Math.max(0, totalTx - this.prevNetStats.tx) / 1024 / dtSec);
        }
        this.prevNetStats = { rx: totalRx, tx: totalTx };
      }
    } catch {}

    const target = d.target;
    this.resolvedPid = target?.pid || null;
    this.resolvedName = target?.name || null;

    // Map processes to unified list
    this.latestProcesses = (d.processes || []).map((p) => ({
      pid: p.pid,
      packageName: String(p.pid),
      displayName: p.name,
      rssMB: p.footprintMB,
      cpuPct: p.cpuPct,
      isUserApp: p.isUserApp,
      isForeground: target && p.pid === target.pid,
    }));

    // Classify threads + React Native detection
    let rnDetected = false;
    let rnJsThreadPct = 0;
    const threads = (d.threads || []).map((t) => {
      const role = classifyIosThreadRole(t.name);
      if (role === "react-native") {
        rnDetected = true;
        if (/javascript|hermes|mqt_js|jsc/i.test(t.name)) {
          rnJsThreadPct = Math.max(rnJsThreadPct, t.cpuPct || 0);
        }
      }
      return {
        tid: t.tid,
        name: t.name,
        state: t.state || "S",
        cpuPct: round1(t.cpuPct || 0),
        role,
      };
    });

    const isSystemMode = this.targetPackage === "__system__";
    const appCpuPct = isSystemMode ? round1(d.simCpuPct || 0) : round1(target?.cpuPct || 0);
    const totalCpuPct = round1(Math.min(100, (d.simCpuPct || 0) / Math.max(1, d.ncpu || 1)));
    const footprintMB = isSystemMode ? round1(d.simFootprintMB || 0) : round1(target?.footprintMB || 0);
    const rssMB = isSystemMode ? round1(d.simFootprintMB || 0) : round1(target?.rssMB || 0);
    const wakeups = isSystemMode ? round1(d.simWakeupsPerSec || 0) : round1(target?.wakeupsPerSec || 0);
    const diskReadKBps = isSystemMode ? round1(d.simDiskReadKBps || 0) : round1(target?.diskReadKBps || 0);
    const diskWriteKBps = isSystemMode ? round1(d.simDiskWriteKBps || 0) : round1(target?.diskWriteKBps || 0);

    // Xcode-style Energy Impact score (0..20)
    const energyScore = round1(Math.min(20, appCpuPct * 0.14 + wakeups * 0.012 + (diskReadKBps + diskWriteKBps) * 0.0005));
    const energyLabel = energyScore >= 12 ? "Very High" : energyScore >= 5 ? "High" : "Low";

    const sample = {
      seq: this.nextSampleSeq++,
      ts: now,
      packageName: isSystemMode ? "All Simulator Processes" : target?.name || null,
      pid: target?.pid || null,
      cpu: {
        totalPct: totalCpuPct,
        appPct: appCpuPct,
        load1m: round2(os.loadavg()[0] || 0),
        cores: [],
        threadCount: target?.threads || threads.length,
        rnDetected,
        rnJsThreadPct: round1(rnJsThreadPct),
      },
      memory: {
        sysTotalMB: d.hostMemTotalMB || 0,
        sysUsedMB: d.hostMemUsedMB || 0,
        sysAvailMB: Math.max(0, (d.hostMemTotalMB || 0) - (d.hostMemUsedMB || 0)),
        sysCachedMB: 0,
        appPssMB: footprintMB, // Physical Footprint (exact Xcode Memory Gauge)
        appRssMB: rssMB,
        javaMB: 0,
        nativeMB: footprintMB,
        graphicsMB: 0,
        codeMB: 0,
        stackMB: 0,
        otherMB: round1(Math.max(0, rssMB - footprintMB)),
        views: 0,
        activities: 0,
        webViews: 0,
        binders: 0,
      },
      graphics: {
        fps: 0,
        avgFrameMs: 0,
        jankyPct: 0,
        jankyFrames: 0,
        totalFrames: 0,
        p50: 0,
        p90: 0,
        p95: 0,
        p99: 0,
        gpuP50: 0,
        gpuP90: 0,
        gpuBusyPct: null,
        pipeline: "Metal (Simulator)",
        causes: null,
      },
      network: {
        rxKBps: netRxKBps,
        txKBps: netTxKBps,
      },
      storage: {
        totalGB: 0,
        usedGB: 0,
        availGB: 0,
        usedPct: 0,
        readKBps: diskReadKBps,
        writeKBps: diskWriteKBps,
        writeLatencyMs: 0,
      },
      battery: {
        simulated: true,
        energyScore,
        energyLabel,
        wakeupsPerSec: wakeups,
      },
      thermal: {
        statusCode: 0,
        statusLabel: "Host Managed",
        primaryTempC: null,
        temps: {},
      },
      threads,
    };

    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    }

    this._evaluateAnomalies(sample);
  }

  _evaluateAnomalies(sample) {
    const alerts = [];
    const now = sample.ts;

    if (sample.cpu.rnJsThreadPct >= 65) {
      alerts.push({
        code: "rn_js_saturated",
        severity: sample.cpu.rnJsThreadPct >= 85 ? "error" : "warn",
        title: `React Native JS Thread Hot (${sample.cpu.rnJsThreadPct}%)`,
        detail: `com.facebook.react.JavaScript / Hermes thread is saturated. Run Time Profiler to find the hot JS/native call.`,
        ts: now,
      });
    }

    if (this.samples.length >= 20 && sample.memory.appPssMB > 0) {
      const older = this.samples[this.samples.length - 20];
      if (older.pid === sample.pid && older.memory.appPssMB > 0) {
        const deltaMB = round1(sample.memory.appPssMB - older.memory.appPssMB);
        if (deltaMB >= 25) {
          alerts.push({
            code: "memory_creep",
            severity: deltaMB >= 60 ? "error" : "warn",
            title: `Memory Footprint Creep (+${deltaMB} MB in 20s)`,
            detail: `${sample.packageName} footprint rose ${older.memory.appPssMB} → ${sample.memory.appPssMB} MB. Run Memory Snapshot & Leaks check.`,
            ts: now,
          });
        }
      }
    }

    if (sample.cpu.appPct >= 90) {
      alerts.push({
        code: "cpu_high",
        severity: sample.cpu.appPct >= 150 ? "error" : "warn",
        title: `High App CPU (${sample.cpu.appPct}%)`,
        detail: `Run Time Profiler / Sample to inspect hot callstacks.`,
        ts: now,
      });
    }

    if (sample.battery.wakeupsPerSec >= 300) {
      alerts.push({
        code: "high_wakeups",
        severity: sample.battery.wakeupsPerSec >= 800 ? "error" : "warn",
        title: `High Energy Impact (${sample.battery.wakeupsPerSec} wakeups/s)`,
        detail: `Excessive timer/thread wakeups drain real iPhone battery rapidly.`,
        ts: now,
      });
    }

    for (const a of alerts) {
      const recent = this.events.find((e) => e.code === a.code && now - e.ts < 10000);
      if (!recent) {
        this.events.push({ ts: now, kind: a.severity === "error" ? "error" : "warn", code: a.code, label: a.title });
        if (this.events.length > 120) this.events.shift();
      }
    }
    this.anomalies = alerts;
  }

  poll({ sinceSeq = 0 } = {}) {
    this.lastPollAt = Date.now();
    if (this.running) this._resetWatchdog();
    const fresh = sinceSeq > 0 ? this.samples.filter((s) => s.seq > sinceSeq) : this.samples.slice(-120);
    return {
      running: this.running,
      udid: this.udid,
      targetPackage: this.targetPackage,
      resolvedPackage: this.resolvedName,
      resolvedPid: this.resolvedPid,
      hardware: this.hardwareInfo,
      processes: this.latestProcesses,
      samples: fresh,
      latestSeq: this.samples.length ? this.samples[this.samples.length - 1].seq : 0,
      events: this.events.slice(-60),
      anomalies: this.anomalies,
      recordings: {
        cpu: this.cpuRecording
          ? {
              id: this.cpuRecording.id,
              engine: this.cpuRecording.engine,
              startedAt: this.cpuRecording.startedAt,
              durationSec: this.cpuRecording.durationSec,
              packageName: this.cpuRecording.packageName,
              finalizing: Boolean(this.cpuRecording.finalizing),
            }
          : null,
        system: this.systemRecording
          ? {
              id: this.systemRecording.id,
              preset: this.systemRecording.template,
              startedAt: this.systemRecording.startedAt,
              durationSec: this.systemRecording.durationSec,
              finalizing: Boolean(this.systemRecording.finalizing),
            }
          : null,
      },
      captures: this.captures.slice(0, 20),
    };
  }

  getSnapshotStatus() {
    return this.poll({ sinceSeq: 0 });
  }

  async _resolveTargetPid(explicitPid) {
    if (explicitPid && Number(explicitPid) > 0) {
      const p = this.latestProcesses.find((x) => x.pid === Number(explicitPid));
      return { pid: Number(explicitPid), name: p?.displayName || `PID ${explicitPid}` };
    }
    if (this.resolvedPid) {
      return { pid: this.resolvedPid, name: this.resolvedName || `PID ${this.resolvedPid}` };
    }
    // Quick lookup via launchd_sim
    if (this.udid) {
      try {
        const { stdout: lp } = await execFileAsync("pgrep", ["-f", `launchd_sim.*${this.udid}`], { timeout: 2500 });
        const lpid = Number(lp.trim().split(/\r?\n/)[0]);
        if (lpid) {
          const { stdout } = await execFileAsync("ps", ["-eo", "pid,ppid,comm"], { timeout: 2500 });
          let fallback = null;
          for (const line of stdout.split(/\r?\n/).slice(1)) {
            const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
            if (!m || Number(m[2]) !== lpid) continue;
            const p = Number(m[1]);
            const c = m[3].trim();
            if (c.includes("/Containers/Bundle/Application/")) {
              return { pid: p, name: path.basename(c) };
            }
            if (c.includes("SpringBoard.app/SpringBoard")) fallback = { pid: p, name: "SpringBoard" };
          }
          if (fallback) return fallback;
        }
      } catch {}
    }
    throw new Error("No running iOS Simulator app process found. Boot a simulator and open an app first.");
  }

  // ===========================================================================
  // Deep Capture 1: CPU Callstack & Flame Graph (`sample` / `xctrace Time Profiler`)
  // ===========================================================================
  async startCpuTrace(udid, { packageName, engine = "sample", durationSec = 5 } = {}) {
    if (this.cpuRecording) throw new Error("A CPU profile is already recording.");
    this.udid = udid || this.udid;
    const dur = Math.max(2, Math.min(25, Number(durationSec) || 5));
    const explicitPid = /^\d+$/.test(String(packageName || "")) ? Number(packageName) : 0;
    const target = await this._resolveTargetPid(explicitPid);

    await fs.mkdir(this.dataDir, { recursive: true });
    const id = crypto.randomBytes(4).toString("hex");
    this.events.push({ ts: Date.now(), kind: "info", code: "cpu_trace", label: `CPU Profile (${engine}, ${dur}s)` });

    if (engine === "xctrace") {
      const tracePath = path.join(this.dataDir, `ios-time-profiler-${id}.trace`);
      const proc = spawn(
        "xcrun",
        ["xctrace", "record", "--template", "Time Profiler", "--attach", String(target.pid), "--time-limit", `${dur}s`, "--output", tracePath],
        { stdio: ["ignore", "pipe", "pipe"] }
      );
      let stderr = "";
      proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
      // Also run parallel `/usr/bin/sample` for 3s so we always have a rich symbolicated Flame Graph immediately!
      const samplePromise = execFileAsync("sample", [String(target.pid), String(Math.min(4, dur)), "1", "-mayDie"], {
        timeout: (dur + 8) * 1000,
        maxBuffer: 16 * 1024 * 1024,
      }).catch(() => ({ stdout: "" }));

      const donePromise = new Promise((resolve) => {
        proc.on("close", (code) => resolve({ code, stderr }));
      });

      this.cpuRecording = {
        id,
        engine: "xctrace",
        packageName: target.name,
        pid: target.pid,
        filePath: tracePath,
        startedAt: Date.now(),
        durationSec: dur,
        proc,
        samplePromise,
        donePromise,
      };

      donePromise.then(async (res) => {
        if (this.cpuRecording?.id === id) {
          await this._finalizeCpuTrace(this.cpuRecording, res).catch(() => {});
        }
      });

      return { ok: true, recording: { id, engine: "xctrace", durationSec: dur, packageName: target.name } };
    }

    // Default fast engine: Apple `/usr/bin/sample <pid> <dur> 1 -mayDie` (1ms sampling = 1000Hz!)
    const txtPath = path.join(this.dataDir, `ios-sample-${id}.txt`);
    const proc = spawn("sample", [String(target.pid), String(dur), "1", "-mayDie"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    const donePromise = new Promise((resolve) => {
      proc.on("close", (code) => resolve({ code, stdout, stderr }));
    });

    this.cpuRecording = {
      id,
      engine: "sample",
      packageName: target.name,
      pid: target.pid,
      filePath: txtPath,
      startedAt: Date.now(),
      durationSec: dur,
      proc,
      donePromise,
    };

    donePromise.then(async (res) => {
      if (this.cpuRecording?.id === id) {
        await this._finalizeCpuTrace(this.cpuRecording, res).catch(() => {});
      }
    });

    return { ok: true, recording: { id, engine: "sample", durationSec: dur, packageName: target.name } };
  }

  async stopCpuTrace() {
    const rec = this.cpuRecording;
    if (!rec) return { ok: true, capture: null };
    try {
      rec.proc?.kill("SIGINT");
    } catch {}
    const res = await rec.donePromise;
    return this._finalizeCpuTrace(rec, res);
  }

  async _finalizeCpuTrace(rec, res) {
    if (rec.finalizingPromise) return rec.finalizingPromise;
    if (this.cpuRecording?.id !== rec.id) {
      return { ok: true, capture: this.captures.find((c) => c.id === rec.id) || null };
    }
    rec.finalizing = true;
    rec.finalizingPromise = (async () => {
      try {
        let sampleText = res.stdout || "";
        let note = "";
        if (rec.engine === "xctrace") {
          const sRes = await rec.samplePromise;
          sampleText = sRes?.stdout || "";
          if (res.code !== 0) {
            note = `xctrace returned code ${res.code} (${(res.stderr || "").slice(0, 140)}).`;
          }
        } else if (sampleText) {
          await fs.writeFile(rec.filePath, sampleText, "utf8").catch(() => {});
        }

        let fileExists = false;
        try {
          const st = await fs.stat(rec.filePath);
          fileExists = st.size > 0;
        } catch {}

        const parsed = parseMacSampleOutput(sampleText, rec.packageName);
        const capture = {
          id: rec.id,
          kind: "cpu",
          engine: rec.engine,
          ts: Date.now(),
          durationSec: round1((Date.now() - rec.startedAt) / 1000),
          packageName: rec.packageName,
          sampleCount: parsed.sampleCount,
          filePath: fileExists ? rec.filePath : null,
          flameRoot: parsed.flameRoot,
          hotFunctions: parsed.hotFunctions,
          note,
        };
        this.captures.unshift(capture);
        if (this.captures.length > 30) this.captures.pop();
        return { ok: true, capture };
      } finally {
        if (this.cpuRecording?.id === rec.id) this.cpuRecording = null;
      }
    })();
    return rec.finalizingPromise;
  }

  async listProcesses(udid) {
    const targetUdid = udid || this.udid;
    if (!targetUdid) return [];
    if (this.processes.length && this.running && this.udid === targetUdid) {
      return this.processes;
    }
    const { stdout } = await execFileAsync("ps", ["-axo", "pid=,pcpu=,rss=,comm="], {
      timeout: 4000,
      maxBuffer: 8 * 1024 * 1024,
    }).catch(() => ({ stdout: "" }));
    const needle = `/Devices/${targetUdid}/`;
    const list = [];
    for (const line of stdout.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/);
      if (!m) continue;
      const comm = m[4].trim();
      if (!comm.includes(needle) && !comm.includes("CoreSimulator")) continue;
      const pid = Number(m[1]);
      const base = path.basename(comm);
      const isUserApp = comm.includes("/Containers/Bundle/Application/");
      list.push({
        pid,
        packageName: String(pid),
        displayName: base,
        rssMB: Math.round((Number(m[3]) / 1024) * 10) / 10,
        cpuPct: Number(m[2]) || 0,
        isUserApp,
        isForeground: isUserApp,
      });
    }
    list.sort((a, b) => Number(b.isUserApp) - Number(a.isUserApp) || b.rssMB - a.rssMB);
    this.processes = list.slice(0, 40);
    return this.processes;
  }

  // ===========================================================================
  // Deep Capture 2: Memory Snapshot (`vmmap` + `footprint` + `leaks` + `heap`)
  // ===========================================================================
  async forceGc(udid) {
    // Send simulated memory warning to booted iOS Simulator (exact Xcode Debug -> Simulate Memory Warning!)
    const targetUdid = udid || this.udid;
    if (!targetUdid) throw new Error("No booted simulator.");
    this.udid = targetUdid;
    try {
      await execFileAsync(
        "xcrun",
        ["simctl", "spawn", targetUdid, "notifyutil", "-p", "com.apple.UIKit.SimulatedMemoryWarning"],
        { timeout: 5000 }
      );
    } catch {}
    this.events.push({ ts: Date.now(), kind: "info", code: "gc", label: "Simulated Memory Warning" });
    return { ok: true, message: "Triggered iOS Simulated Memory Warning" };
  }

  async takeMemorySnapshot(udid, { packageName, includeHeap = true } = {}) {
    this.udid = udid || this.udid;
    const explicitPid = /^\d+$/.test(String(packageName || "")) ? Number(packageName) : 0;
    const target = await this._resolveTargetPid(explicitPid);

    const [vmRes, leaksRes, heapRes] = await Promise.all([
      execFileAsync("vmmap", ["--summary", String(target.pid)], { timeout: 15000, maxBuffer: 16 * 1024 * 1024 }).catch(
        (e) => ({ stdout: e?.stdout || "" })
      ),
      includeHeap
        ? execFileAsync("leaks", [String(target.pid)], { timeout: 18000, maxBuffer: 16 * 1024 * 1024 }).catch((e) => ({
            // Note: `leaks` exits with status 1 when leaks ARE found! stdout still has full report.
            stdout: e?.stdout || "",
          }))
        : Promise.resolve({ stdout: "" }),
      includeHeap
        ? execFileAsync("heap", ["--sortBySize", String(target.pid)], { timeout: 18000, maxBuffer: 16 * 1024 * 1024 }).catch(
            (e) => ({ stdout: e?.stdout || "" })
          )
        : Promise.resolve({ stdout: "" }),
    ]);

    const vm = parseVmmapSummary(vmRes.stdout);
    const leaks = parseLeaksOutput(leaksRes.stdout);
    const topClasses = parseHeapTopClasses(heapRes.stdout, 40);

    const id = crypto.randomBytes(4).toString("hex");
    await fs.mkdir(this.dataDir, { recursive: true });
    const reportPath = path.join(this.dataDir, `ios-memory-${id}.txt`);
    await fs
      .writeFile(
        reportPath,
        `=== VMMAP SUMMARY (${target.name} PID ${target.pid}) ===\n${vmRes.stdout}\n\n=== LEAKS ===\n${leaksRes.stdout}\n`,
        "utf8"
      )
      .catch(() => {});

    const totalInstances = topClasses.reduce((s, c) => s + c.count, 0);
    const totalShallowMB = round2(topClasses.reduce((s, c) => s + c.shallowKB, 0) / 1024);

    const capture = {
      id,
      kind: "memory",
      ts: Date.now(),
      packageName: target.name,
      meminfo: vm.breakdown,
      regions: vm.regions,
      hprof: {
        format: "iOS heap + leaks + vmmap",
        fileSizeMB: 0,
        totalInstances,
        totalShallowMB,
        uniqueClasses: topClasses.length,
        leakCount: leaks.leakCount,
        leakKB: leaks.leakKB,
        topClasses,
        suspects: leaks.suspects,
      },
      filePath: reportPath,
      note: leaks.leakCount > 0 ? `Detected ${leaks.leakCount} memory leak(s) (${leaks.leakKB} KB).` : "",
    };

    this.events.push({
      ts: Date.now(),
      kind: leaks.leakCount > 0 ? "warn" : "info",
      code: "mem_snap",
      label: `Memory Snapshot (${round1(vm.breakdown.totalPssKB / 1024)} MB${leaks.leakCount ? ` · ${leaks.leakCount} leaks` : ""})`,
    });
    this.captures.unshift(capture);
    if (this.captures.length > 30) this.captures.pop();
    return { ok: true, capture };
  }

  // ===========================================================================
  // Deep Capture 3: Xcode Instruments (`xcrun xctrace record`)
  // ===========================================================================
  async startSystemTrace(udid, { preset = "Animation Hitches", durationSec = 8, packageName } = {}) {
    if (this.systemRecording) throw new Error("An Instruments xctrace recording is already running.");
    this.udid = udid || this.udid;
    const dur = Math.max(3, Math.min(30, Number(durationSec) || 8));

    const templateMap = {
      ui_jank: "Animation Hitches",
      hitches: "Animation Hitches",
      swiftui: "SwiftUI",
      allocations: "Allocations",
      leaks: "Leaks",
      launch: "App Launch",
      metal: "Metal System Trace",
      full: "System Trace",
      "Animation Hitches": "Animation Hitches",
      SwiftUI: "SwiftUI",
      Allocations: "Allocations",
      Leaks: "Leaks",
      "App Launch": "App Launch",
      "Metal System Trace": "Metal System Trace",
      "System Trace": "System Trace",
    };
    const template = templateMap[preset] || "Animation Hitches";
    const explicitPid = /^\d+$/.test(String(packageName || "")) ? Number(packageName) : 0;
    const target = await this._resolveTargetPid(explicitPid);

    await fs.mkdir(this.dataDir, { recursive: true });
    const id = crypto.randomBytes(4).toString("hex");
    const slug = template.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const tracePath = path.join(this.dataDir, `ios-${slug}-${id}.trace`);

    const args = ["xctrace", "record", "--template", template, "--attach", String(target.pid), "--time-limit", `${dur}s`, "--output", tracePath];
    const proc = spawn("xcrun", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));

    const startedAt = Date.now();
    const startSampleSeq = this.samples.length ? this.samples[this.samples.length - 1].seq : 0;
    const donePromise = new Promise((resolve) => {
      proc.on("close", (code) => resolve({ code, stderr }));
    });

    this.events.push({ ts: startedAt, kind: "info", code: "xctrace", label: `Instruments (${template}, ${dur}s)` });

    this.systemRecording = {
      id,
      template,
      packageName: target.name,
      pid: target.pid,
      filePath: tracePath,
      startedAt,
      durationSec: dur,
      startSampleSeq,
      proc,
      donePromise,
    };

    donePromise.then(async (res) => {
      if (this.systemRecording?.id === id) {
        await this._finalizeXctrace(this.systemRecording, res).catch(() => {});
      }
    });

    return { ok: true, recording: { id, preset: template, durationSec: dur, packageName: target.name } };
  }

  async stopSystemTrace() {
    const rec = this.systemRecording;
    if (!rec) return { ok: true, capture: null };
    try {
      rec.proc?.kill("SIGINT");
    } catch {}
    const res = await rec.donePromise;
    return this._finalizeXctrace(rec, res);
  }

  async _finalizeXctrace(rec, res) {
    if (rec.finalizingPromise) return rec.finalizingPromise;
    if (this.systemRecording?.id !== rec.id) {
      return { ok: true, capture: this.captures.find((c) => c.id === rec.id) || null };
    }
    rec.finalizing = true;
    rec.finalizingPromise = (async () => {
      try {
        let sizeKB = 0;
        let schemas = [];
        let note = "";
        try {
          const { stdout: duOut } = await execFileAsync("du", ["-sk", rec.filePath], { timeout: 5000 });
          sizeKB = Number(duOut.trim().split(/\s+/)[0]) || 0;
          const { stdout: toc } = await execFileAsync("xcrun", ["xctrace", "export", "--input", rec.filePath, "--toc"], {
            timeout: 10000,
          });
          const re = /schema="([^"]+)"/g;
          let m;
          const set = new Set();
          while ((m = re.exec(toc)) !== null) set.add(m[1]);
          schemas = Array.from(set).slice(0, 12);
        } catch (e) {
          note = `xctrace export note: ${(res.stderr || e?.message || "").slice(0, 140)}`;
        }

        const winSamples = this.samples.filter((s) => s.seq > rec.startSampleSeq);
        const avgCpu = winSamples.length
          ? round1(winSamples.reduce((a, s) => a + s.cpu.appPct, 0) / winSamples.length)
          : 0;
        const peakCpu = winSamples.length ? round1(Math.max(...winSamples.map((s) => s.cpu.appPct))) : 0;
        const peakMemMB = winSamples.length ? round1(Math.max(...winSamples.map((s) => s.memory.appPssMB))) : 0;

        const capture = {
          id: rec.id,
          kind: "system",
          engine: "xctrace",
          preset: rec.template,
          ts: Date.now(),
          durationSec: round1((Date.now() - rec.startedAt) / 1000),
          packageName: rec.packageName,
          filePath: sizeKB > 0 ? rec.filePath : null,
          sizeKB,
          schemas,
          summary: {
            avgCpuPct: avgCpu,
            peakCpuPct: peakCpu,
            peakMemMB,
          },
          note,
        };
        this.captures.unshift(capture);
        if (this.captures.length > 30) this.captures.pop();
        return { ok: true, capture };
      } finally {
        if (this.systemRecording?.id === rec.id) this.systemRecording = null;
      }
    })();
    return rec.finalizingPromise;
  }

  async openCaptureExternally(filePath, { reveal = false } = {}) {
    if (!filePath) throw new Error("Capture file is not available on disk.");
    await fs.access(filePath);
    if (reveal) {
      const hasHiddenAncestor = path
        .dirname(filePath)
        .split(path.sep)
        .some((seg) => seg.startsWith(".") && seg !== "." && seg !== "..");
      if (hasHiddenAncestor) {
        await execFileAsync("open", [path.dirname(filePath)], { timeout: 5000 });
        await execFileAsync("open", ["-R", filePath], { timeout: 5000 }).catch(() => {});
      } else {
        await execFileAsync("open", ["-R", filePath], { timeout: 5000 });
        await execFileAsync("open", ["-a", "Finder"], { timeout: 5000 }).catch(() => {});
      }
    } else if (filePath.endsWith(".trace")) {
      await execFileAsync("open", ["-a", "Instruments", filePath], { timeout: 5000 });
    } else {
      await execFileAsync("open", [filePath], { timeout: 5000 });
    }
    return { ok: true, filePath, revealed: reveal };
  }

  deleteCapture(id) {
    const idx = this.captures.findIndex((c) => c.id === id);
    if (idx === -1) return { ok: false };
    const [removed] = this.captures.splice(idx, 1);
    if (removed?.filePath) {
      fs.rm(removed.filePath, { recursive: true, force: true }).catch(() => {});
    }
    return { ok: true };
  }
}
