import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { EXEC_ENV } from "./android.mjs";

const execFileAsync = promisify(execFile);

const MAX_SAMPLES = 360; // ~6 min at 1Hz
const WATCHDOG_TIMEOUT_MS = 18000;

const RN_THREAD_RE =
  /(mqt_js|mqt_native|hermes|hades|v8|jsexecutor|react|fabric|bridgeless|metro|reanimated|worklet)/i;
const UI_THREAD_RE = /(renderthread|hwui|choreographer|glthread|vulkan|skia)/i;

function classifySymbolCategory(sym, pkg = "") {
  const s = String(sym || "");
  if (pkg && s.includes(pkg)) return "app";
  if (
    /(com\.facebook\.react|com\.facebook\.hermes|com\.facebook\.yoga|com\.facebook\.jni|hermes::|facebook::react|facebook::jsi|RCT|JSI|TurboModule|Fabric|Reanimated|swmansion)/i.test(
      s
    )
  ) {
    return "react-native";
  }
  if (/(^android\.|^androidx\.|^com\.android\.|^dalvik\.|^java\.|^kotlin\.|libhwui|libskia|libandroid)/i.test(s)) {
    return "framework";
  }
  if (/(^art::|libart\.so|ExecuteSwitchImpl|nterp|art_quick)/i.test(s)) {
    return "runtime";
  }
  if (/(libc\.so|libm\.so|kernel|syscall|__epoll|futex|\[kernel)/i.test(s)) {
    return "system";
  }
  return "native";
}

function classifyThreadRole(name, pkg = "") {
  const n = String(name || "");
  if (pkg && (n === pkg || pkg.endsWith(n) || n.startsWith(pkg.slice(0, 15)))) return "main";
  if (RN_THREAD_RE.test(n)) return "react-native";
  if (UI_THREAD_RE.test(n)) return "render";
  if (/^(binder:|jank|async|okhttp|volley|glide|fresco|coil|pool-|bg)/i.test(n)) return "worker";
  if (/^(heap|gc|jit|finalizer|reference|profile|signal)/i.test(n)) return "runtime";
  return "other";
}

function round1(v) {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round2(v) {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

/**
 * Pure-JS binary Android HPROF parser (JAVA PROFILE 1.0.2 / 1.0.3).
 * Extracts top classes by shallow bytes & instance count, plus suspected
 * retained Activities / Fragments / Bitmaps / React Native instances.
 * Zero Java runtime or external dependencies required.
 */
export async function parseAndroidHprof(filePath, { topN = 40 } = {}) {
  const buf = await fs.readFile(filePath);
  const fileSizeBytes = buf.length;
  const headerEnd = buf.indexOf(0);
  if (headerEnd < 0 || headerEnd > 64) {
    throw new Error("Invalid HPROF header");
  }
  const format = buf.subarray(0, headerEnd).toString("ascii");
  let off = headerEnd + 1;
  if (off + 12 > buf.length) throw new Error("Truncated HPROF file");
  const idSize = buf.readUInt32BE(off);
  off += 4;
  off += 8; // timestamp high+low

  const readId = (pos) => {
    if (idSize === 8) return buf.readBigUInt64BE(pos).toString(16);
    return buf.readUInt32BE(pos).toString(16);
  };

  // Basic type sizes per HPROF spec
  const basicTypeSize = (t) => {
    switch (t) {
      case 2:
        return idSize; // object
      case 4:
      case 8:
        return 1; // boolean, byte
      case 5:
      case 9:
        return 2; // char, short
      case 6:
      case 10:
        return 4; // float, int
      case 7:
      case 11:
        return 8; // double, long
      default:
        return idSize;
    }
  };
  const primNames = {
    4: "boolean[]",
    5: "char[]",
    6: "float[]",
    7: "double[]",
    8: "byte[]",
    9: "short[]",
    10: "int[]",
    11: "long[]",
  };

  const strings = new Map();
  const classNames = new Map(); // classObjId -> name
  const stats = new Map(); // className -> { count, shallowBytes }
  let totalInstances = 0;
  let totalShallowBytes = 0;

  const addStat = (name, bytes) => {
    totalInstances += 1;
    totalShallowBytes += bytes;
    let cur = stats.get(name);
    if (!cur) {
      cur = { name, count: 0, shallowBytes: 0 };
      stats.set(name, cur);
    }
    cur.count += 1;
    cur.shallowBytes += bytes;
  };

  const parseHeapSegment = (start, end) => {
    let p = start;
    while (p < end) {
      const sub = buf[p++];
      switch (sub) {
        case 0xff: // ROOT_UNKNOWN
          p += idSize;
          break;
        case 0x01: // ROOT_JNI_GLOBAL
          p += idSize * 2;
          break;
        case 0x02: // ROOT_JNI_LOCAL
        case 0x03: // ROOT_JAVA_FRAME
        case 0x08: // ROOT_THREAD_OBJ
          p += idSize + 8;
          break;
        case 0x04: // ROOT_NATIVE_STACK
        case 0x06: // ROOT_THREAD_BLOCK
          p += idSize + 4;
          break;
        case 0x05: // ROOT_STICKY_CLASS
        case 0x07: // ROOT_MONITOR_USED
        case 0x89: // Android ROOT_INTERNED_STRING
        case 0x8a: // Android ROOT_FINALIZING
        case 0x8b: // Android ROOT_DEBUGGER
        case 0x8c: // Android ROOT_REFERENCE_CLEANUP
        case 0x8d: // Android ROOT_VM_INTERNAL
        case 0x8e: // Android ROOT_JNI_MONITOR
        case 0x90: // Android UNREACHABLE
          p += idSize;
          break;
        case 0x8f: // Android ROOT_JNI_MONITOR (extra 8 bytes in some formats)
          p += idSize + 8;
          break;
        case 0xfe: // Android HEAP_DUMP_INFO
          p += 4 + idSize;
          break;
        case 0xc3: // Android PRIMITIVE_ARRAY_NODATA_DUMP
          p += idSize + 4 + 4 + 1;
          break;
        case 0x20: {
          // CLASS_DUMP
          p += idSize + 4 + idSize * 6 + 4;
          if (p + 2 > end) return;
          const cpCount = buf.readUInt16BE(p);
          p += 2;
          for (let i = 0; i < cpCount && p < end; i++) {
            p += 2; // cp index
            const t = buf[p++];
            p += basicTypeSize(t);
          }
          if (p + 2 > end) return;
          const staticCount = buf.readUInt16BE(p);
          p += 2;
          for (let i = 0; i < staticCount && p < end; i++) {
            p += idSize; // field name id
            const t = buf[p++];
            p += basicTypeSize(t);
          }
          if (p + 2 > end) return;
          const instFieldCount = buf.readUInt16BE(p);
          p += 2;
          p += instFieldCount * (idSize + 1);
          break;
        }
        case 0x21: {
          // INSTANCE_DUMP
          if (p + idSize + 4 + idSize + 4 > end) return;
          p += idSize + 4; // objId, stackSerial
          const clsId = readId(p);
          p += idSize;
          const numBytes = buf.readUInt32BE(p);
          p += 4 + numBytes;
          const cname = classNames.get(clsId) || `Class#${clsId.slice(-6)}`;
          addStat(cname, numBytes + 16);
          break;
        }
        case 0x22: {
          // OBJ_ARRAY_DUMP
          if (p + idSize + 4 + 4 + idSize > end) return;
          p += idSize + 4;
          const numElems = buf.readUInt32BE(p);
          p += 4;
          const clsId = readId(p);
          p += idSize;
          const bytes = numElems * idSize;
          p += bytes;
          const cname = classNames.get(clsId) || "Object[]";
          addStat(cname, bytes + 16);
          break;
        }
        case 0x23: {
          // PRIM_ARRAY_DUMP
          if (p + idSize + 4 + 4 + 1 > end) return;
          p += idSize + 4;
          const numElems = buf.readUInt32BE(p);
          p += 4;
          const elemType = buf[p++];
          const bytes = numElems * basicTypeSize(elemType);
          p += bytes;
          addStat(primNames[elemType] || "prim[]", bytes + 16);
          break;
        }
        default:
          // Unknown Android sub-tag — stop this segment cleanly
          return;
      }
    }
  };

  while (off + 9 <= buf.length) {
    const tag = buf[off++];
    off += 4; // timestamp
    const len = buf.readUInt32BE(off);
    off += 4;
    const recEnd = Math.min(buf.length, off + len);

    if (tag === 0x01 && len >= idSize) {
      // UTF8 string
      const id = readId(off);
      const str = buf.subarray(off + idSize, recEnd).toString("utf8");
      strings.set(id, str);
    } else if (tag === 0x02 && len >= 4 + idSize + 4 + idSize) {
      // LOAD_CLASS
      const clsObjId = readId(off + 4);
      const nameId = readId(off + 4 + idSize + 4);
      const rawName = strings.get(nameId) || `Class#${clsObjId.slice(-6)}`;
      classNames.set(clsObjId, rawName.replace(/\//g, "."));
    } else if (tag === 0x0c || tag === 0x1c) {
      // HEAP_DUMP or HEAP_DUMP_SEGMENT
      parseHeapSegment(off, recEnd);
    }
    off = recEnd;
  }

  const allClasses = Array.from(stats.values()).sort((a, b) => b.shallowBytes - a.shallowBytes);
  const topClasses = allClasses.slice(0, topN).map((c) => ({
    name: c.name,
    count: c.count,
    shallowKB: round1(c.shallowBytes / 1024),
  }));

  const suspects = [];
  for (const c of allClasses) {
    if (/Activity$|Fragment$/i.test(c.name) && !c.name.startsWith("android.app.") && c.count >= 2) {
      suspects.push({
        type: "activity_or_fragment",
        name: c.name,
        count: c.count,
        shallowKB: round1(c.shallowBytes / 1024),
        reason: `${c.count} live instances in heap — check for retained references after navigation`,
      });
    } else if (/android\.graphics\.Bitmap$/i.test(c.name) && c.count >= 30) {
      suspects.push({
        type: "bitmap_pressure",
        name: c.name,
        count: c.count,
        shallowKB: round1(c.shallowBytes / 1024),
        reason: `${c.count} live Bitmap objects — check image cache / recycling`,
      });
    } else if (/(CatalystInstance|ReactContext|TurboModule|Hermes)/i.test(c.name) && c.count >= 2) {
      suspects.push({
        type: "react_native",
        name: c.name,
        count: c.count,
        shallowKB: round1(c.shallowBytes / 1024),
        reason: `${c.count} React Native runtime objects in heap`,
      });
    }
  }

  return {
    format,
    fileSizeMB: round2(fileSizeBytes / (1024 * 1024)),
    totalInstances,
    totalShallowMB: round2(totalShallowBytes / (1024 * 1024)),
    uniqueClasses: stats.size,
    topClasses,
    suspects: suspects.slice(0, 15),
  };
}

/**
 * Parse `simpleperf report -g --children --sort symbol` text output into a
 * Flame Graph tree + Bottom-Up Hot Functions list.
 */
function parseSimpleperfReport(reportText, pkg = "") {
  const root = { name: "all", value: 0, self: 0, category: "root", children: [] };
  const hotMap = new Map();
  const lines = String(reportText || "").split(/\r?\n/);

  let currentTop = null;
  let stack = []; // [{ indent, node }]

  const addChild = (parent, name, pct, selfPct = 0) => {
    const clean = name.trim() || "(unknown)";
    let child = parent.children.find((c) => c.name === clean);
    if (!child) {
      child = {
        name: clean,
        value: 0,
        self: 0,
        category: classifySymbolCategory(clean, pkg),
        children: [],
      };
      parent.children.push(child);
    }
    child.value = round2(child.value + pct);
    child.self = round2(child.self + selfPct);
    return child;
  };

  for (const line of lines) {
    if (!line.trim() || line.startsWith("#") || line.startsWith("Cmdline:") || line.startsWith("Arch:") || line.startsWith("Event:") || line.startsWith("Samples:") || line.startsWith("Event count:") || line.startsWith("Children")) {
      continue;
    }
    // Top-level entry: " 12.34%   4.56%  someSymbolName"
    const topM = line.match(/^\s*([\d.]+)%\s+([\d.]+)%\s+(.+?)\s*$/);
    if (topM && !line.includes("|--") && !line.includes("`--")) {
      const childrenPct = Number(topM[1]) || 0;
      const selfPct = Number(topM[2]) || 0;
      const sym = topM[3].trim();
      if (childrenPct <= 0 && selfPct <= 0) continue;

      const existing = hotMap.get(sym) || {
        name: sym,
        selfPct: 0,
        totalPct: 0,
        category: classifySymbolCategory(sym, pkg),
      };
      existing.selfPct = round2(existing.selfPct + selfPct);
      existing.totalPct = round2(Math.max(existing.totalPct, childrenPct));
      hotMap.set(sym, existing);

      currentTop = addChild(root, sym, childrenPct, selfPct);
      root.value = round2(root.value + selfPct);
      stack = [{ indent: -1, node: currentTop }];
      continue;
    }

    // Call-graph child line: "       |--23.45%-- foo::bar()" or "       |          baz()"
    const cgM = line.match(/^([\s|`]*)--([\d.]+)%--\s*(.+?)\s*$/);
    if (cgM && currentTop) {
      const indent = cgM[1].length;
      const pct = (currentTop.value * (Number(cgM[2]) || 0)) / 100;
      const sym = cgM[3].trim();
      while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
        stack.pop();
      }
      const parent = stack[stack.length - 1].node;
      const node = addChild(parent, sym, Math.max(0.05, pct), 0);
      stack.push({ indent, node });
    }
  }

  if (root.value <= 0 && root.children.length > 0) {
    root.value = round2(root.children.reduce((s, c) => s + c.value, 0));
  }
  const hotFunctions = Array.from(hotMap.values())
    .sort((a, b) => b.selfPct - a.selfPct || b.totalPct - a.totalPct)
    .slice(0, 60);

  return { flameRoot: root, hotFunctions };
}

function parseMeminfoOutput(text) {
  const out = {
    javaHeapKB: 0,
    nativeHeapKB: 0,
    codeKB: 0,
    stackKB: 0,
    graphicsKB: 0,
    privateOtherKB: 0,
    systemKB: 0,
    totalPssKB: 0,
    totalRssKB: 0,
    totalSwapPssKB: 0,
    views: 0,
    viewRootImpl: 0,
    activities: 0,
    appContexts: 0,
    webViews: 0,
    localBinders: 0,
    proxyBinders: 0,
    assets: 0,
  };
  const s = String(text || "");
  const grab = (re) => {
    const m = s.match(re);
    return m ? Number(m[1]) || 0 : 0;
  };
  out.javaHeapKB = grab(/Java Heap:\s+(\d+)/);
  out.nativeHeapKB = grab(/Native Heap:\s+(\d+)/);
  out.codeKB = grab(/^\s*Code:\s+(\d+)/m);
  out.stackKB = grab(/^\s*Stack:\s+(\d+)/m);
  out.graphicsKB = grab(/^\s*Graphics:\s+(\d+)/m);
  out.privateOtherKB = grab(/Private Other:\s+(\d+)/);
  out.systemKB = grab(/^\s*System:\s+(\d+)/m);
  out.totalPssKB = grab(/TOTAL PSS:\s+(\d+)/) || grab(/^\s*TOTAL\s+(\d+)/m);
  out.totalRssKB = grab(/TOTAL RSS:\s+(\d+)/);
  out.totalSwapPssKB = grab(/TOTAL SWAP PSS:\s+(\d+)/);

  out.views = grab(/Views:\s+(\d+)/);
  out.viewRootImpl = grab(/ViewRootImpl:\s+(\d+)/);
  out.activities = grab(/Activities:\s+(\d+)/);
  out.appContexts = grab(/AppContexts:\s+(\d+)/);
  out.webViews = grab(/WebViews:\s+(\d+)/);
  out.localBinders = grab(/Local Binders:\s+(\d+)/);
  out.proxyBinders = grab(/Proxy Binders:\s+(\d+)/);
  out.assets = grab(/Assets:\s+(\d+)/);
  return out;
}

function parseGfxinfoOutput(text) {
  const s = String(text || "");
  const grab = (re) => {
    const m = s.match(re);
    return m ? Number(m[1]) : null;
  };
  const totalFrames = grab(/Total frames rendered:\s+(\d+)/) ?? 0;
  const jankyMatch = s.match(/Janky frames:\s+(\d+)\s+\(([\d.]+)%\)/);
  const jankyFrames = jankyMatch ? Number(jankyMatch[1]) || 0 : 0;
  const jankyPct = jankyMatch ? Number(jankyMatch[2]) || 0 : 0;
  const p50 = grab(/50th percentile:\s+(\d+)ms/) ?? 0;
  const p90 = grab(/90th percentile:\s+(\d+)ms/) ?? 0;
  const p95 = grab(/95th percentile:\s+(\d+)ms/) ?? 0;
  const p99 = grab(/99th percentile:\s+(\d+)ms/) ?? 0;
  const gpuP50 = grab(/50th gpu percentile:\s+(\d+)ms/) ?? 0;
  const gpuP90 = grab(/90th gpu percentile:\s+(\d+)ms/) ?? 0;
  const gpuP99 = grab(/99th gpu percentile:\s+(\d+)ms/) ?? 0;

  const missedVsync = grab(/Number Missed Vsync:\s+(\d+)/) ?? 0;
  const highInputLatency = grab(/Number High input latency:\s+(\d+)/) ?? 0;
  const slowUiThread = grab(/Number Slow UI thread:\s+(\d+)/) ?? 0;
  const slowBitmapUploads = grab(/Number Slow bitmap uploads:\s+(\d+)/) ?? 0;
  const slowIssueDraw = grab(/Number Slow issue draw commands:\s+(\d+)/) ?? 0;
  const frameDeadlineMissed = grab(/Number Frame deadline missed:\s+(\d+)/) ?? 0;
  const pipeM = s.match(/Pipeline=([^\r\n]+)/);

  // Compute instantaneous FPS from PROFILEDATA rows when present
  let recentFps = null;
  let recentFrameMs = null;
  const profileIdx = s.indexOf("---PROFILEDATA---");
  if (profileIdx !== -1) {
    const endIdx = s.indexOf("---PROFILEDATA---", profileIdx + 17);
    const block = s.slice(profileIdx, endIdx === -1 ? undefined : endIdx);
    const rows = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith("0,"))
      .slice(-45);
    if (rows.length >= 2) {
      const durations = [];
      let firstVsync = null;
      let lastVsync = null;
      for (const r of rows) {
        const cols = r.split(",");
        const vsync = Number(cols[1]);
        const completed = Number(cols[13]);
        if (vsync > 0 && completed > vsync) {
          const ms = (completed - vsync) / 1e6;
          if (ms > 0 && ms < 2000) durations.push(ms);
          if (firstVsync === null) firstVsync = vsync;
          lastVsync = vsync;
        }
      }
      if (durations.length > 0) {
        recentFrameMs = round1(durations.reduce((a, b) => a + b, 0) / durations.length);
        const spanSec = lastVsync && firstVsync && lastVsync > firstVsync ? (lastVsync - firstVsync) / 1e9 : 0;
        if (spanSec > 0.08 && spanSec < 8) {
          recentFps = round1(Math.min(120, durations.length / spanSec));
        } else if (recentFrameMs > 0) {
          recentFps = round1(Math.min(120, 1000 / Math.max(8.33, recentFrameMs)));
        }
      }
    }
  }
  if (recentFps === null && p50 > 0) {
    recentFps = round1(Math.min(120, 1000 / Math.max(8.33, p50)));
  }

  return {
    totalFrames,
    jankyFrames,
    jankyPct: round1(jankyPct),
    p50,
    p90,
    p95,
    p99,
    gpuP50,
    gpuP90,
    gpuP99,
    fps: recentFps ?? 0,
    avgFrameMs: recentFrameMs ?? p50,
    pipeline: pipeM ? pipeM[1].trim() : "",
    causes: {
      missedVsync,
      highInputLatency,
      slowUiThread,
      slowBitmapUploads,
      slowIssueDraw,
      frameDeadlineMissed,
    },
  };
}

function parseDumpsysBattery(text) {
  const s = String(text || "");
  const grabNum = (re) => {
    const m = s.match(re);
    return m ? Number(m[1]) : null;
  };
  const level = grabNum(/level:\s*(\d+)/);
  const voltageMv = grabNum(/^\s*voltage:\s*(\d+)/m);
  const tempTenths = grabNum(/temperature:\s*(-?\d+)/);
  const ac = /AC powered:\s*true/i.test(s);
  const usb = /USB powered:\s*true/i.test(s);
  const wireless = /Wireless powered:\s*true/i.test(s);
  const statusCode = grabNum(/^\s*status:\s*(\d+)/m);
  const statusMap = { 1: "Unknown", 2: "Charging", 3: "Discharging", 4: "Not charging", 5: "Full" };
  const techM = s.match(/technology:\s*([^\r\n]+)/);
  return {
    level,
    voltageMv,
    tempC: tempTenths !== null ? round1(tempTenths / 10) : null,
    charging: ac || usb || wireless || statusCode === 2,
    powerSource: usb ? "USB" : ac ? "AC" : wireless ? "Wireless" : "Battery",
    status: statusMap[statusCode] || "Unknown",
    technology: techM ? techM[1].trim() : "",
  };
}

function parseThermalService(text) {
  const s = String(text || "");
  const statusM = s.match(/Thermal Status:\s*(\d+)/);
  const statusCode = statusM ? Number(statusM[1]) : 0;
  const statusLabels = ["Nominal", "Light", "Moderate", "Severe", "Critical", "Emergency", "Shutdown"];
  const temps = {};
  const re = /Temperature\{mValue=([-\d.]+),\s*mType=(\d+),\s*mName=([^,]+),/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const val = Number(m[1]);
    const name = m[3].trim().toLowerCase();
    if (Number.isFinite(val) && val > -50 && val < 150) {
      temps[name] = round1(val);
    }
  }
  return {
    statusCode,
    statusLabel: statusLabels[statusCode] || `Level ${statusCode}`,
    temps,
  };
}

export class AndroidProfiler {
  constructor(androidManager, dataDir) {
    this.android = androidManager;
    this.dataDir = path.join(dataDir, "profiler");

    this.running = false;
    this.serial = null;
    this.targetPackage = "__foreground__"; // "__foreground__" | "__system__" | "<pkg>"
    this.resolvedPackage = null;
    this.resolvedPid = null;
    this.intervalMs = 1000;

    this.streamProc = null;
    this.streamBuf = "";
    this.companionTimer = null;
    this.watchdogTimer = null;
    this.lastPollAt = 0;

    // Delta calculators
    this.prevCpuTotal = null;
    this.prevCpuCores = new Map();
    this.prevProcTicks = null;
    this.prevThreadTicks = new Map();
    this.prevNetBytes = null;
    this.prevSampleTs = 0;

    // Latest companion metrics (merged into each live sample)
    this.latestMeminfo = null;
    this.latestGfxinfo = null;
    this.latestBattery = null;
    this.latestThermal = null;
    this.latestStorage = null;
    this.latestProcesses = [];
    this.hardwareInfo = null;
    this.hardwareSerial = null;
    this.tickCounter = 0;

    // Ring buffer & alerts
    this.samples = [];
    this.events = []; // correlated markers: jank, gc, error, trace, snapshot
    this.anomalies = [];
    this.nextSampleSeq = 1;

    // Active deep captures
    this.cpuRecording = null;
    this.systemRecording = null;
    this.captures = []; // saved CPU traces, Memory snapshots, Perfetto traces (newest first)
  }

  dispose() {
    this.stop();
    if (this.cpuRecording?.proc) {
      try {
        this.cpuRecording.proc.kill("SIGTERM");
      } catch {}
    }
    if (this.systemRecording?.proc) {
      try {
        this.systemRecording.proc.kill("SIGTERM");
      } catch {}
    }
  }

  async _adb(serial, args, opts = {}) {
    const adb = await this.android.resolveAdb();
    return execFileAsync(adb, ["-s", serial, ...args], {
      env: EXEC_ENV,
      timeout: opts.timeout ?? 15000,
      maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
    });
  }

  async getHardwareInfo(serial) {
    if (this.hardwareInfo && this.hardwareSerial === serial) {
      return this.hardwareInfo;
    }
    const script = [
      'echo "MODEL=$(getprop ro.product.model)"',
      'echo "MFR=$(getprop ro.product.manufacturer)"',
      'echo "DEVICE=$(getprop ro.product.device)"',
      'echo "SOC=$(getprop ro.soc.model)"',
      'echo "HW=$(getprop ro.hardware)"',
      'echo "PLATFORM=$(getprop ro.board.platform)"',
      'echo "ABI=$(getprop ro.product.cpu.abi)"',
      'echo "API=$(getprop ro.build.version.sdk)"',
      'echo "RELEASE=$(getprop ro.build.version.release)"',
      'echo "CORES=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo)"',
      'echo "MEMTOTAL=$(grep -m1 ^MemTotal /proc/meminfo 2>/dev/null)"',
      'echo "QEMU=$(getprop ro.kernel.qemu)"',
      'echo "GLES=$(dumpsys SurfaceFlinger 2>/dev/null | grep -i "GLES:" | head -n 1)"',
      'echo "MAXFREQ=$(cat /sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq 2>/dev/null || echo 0)"',
      'echo "REFRESH=$(dumpsys display 2>/dev/null | grep -oE "fps=[0-9.]+" | head -n 1)"',
      'echo "SIZE=$(wm size 2>/dev/null | tail -n 1)"',
      'echo "DENSITY=$(wm density 2>/dev/null | tail -n 1)"',
      'echo "PERFETTO=$(which perfetto 2>/dev/null)"',
      'echo "SIMPLEPERF=$(which simpleperf 2>/dev/null)"',
    ].join("; ");

    try {
      const { stdout } = await this._adb(serial, ["shell", script], { timeout: 8000 });
      const kv = {};
      for (const line of stdout.split(/\r?\n/)) {
        const eq = line.indexOf("=");
        if (eq > 0) kv[line.slice(0, eq)] = line.slice(eq + 1).trim();
      }
      const isEmulator = serial.startsWith("emulator-") || kv.QEMU === "1";
      const refreshM = String(kv.REFRESH || "").match(/fps=([\d.]+)/);
      const sizeM = String(kv.SIZE || "").match(/(\d+x\d+)/);
      const denM = String(kv.DENSITY || "").match(/(\d+)/);
      const glesM = String(kv.GLES || "").replace(/^GLES:\s*/i, "").trim();
      const maxFreqKhz = Number(kv.MAXFREQ) || 0;
      const memTotalM = String(kv.MEMTOTAL || "").match(/(\d+)/);
      const memTotalKB = memTotalM ? Number(memTotalM[1]) : 0;

      this.hardwareInfo = {
        platform: "android",
        serial,
        isEmulator,
        connectionType: isEmulator ? "Emulator" : serial.includes(":") ? "Wi-Fi ADB (Real Device)" : "USB (Real Device)",
        model: kv.MODEL || kv.DEVICE || serial,
        manufacturer: kv.MFR || "",
        soc: kv.SOC || kv.PLATFORM || kv.HW || "",
        abi: kv.ABI || "",
        androidVersion: kv.RELEASE || "",
        apiLevel: Number(kv.API) || 0,
        cpuCores: Number(kv.CORES) || 0,
        cpuMaxMhz: maxFreqKhz > 0 ? Math.round(maxFreqKhz / 1000) : null,
        totalRamMB: Math.round(memTotalKB / 1024),
        gpuRenderer: glesM || "",
        displaySize: sizeM ? sizeM[1] : "",
        displayDensity: denM ? Number(denM[1]) : 0,
        refreshRateHz: refreshM ? Math.round(Number(refreshM[1])) : 60,
        tools: {
          perfetto: Boolean(kv.PERFETTO),
          simpleperf: Boolean(kv.SIMPLEPERF),
        },
      };
      this.hardwareSerial = serial;
      return this.hardwareInfo;
    } catch (e) {
      return {
        platform: "android",
        serial,
        isEmulator: serial.startsWith("emulator-"),
        connectionType: serial.startsWith("emulator-") ? "Emulator" : "USB Device",
        error: e?.message || String(e),
      };
    }
  }

  async listProcesses(serial) {
    try {
      const script = [
        'FG=$(dumpsys activity activities 2>/dev/null | grep -E "topResumedActivity|mResumedActivity" | head -n 1 | sed -n "s/.* \\([a-zA-Z0-9._]*\\)\\/.*/\\1/p")',
        'echo "FG=$FG"',
        'ps -A -o PID,RSS,NAME 2>/dev/null || ps -o PID,RSS,NAME 2>/dev/null',
      ].join("; ");
      const { stdout } = await this._adb(serial, ["shell", script], { timeout: 6000 });
      let fg = "";
      const procs = [];
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith("FG=")) {
          fg = line.slice(3).trim();
          continue;
        }
        const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)$/);
        if (m) {
          const pkg = m[3];
          if (
            !pkg.includes(".") ||
            pkg.startsWith("[") ||
            pkg.startsWith("android.hardware.") ||
            pkg.startsWith("vendor.")
          ) {
            continue;
          }
          procs.push({
            pid: Number(m[1]),
            rssMB: round1((Number(m[2]) || 0) / 1024),
            packageName: pkg,
            isForeground: pkg === fg,
          });
        }
      }
      procs.sort((a, b) => Number(b.isForeground) - Number(a.isForeground) || b.rssMB - a.rssMB);
      const topProcs = procs.slice(0, 40);
      this.latestProcesses = topProcs;
      return { foregroundPackage: fg || null, processes: topProcs };
    } catch {
      return { foregroundPackage: this.resolvedPackage, processes: this.latestProcesses };
    }
  }

  async start(serial, opts = {}) {
    const pkg = opts.packageName || this.targetPackage || "__foreground__";
    const intervalMs = Math.max(500, Math.min(5000, Number(opts.intervalMs) || 1000));
    const restartingSame =
      this.running && this.serial === serial && this.targetPackage === pkg && this.intervalMs === intervalMs;

    this.lastPollAt = Date.now();
    this._resetWatchdog();

    if (restartingSame && this.streamProc) {
      return this.getSnapshotStatus();
    }

    const switchingDevice = this.serial && this.serial !== serial;
    this.stop();

    if (switchingDevice) {
      this.samples = [];
      this.events = [];
      this.anomalies = [];
    }

    this.serial = serial;
    this.targetPackage = pkg;
    this.intervalMs = intervalMs;
    this.running = true;
    this.prevCpuTotal = null;
    this.prevCpuCores.clear();
    this.prevProcTicks = null;
    this.prevThreadTicks.clear();
    this.prevNetBytes = null;
    this.prevSampleTs = 0;

    // Fetch static hardware info & initial process resolution
    await this.getHardwareInfo(serial).catch(() => {});
    await this._runCompanionPoll().catch(() => {});

    // Start single persistent `adb shell` telemetry daemon (zero per-tick process spawn!)
    await this._spawnShellStream();

    // Companion poller every 2s for meminfo / gfxinfo / battery / thermal
    this.companionTimer = setInterval(() => {
      if (!this.running) return;
      this._runCompanionPoll().catch(() => {});
    }, 2000);

    this._resetWatchdog();
    return this.getSnapshotStatus();
  }

  stop() {
    this.running = false;
    if (this.companionTimer) {
      clearInterval(this.companionTimer);
      this.companionTimer = null;
    }
    if (this.watchdogTimer) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.streamProc) {
      try {
        this.streamProc.kill("SIGTERM");
      } catch {}
      this.streamProc = null;
    }
    this.streamBuf = "";
  }

  clear() {
    this.samples = [];
    this.events = [];
    this.anomalies = [];
    this.prevProcTicks = null;
    this.prevThreadTicks.clear();
  }

  _resetWatchdog() {
    if (this.watchdogTimer) clearTimeout(this.watchdogTimer);
    this.watchdogTimer = setTimeout(() => {
      if (this.running && Date.now() - this.lastPollAt >= WATCHDOG_TIMEOUT_MS - 500) {
        this.stop();
      }
    }, WATCHDOG_TIMEOUT_MS);
  }

  async _spawnShellStream() {
    const adb = await this.android.resolveAdb();
    const sleepSec = (this.intervalMs / 1000).toFixed(2);
    // Single persistent POSIX shell script reading fast /proc & /sys nodes
    const loopScript = `
while true; do
  echo "===TICK==="
  head -n 17 /proc/stat 2>/dev/null
  echo "---MEM---"
  grep -E '^(MemTotal|MemFree|MemAvailable|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null
  echo "---LOAD---"
  cat /proc/loadavg 2>/dev/null
  echo "---NET---"
  cat /proc/net/dev 2>/dev/null
  echo "---FREQ---"
  for f in /sys/devices/system/cpu/cpu[0-9]*/cpufreq/scaling_cur_freq; do
    [ -r "$f" ] && echo "$f $(cat "$f" 2>/dev/null)"
  done
  echo "---GPU---"
  if [ -r /sys/class/kgsl/kgsl-3d0/gpubusy ]; then
    echo "kgsl $(cat /sys/class/kgsl/kgsl-3d0/gpubusy 2>/dev/null)"
  elif [ -r /sys/class/misc/mali0/device/utilisation ]; then
    echo "mali $(cat /sys/class/misc/mali0/device/utilisation 2>/dev/null)"
  fi
  echo "---PWR---"
  for k in capacity voltage_now current_now temp status; do
    [ -r "/sys/class/power_supply/battery/$k" ] && echo "$k=$(cat "/sys/class/power_supply/battery/$k" 2>/dev/null)"
  done
  echo "---THM---"
  for z in /sys/class/thermal/thermal_zone*; do
    [ -r "$z/temp" ] && echo "$(cat "$z/type" 2>/dev/null)|$(cat "$z/temp" 2>/dev/null)"
  done | head -n 12
  echo "---PROC---"
  TPID=""
  if [ -f /data/local/tmp/.agy_prof_pid ]; then
    TPID=$(cat /data/local/tmp/.agy_prof_pid 2>/dev/null)
  fi
  if [ -n "$TPID" ] && [ -r "/proc/$TPID/stat" ]; then
    cat "/proc/$TPID/stat" 2>/dev/null
    echo "---THREADS---"
    for t in /proc/$TPID/task/*/stat; do
      [ -r "$t" ] && cat "$t" 2>/dev/null
    done | head -n 48
  fi
  echo "===END==="
  sleep ${sleepSec}
done
`.trim();

    const child = spawn(adb, ["-s", this.serial, "shell", loopScript], {
      env: EXEC_ENV,
      stdio: ["ignore", "pipe", "ignore"],
    });
    this.streamProc = child;
    this.streamBuf = "";

    child.stdout.on("data", (chunk) => {
      if (this.streamProc !== child) return;
      this.streamBuf += chunk.toString("utf8");
      let endIdx;
      while ((endIdx = this.streamBuf.indexOf("===END===")) !== -1) {
        const frame = this.streamBuf.slice(0, endIdx);
        this.streamBuf = this.streamBuf.slice(endIdx + 9);
        const startIdx = frame.lastIndexOf("===TICK===");
        if (startIdx !== -1) {
          this._ingestTick(frame.slice(startIdx + 10));
        }
      }
      if (this.streamBuf.length > 512 * 1024) {
        this.streamBuf = this.streamBuf.slice(-64 * 1024);
      }
    });

    child.on("close", () => {
      if (this.streamProc === child) {
        this.streamProc = null;
      }
    });
  }

  async _runCompanionPoll() {
    if (!this.running || !this.serial) return;
    this.tickCounter += 1;

    // 1. Resolve target package & PID
    let pkg = this.targetPackage;
    if (pkg === "__foreground__") {
      const { foregroundPackage } = await this.listProcesses(this.serial);
      pkg = foregroundPackage || "";
    } else if (pkg === "__system__") {
      pkg = "";
      if (this.tickCounter % 3 === 1) {
        await this.listProcesses(this.serial);
      }
    } else if (this.tickCounter % 3 === 1) {
      await this.listProcesses(this.serial);
    }

    this.resolvedPackage = pkg || null;
    let pid = null;
    if (pkg) {
      const found = this.latestProcesses.find((p) => p.packageName === pkg);
      if (found) {
        pid = found.pid;
      } else {
        try {
          const { stdout } = await this._adb(this.serial, ["shell", "pidof", pkg], { timeout: 3000 });
          pid = Number(stdout.trim().split(/\s+/)[0]) || null;
        } catch {
          pid = null;
        }
      }
    }
    const prevPid = this.resolvedPid;
    this.resolvedPid = pid;
    if (pid !== prevPid) {
      this.prevProcTicks = null;
      this.prevThreadTicks.clear();
      this._adb(this.serial, ["shell", `printf '%s' '${pid || ""}' > /data/local/tmp/.agy_prof_pid`], {
        timeout: 2500,
      }).catch(() => {});
    }

    // 2. Gather meminfo + gfxinfo + battery + thermal (+ storage every 3rd cycle) in ONE batched adb call
    const parts = [];
    if (pkg) {
      parts.push(`echo "@@MEMINFO@@"; dumpsys meminfo "${pkg}" 2>/dev/null | head -n 55`);
      parts.push(`echo "@@GFXINFO@@"; dumpsys gfxinfo "${pkg}" framestats 2>/dev/null | head -n 95`);
    }
    parts.push('echo "@@BATTERY@@"; dumpsys battery 2>/dev/null');
    parts.push('echo "@@THERMAL@@"; dumpsys thermalservice 2>/dev/null | head -n 28');
    if (this.tickCounter % 3 === 1) {
      parts.push('echo "@@STORAGE@@"; df -k /data 2>/dev/null; dumpsys diskstats 2>/dev/null | head -n 10');
    }

    const { stdout } = await this._adb(this.serial, ["shell", parts.join("; ")], { timeout: 8000 });
    const getSec = (tag) => {
      const idx = stdout.indexOf(`@@${tag}@@`);
      if (idx === -1) return "";
      const rest = stdout.slice(idx + tag.length + 4);
      const next = rest.indexOf("@@");
      return next === -1 ? rest : rest.slice(0, next);
    };

    const memSec = getSec("MEMINFO");
    if (memSec) this.latestMeminfo = parseMeminfoOutput(memSec);
    else if (!pkg) this.latestMeminfo = null;

    const gfxSec = getSec("GFXINFO");
    if (gfxSec) this.latestGfxinfo = parseGfxinfoOutput(gfxSec);
    else if (!pkg) this.latestGfxinfo = null;

    const batSec = getSec("BATTERY");
    if (batSec) this.latestBattery = parseDumpsysBattery(batSec);

    const thmSec = getSec("THERMAL");
    if (thmSec) this.latestThermal = parseThermalService(thmSec);

    const stSec = getSec("STORAGE");
    if (stSec) {
      const dfM = stSec.match(/(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+\/data/);
      const writeM = stSec.match(/Recent Disk Write Speed \(kB\/s\)\s*=\s*(\d+)/);
      const latM = stSec.match(/Latency:\s*(\d+)ms/);
      this.latestStorage = {
        totalGB: dfM ? round2(Number(dfM[1]) / (1024 * 1024)) : 0,
        usedGB: dfM ? round2(Number(dfM[2]) / (1024 * 1024)) : 0,
        availGB: dfM ? round2(Number(dfM[3]) / (1024 * 1024)) : 0,
        usedPct: dfM ? Number(dfM[4]) : 0,
        writeKBps: writeM ? Number(writeM[1]) : 0,
        writeLatencyMs: latM ? Number(latM[1]) : 0,
      };
    }
  }

  _ingestTick(rawFrame) {
    const now = Date.now();
    const dtSec = this.prevSampleTs ? Math.max(0.2, (now - this.prevSampleTs) / 1000) : this.intervalMs / 1000;
    this.prevSampleTs = now;

    const splitSec = (marker, nextMarkers) => {
      const idx = rawFrame.indexOf(marker);
      if (idx === -1) return "";
      let rest = rawFrame.slice(idx + marker.length);
      let cut = rest.length;
      for (const nm of nextMarkers) {
        const ni = rest.indexOf(nm);
        if (ni !== -1 && ni < cut) cut = ni;
      }
      return rest.slice(0, cut).trim();
    };

    const markers = ["---MEM---", "---LOAD---", "---NET---", "---FREQ---", "---GPU---", "---PWR---", "---THM---", "---PROC---", "---THREADS---"];
    const statPart = rawFrame.slice(0, Math.max(0, rawFrame.indexOf("---MEM---"))).trim();
    const memPart = splitSec("---MEM---", markers);
    const loadPart = splitSec("---LOAD---", markers);
    const netPart = splitSec("---NET---", markers);
    const freqPart = splitSec("---FREQ---", markers);
    const gpuPart = splitSec("---GPU---", markers);
    const pwrPart = splitSec("---PWR---", markers);
    const thmPart = splitSec("---THM---", markers);
    const procPart = splitSec("---PROC---", markers);
    const threadsPart = splitSec("---THREADS---", markers);

    // 1. CPU Total + Per-Core %
    let totalCpuPct = 0;
    let totalDeltaJiffies = 0;
    const perCorePct = [];
    for (const line of statPart.split(/\r?\n/)) {
      const m = line.match(/^(cpu\d*)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/);
      if (!m) continue;
      const key = m[1];
      const user = Number(m[2]) + Number(m[3]);
      const sys = Number(m[4]) + Number(m[6]) + Number(m[7]);
      const idle = Number(m[5]) + Number(m[6]);
      const active = user + sys;
      const total = active + idle;
      if (key === "cpu") {
        if (this.prevCpuTotal) {
          const dTotal = total - this.prevCpuTotal.total;
          const dActive = active - this.prevCpuTotal.active;
          totalDeltaJiffies = dTotal;
          if (dTotal > 0) totalCpuPct = round1(Math.min(100, Math.max(0, (dActive / dTotal) * 100)));
        }
        this.prevCpuTotal = { total, active };
      } else {
        const prev = this.prevCpuCores.get(key);
        let pct = 0;
        if (prev) {
          const dT = total - prev.total;
          const dA = active - prev.active;
          if (dT > 0) pct = round1(Math.min(100, Math.max(0, (dA / dT) * 100)));
        }
        this.prevCpuCores.set(key, { total, active });
        perCorePct.push({ core: key, pct });
      }
    }

    // Per-core frequencies (real USB devices!)
    const coreFreqs = {};
    for (const line of freqPart.split(/\r?\n/)) {
      const m = line.match(/cpu(\d+)\/cpufreq\/scaling_cur_freq\s+(\d+)/);
      if (m) coreFreqs[`cpu${m[1]}`] = Math.round(Number(m[2]) / 1000);
    }
    for (const c of perCorePct) {
      if (coreFreqs[c.core]) c.mhz = coreFreqs[c.core];
    }

    // 2. System Memory
    const memMap = {};
    for (const line of memPart.split(/\r?\n/)) {
      const m = line.match(/^(\w+):\s+(\d+)/);
      if (m) memMap[m[1]] = Number(m[2]);
    }
    const sysMemTotalMB = round1((memMap.MemTotal || 0) / 1024);
    const sysMemAvailMB = round1((memMap.MemAvailable || memMap.MemFree || 0) / 1024);
    const sysMemUsedMB = round1(Math.max(0, sysMemTotalMB - sysMemAvailMB));
    const sysMemCachedMB = round1((memMap.Cached || 0) / 1024);

    // 3. Load Average
    const loadCols = loadPart.split(/\s+/);
    const load1m = Number(loadCols[0]) || 0;

    // 4. Network RX/TX KB/s
    let rxBytes = 0;
    let txBytes = 0;
    for (const line of netPart.split(/\r?\n/)) {
      const m = line.match(/^\s*([a-zA-Z0-9_.-]+):\s*(\d+)\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\d+)/);
      if (!m) continue;
      const iface = m[1];
      if (iface === "lo" || iface.startsWith("dummy") || iface.startsWith("ifb") || iface.startsWith("tunl") || iface.startsWith("gre")) {
        continue;
      }
      rxBytes += Number(m[2]) || 0;
      txBytes += Number(m[3]) || 0;
    }
    let netRxKBps = 0;
    let netTxKBps = 0;
    if (this.prevNetBytes) {
      const dRx = Math.max(0, rxBytes - this.prevNetBytes.rx);
      const dTx = Math.max(0, txBytes - this.prevNetBytes.tx);
      netRxKBps = round1(dRx / 1024 / dtSec);
      netTxKBps = round1(dTx / 1024 / dtSec);
    }
    this.prevNetBytes = { rx: rxBytes, tx: txBytes };

    // 5. GPU utilization (physical USB Adreno / Mali)
    let gpuBusyPct = null;
    if (gpuPart.startsWith("kgsl ")) {
      const cols = gpuPart.slice(5).trim().split(/\s+/).map(Number);
      if (cols[1] > 0) gpuBusyPct = round1(Math.min(100, (cols[0] / cols[1]) * 100));
    } else if (gpuPart.startsWith("mali ")) {
      const v = Number(gpuPart.slice(5).trim());
      if (Number.isFinite(v)) gpuBusyPct = round1(Math.min(100, Math.max(0, v)));
    }

    // 6. Battery & Power (merge real sysfs + dumpsys battery)
    const pwrMap = {};
    for (const line of pwrPart.split(/\r?\n/)) {
      const eq = line.indexOf("=");
      if (eq > 0) pwrMap[line.slice(0, eq)] = line.slice(eq + 1).trim();
    }
    const bat = { ...(this.latestBattery || {}) };
    if (pwrMap.capacity) bat.level = Number(pwrMap.capacity);
    if (pwrMap.voltage_now) {
      const vn = Number(pwrMap.voltage_now);
      bat.voltageMv = vn > 10000 ? Math.round(vn / 1000) : vn;
    }
    if (pwrMap.current_now) {
      const cn = Math.abs(Number(pwrMap.current_now));
      // Most kernels report µA (> 10000) while some report mA
      bat.currentMa = cn > 10000 ? Math.round(cn / 1000) : Math.round(cn);
      if (bat.voltageMv && bat.currentMa) {
        bat.powerMw = Math.round((bat.voltageMv * bat.currentMa) / 1000);
      }
    }
    if (pwrMap.temp) {
      const tn = Number(pwrMap.temp);
      bat.tempC = tn > 100 ? round1(tn / 10) : round1(tn);
    }

    // 7. Thermal zones (merge real sysfs + dumpsys thermalservice)
    const thermal = {
      statusCode: this.latestThermal?.statusCode ?? 0,
      statusLabel: this.latestThermal?.statusLabel ?? "Nominal",
      temps: { ...(this.latestThermal?.temps || {}) },
    };
    for (const line of thmPart.split(/\r?\n/)) {
      const [zType, zVal] = line.split("|");
      const raw = Number(zVal);
      if (zType && Number.isFinite(raw) && raw > 0) {
        const c = raw > 1000 ? round1(raw / 1000) : raw > 150 ? round1(raw / 10) : round1(raw);
        if (c > 0 && c < 120) {
          const cleanName = zType.trim().toLowerCase().slice(0, 24);
          if (!thermal.temps[cleanName]) thermal.temps[cleanName] = c;
        }
      }
    }
    const primaryTempC =
      thermal.temps.skin ??
      thermal.temps.cpu ??
      thermal.temps.battery ??
      bat.tempC ??
      Object.values(thermal.temps)[0] ??
      null;

    // 8. Per-app CPU & Live Threads (including React Native JS / Hermes thread spotlight!)
    let appCpuPct = 0;
    let appThreadsCount = 0;
    let threads = [];
    let rnDetected = false;
    let rnJsThreadPct = 0;

    const parseProcStatLine = (line) => {
      const open = line.indexOf("(");
      const close = line.lastIndexOf(")");
      if (open === -1 || close === -1) return null;
      const tid = Number(line.slice(0, open).trim());
      const comm = line.slice(open + 1, close);
      const rest = line.slice(close + 2).trim().split(/\s+/);
      return {
        tid,
        comm,
        state: rest[0] || "S",
        utime: Number(rest[11]) || 0,
        stime: Number(rest[12]) || 0,
        numThreads: Number(rest[17]) || 0,
        rssPages: Number(rest[21]) || 0,
      };
    };

    const cores = Math.max(1, perCorePct.length || this.hardwareInfo?.cpuCores || 4);
    if (procPart) {
      const pStat = parseProcStatLine(procPart);
      if (pStat) {
        appThreadsCount = pStat.numThreads;
        const pTotal = pStat.utime + pStat.stime;
        if (this.prevProcTicks && totalDeltaJiffies > 0) {
          const dProc = Math.max(0, pTotal - this.prevProcTicks.total);
          appCpuPct = round1(Math.min(100, (dProc / totalDeltaJiffies) * 100));
        }
        this.prevProcTicks = { total: pTotal, utime: pStat.utime, stime: pStat.stime };
      }
    }

    if (threadsPart) {
      const nextThreadMap = new Map();
      const rawThreads = [];
      for (const line of threadsPart.split(/\r?\n/)) {
        const t = parseProcStatLine(line);
        if (!t) continue;
        const total = t.utime + t.stime;
        nextThreadMap.set(t.tid, total);
        let pct = 0;
        const prev = this.prevThreadTicks.get(t.tid);
        if (prev !== undefined && totalDeltaJiffies > 0) {
          const d = Math.max(0, total - prev);
          // Per-thread CPU scaled to single-core 100% (clearer for detecting saturated JS/Main thread!)
          pct = round1(Math.min(100, (d / totalDeltaJiffies) * cores * 100));
        }
        const role = classifyThreadRole(t.comm, this.resolvedPackage || "");
        if (role === "react-native") {
          rnDetected = true;
          if (/mqt_js|hermes|v8|jsexecutor/i.test(t.comm)) {
            rnJsThreadPct = Math.max(rnJsThreadPct, pct);
          }
        }
        rawThreads.push({
          tid: t.tid,
          name: t.comm,
          state: t.state,
          cpuPct: pct,
          role,
        });
      }
      this.prevThreadTicks = nextThreadMap;
      threads = rawThreads
        .sort((a, b) => b.cpuPct - a.cpuPct || (a.role === "main" ? -1 : 0))
        .slice(0, 24);
    }

    const mem = this.latestMeminfo;
    const gfx = this.latestGfxinfo;

    const sample = {
      seq: this.nextSampleSeq++,
      ts: now,
      packageName: this.resolvedPackage,
      pid: this.resolvedPid,
      cpu: {
        totalPct: totalCpuPct,
        appPct: appCpuPct,
        load1m: round2(load1m),
        cores: perCorePct,
        threadCount: appThreadsCount,
        rnDetected,
        rnJsThreadPct,
      },
      memory: {
        sysTotalMB: sysMemTotalMB,
        sysUsedMB: sysMemUsedMB,
        sysAvailMB: sysMemAvailMB,
        sysCachedMB: sysMemCachedMB,
        appPssMB: mem ? round1(mem.totalPssKB / 1024) : 0,
        appRssMB: mem ? round1(mem.totalRssKB / 1024) : 0,
        javaMB: mem ? round1(mem.javaHeapKB / 1024) : 0,
        nativeMB: mem ? round1(mem.nativeHeapKB / 1024) : 0,
        graphicsMB: mem ? round1(mem.graphicsKB / 1024) : 0,
        codeMB: mem ? round1(mem.codeKB / 1024) : 0,
        stackMB: mem ? round1(mem.stackKB / 1024) : 0,
        otherMB: mem ? round1((mem.privateOtherKB + mem.systemKB) / 1024) : 0,
        views: mem?.views ?? 0,
        activities: mem?.activities ?? 0,
        webViews: mem?.webViews ?? 0,
        binders: (mem?.localBinders ?? 0) + (mem?.proxyBinders ?? 0),
      },
      graphics: {
        fps: gfx?.fps ?? 0,
        avgFrameMs: gfx?.avgFrameMs ?? 0,
        jankyPct: gfx?.jankyPct ?? 0,
        jankyFrames: gfx?.jankyFrames ?? 0,
        totalFrames: gfx?.totalFrames ?? 0,
        p50: gfx?.p50 ?? 0,
        p90: gfx?.p90 ?? 0,
        p95: gfx?.p95 ?? 0,
        p99: gfx?.p99 ?? 0,
        gpuP50: gfx?.gpuP50 ?? 0,
        gpuP90: gfx?.gpuP90 ?? 0,
        gpuBusyPct,
        pipeline: gfx?.pipeline || "",
        causes: gfx?.causes || null,
      },
      network: {
        rxKBps: netRxKBps,
        txKBps: netTxKBps,
      },
      storage: this.latestStorage || { totalGB: 0, usedGB: 0, availGB: 0, usedPct: 0, writeKBps: 0, writeLatencyMs: 0 },
      battery: bat,
      thermal: {
        statusCode: thermal.statusCode,
        statusLabel: thermal.statusLabel,
        primaryTempC,
        temps: thermal.temps,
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

    // 1. Jank burst
    if (sample.graphics.totalFrames >= 15 && (sample.graphics.jankyPct >= 15 || sample.graphics.p95 >= 28)) {
      const c = sample.graphics.causes || {};
      const topCause =
        c.slowUiThread >= c.slowIssueDraw && c.slowUiThread > 0
          ? `Slow UI thread (${c.slowUiThread})`
          : c.slowBitmapUploads > 0
          ? `Slow bitmap uploads (${c.slowBitmapUploads})`
          : c.slowIssueDraw > 0
          ? `Slow draw commands (${c.slowIssueDraw})`
          : c.missedVsync > 0
          ? `Missed VSync (${c.missedVsync})`
          : "Frame budget exceeded";
      alerts.push({
        code: "jank_burst",
        severity: sample.graphics.jankyPct >= 30 || sample.graphics.p95 >= 50 ? "error" : "warn",
        title: `Frame Jank (${sample.graphics.jankyPct}% · P95 ${sample.graphics.p95}ms)`,
        detail: `${topCause} on ${sample.packageName || "device"}.`,
        ts: now,
      });
    }

    // 2. React Native JS thread saturation
    if (sample.cpu.rnJsThreadPct >= 65) {
      alerts.push({
        code: "rn_js_saturated",
        severity: sample.cpu.rnJsThreadPct >= 85 ? "error" : "warn",
        title: `React Native JS Thread Hot (${sample.cpu.rnJsThreadPct}%)`,
        detail: `mqt_js / Hermes thread is heavily loaded — likely JS re-render loop, JSON parse, or unoptimized bridge call.`,
        ts: now,
      });
    }

    // 3. Memory creep over last 20 samples
    if (this.samples.length >= 20 && sample.memory.appPssMB > 0) {
      const older = this.samples[this.samples.length - 20];
      if (older.packageName === sample.packageName && older.memory.appPssMB > 0) {
        const deltaMB = round1(sample.memory.appPssMB - older.memory.appPssMB);
        if (deltaMB >= 25) {
          alerts.push({
            code: "memory_creep",
            severity: deltaMB >= 60 ? "error" : "warn",
            title: `Memory Creep (+${deltaMB} MB in 20s)`,
            detail: `${sample.packageName} PSS rose ${older.memory.appPssMB} → ${sample.memory.appPssMB} MB. Take two Heap Snapshots (A → B) to isolate the leak.`,
            ts: now,
          });
        }
      }
    }

    // 4. Retained Activities / Views warning
    if (sample.memory.activities >= 5 || sample.memory.views >= 700) {
      alerts.push({
        code: "activity_view_leak",
        severity: sample.memory.activities >= 8 ? "error" : "warn",
        title: `High Live Objects (${sample.memory.activities} Activities · ${sample.memory.views} Views)`,
        detail: `Possible retained Activity or unrecycled View hierarchy in ${sample.packageName || "app"}.`,
        ts: now,
      });
    }

    // 5. CPU saturation
    if (sample.cpu.appPct >= 80 || sample.cpu.totalPct >= 92) {
      alerts.push({
        code: "cpu_high",
        severity: "warn",
        title: `High CPU Load (App ${sample.cpu.appPct}% · Sys ${sample.cpu.totalPct}%)`,
        detail: `Run a 5–10s CPU Flame Graph (Simpleperf) to pinpoint hot functions.`,
        ts: now,
      });
    }

    // 6. Thermal throttling / high power draw (especially valuable on USB real devices!)
    if (sample.thermal.statusCode >= 2 || (sample.thermal.primaryTempC && sample.thermal.primaryTempC >= 42)) {
      alerts.push({
        code: "thermal_high",
        severity: sample.thermal.statusCode >= 3 || (sample.thermal.primaryTempC || 0) >= 46 ? "error" : "warn",
        title: `Thermal ${sample.thermal.statusLabel}${sample.thermal.primaryTempC ? ` (${sample.thermal.primaryTempC}°C)` : ""}`,
        detail: `Device may throttle CPU/GPU clocks and drop frame rate.`,
        ts: now,
      });
    }
    if (sample.battery.currentMa && sample.battery.currentMa >= 900) {
      alerts.push({
        code: "power_high",
        severity: "warn",
        title: `High Power Draw (${sample.battery.currentMa} mA${sample.battery.powerMw ? ` · ${(sample.battery.powerMw / 1000).toFixed(2)}W` : ""})`,
        detail: `Sustained current draw on USB/battery device.`,
        ts: now,
      });
    }

    // Record major spikes onto Event Timeline (throttled to 1 per code per 10s)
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
      serial: this.serial,
      targetPackage: this.targetPackage,
      resolvedPackage: this.resolvedPackage,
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
            }
          : null,
        system: this.systemRecording
          ? {
              id: this.systemRecording.id,
              preset: this.systemRecording.preset,
              startedAt: this.systemRecording.startedAt,
              durationSec: this.systemRecording.durationSec,
            }
          : null,
      },
      captures: this.captures.slice(0, 20),
    };
  }

  getSnapshotStatus() {
    return this.poll({ sinceSeq: 0 });
  }

  // ===========================================================================
  // Deep Capture 1: CPU Callstack & Flame Graph (Simpleperf / ART Method)
  // ===========================================================================
  async startCpuTrace(serial, { packageName, engine = "simpleperf", durationSec = 6 } = {}) {
    if (this.cpuRecording) {
      throw new Error("A CPU trace recording is already running.");
    }
    const dur = Math.max(2, Math.min(30, Number(durationSec) || 6));
    let pkg = packageName && packageName !== "__foreground__" && packageName !== "__system__" ? packageName : this.resolvedPackage;
    if (!pkg) {
      const { foregroundPackage } = await this.listProcesses(serial);
      pkg = foregroundPackage;
    }
    let pid = null;
    if (pkg) {
      try {
        const { stdout } = await this._adb(serial, ["shell", "pidof", pkg], { timeout: 3000 });
        pid = Number(stdout.trim().split(/\s+/)[0]) || null;
      } catch {}
    }
    if (!pid && !pkg) {
      throw new Error("No foreground app detected. Open an app on the Android device first.");
    }

    await fs.mkdir(this.dataDir, { recursive: true });
    const id = crypto.randomBytes(4).toString("hex");
    const remotePath = `/data/local/tmp/agy_cpu_${id}.data`;
    const localPath = path.join(this.dataDir, `android-cpu-${id}.${engine === "art" ? "trace" : "perf.data"}`);
    const adb = await this.android.resolveAdb();

    this.events.push({ ts: Date.now(), kind: "info", code: "cpu_trace", label: `CPU Trace (${engine}, ${dur}s)` });

    if (engine === "art") {
      if (!pkg) throw new Error("ART Method Trace requires an app package name.");
      const artRemote = `/data/local/tmp/agy_art_${id}.trace`;
      await this._adb(serial, ["shell", "am", "profile", "start", "--sampling", "1000", pkg, artRemote], {
        timeout: 8000,
      });
      this.cpuRecording = {
        id,
        serial,
        engine: "art",
        packageName: pkg,
        pid,
        remotePath: artRemote,
        localPath,
        startedAt: Date.now(),
        durationSec: dur,
        timer: setTimeout(() => {
          this.stopCpuTrace().catch(() => {});
        }, dur * 1000),
      };
      return { ok: true, recording: { id, engine: "art", durationSec: dur, packageName: pkg } };
    }

    // Simpleperf: try --app <pkg> first (works on non-root USB debuggable/profileable apps!), fallback to -p <pid>
    const args = ["-s", serial, "shell", "simpleperf", "record", "-f", "1000", "--call-graph", "dwarf", "--duration", String(dur), "-o", remotePath];
    if (pid) {
      args.push("-p", String(pid));
    } else if (pkg) {
      args.push("--app", pkg);
    }

    const proc = spawn(adb, args, { env: EXEC_ENV, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));

    const donePromise = new Promise((resolve) => {
      proc.on("close", (code) => resolve({ code, stderr }));
    });

    this.cpuRecording = {
      id,
      serial,
      engine: "simpleperf",
      packageName: pkg || `pid:${pid}`,
      pid,
      remotePath,
      localPath,
      startedAt: Date.now(),
      durationSec: dur,
      proc,
      donePromise,
    };

    // Auto-finalize when duration finishes
    donePromise.then(async ({ code, stderr: errOut }) => {
      if (this.cpuRecording?.id === id) {
        await this._finalizeSimpleperf(this.cpuRecording, code, errOut).catch(() => {});
      }
    });

    return { ok: true, recording: { id, engine: "simpleperf", durationSec: dur, packageName: pkg || `pid:${pid}` } };
  }

  async stopCpuTrace() {
    const rec = this.cpuRecording;
    if (!rec) return { ok: true, capture: null };

    if (rec.engine === "art") {
      if (rec.timer) clearTimeout(rec.timer);
      this.cpuRecording = null;
      await this._adb(rec.serial, ["shell", "am", "profile", "stop", rec.packageName], { timeout: 10000 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 400));
      await this._adb(rec.serial, ["pull", rec.remotePath, rec.localPath], { timeout: 15000 }).catch(() => {});
      await this._adb(rec.serial, ["shell", "rm", "-f", rec.remotePath], { timeout: 5000 }).catch(() => {});
      let sizeKB = 0;
      try {
        const st = await fs.stat(rec.localPath);
        sizeKB = round1(st.size / 1024);
      } catch {}
      const capture = {
        id: rec.id,
        kind: "cpu",
        engine: "art",
        ts: Date.now(),
        durationSec: round1((Date.now() - rec.startedAt) / 1000),
        packageName: rec.packageName,
        filePath: rec.localPath,
        sizeKB,
        note: "Saved ART sampling .trace (openable in Android Studio Profiler / Perfetto).",
        flameRoot: null,
        hotFunctions: [],
      };
      this.captures.unshift(capture);
      return { ok: true, capture };
    }

    // Simpleperf: signal INT so it flushes perf.data cleanly
    try {
      await this._adb(rec.serial, ["shell", "pkill", "-INT", "simpleperf"], { timeout: 4000 });
    } catch {}
    const res = await rec.donePromise;
    return this._finalizeSimpleperf(rec, res.code, res.stderr);
  }

  async _finalizeSimpleperf(rec, code, errOut) {
    if (this.cpuRecording?.id === rec.id) {
      this.cpuRecording = null;
    } else {
      return { ok: true, capture: this.captures.find((c) => c.id === rec.id) || null };
    }

    let reportText = "";
    let note = "";
    try {
      const { stdout } = await this._adb(
        rec.serial,
        ["shell", "simpleperf", "report", "-g", "--children", "--sort", "symbol", "--percent-limit", "0.3", "-i", rec.remotePath],
        { timeout: 15000 }
      );
      reportText = stdout;
      await this._adb(rec.serial, ["pull", rec.remotePath, rec.localPath], { timeout: 15000 }).catch(() => {});
      await this._adb(rec.serial, ["shell", "rm", "-f", rec.remotePath], { timeout: 5000 }).catch(() => {});
    } catch (e) {
      // Retry with --app on non-root real device if -p failed due to security policy
      if (rec.packageName && !rec.packageName.startsWith("pid:")) {
        try {
          const retryArgs = [
            "shell",
            "simpleperf",
            "record",
            "--app",
            rec.packageName,
            "-f",
            "1000",
            "--call-graph",
            "dwarf",
            "--duration",
            String(Math.min(5, rec.durationSec)),
            "-o",
            rec.remotePath,
          ];
          await this._adb(rec.serial, retryArgs, { timeout: 15000 });
          const { stdout } = await this._adb(
            rec.serial,
            ["shell", "simpleperf", "report", "-g", "--children", "--sort", "symbol", "--percent-limit", "0.3", "-i", rec.remotePath],
            { timeout: 15000 }
          );
          reportText = stdout;
          await this._adb(rec.serial, ["pull", rec.remotePath, rec.localPath], { timeout: 15000 }).catch(() => {});
          await this._adb(rec.serial, ["shell", "rm", "-f", rec.remotePath], { timeout: 5000 }).catch(() => {});
        } catch (e2) {
          note = `Simpleperf requires a debuggable/profileable build on non-root devices (${e2?.message || errOut || e?.message}).`;
        }
      } else {
        note = `Simpleperf failed (${errOut || e?.message || `exit ${code}`}).`;
      }
    }

    const parsed = parseSimpleperfReport(reportText, rec.packageName);
    const samplesM = reportText.match(/Samples:\s*(\d+)/);
    const capture = {
      id: rec.id,
      kind: "cpu",
      engine: "simpleperf",
      ts: Date.now(),
      durationSec: round1((Date.now() - rec.startedAt) / 1000),
      packageName: rec.packageName,
      sampleCount: samplesM ? Number(samplesM[1]) : 0,
      filePath: rec.localPath,
      flameRoot: parsed.flameRoot,
      hotFunctions: parsed.hotFunctions,
      note,
    };
    this.captures.unshift(capture);
    if (this.captures.length > 30) this.captures.pop();
    return { ok: true, capture };
  }

  // ===========================================================================
  // Deep Capture 2: Memory Snapshot + Pure-JS HPROF Dump + Force GC
  // ===========================================================================
  async forceGc(serial, packageName) {
    const pkg = packageName && packageName !== "__foreground__" ? packageName : this.resolvedPackage;
    if (!pkg) throw new Error("No target app selected.");
    const { stdout } = await this._adb(serial, ["shell", "pidof", pkg], { timeout: 3000 });
    const pid = Number(stdout.trim().split(/\s+/)[0]);
    if (!pid) throw new Error(`App ${pkg} is not running.`);
    // SIGUSR1 (10) triggers ART GC on Android (or trim-memory fallback)
    try {
      await this._adb(serial, ["shell", "kill", "-10", String(pid)], { timeout: 3000 });
    } catch {
      await this._adb(serial, ["shell", "am", "send-trim-memory", pkg, "RUNNING_LOW"], { timeout: 3000 }).catch(() => {});
    }
    this.events.push({ ts: Date.now(), kind: "info", code: "gc", label: `Force GC (${pkg})` });
    await this._runCompanionPoll().catch(() => {});
    return { ok: true, packageName: pkg, pid };
  }

  async takeMemorySnapshot(serial, { packageName, includeHeap = true } = {}) {
    let pkg = packageName && packageName !== "__foreground__" && packageName !== "__system__" ? packageName : this.resolvedPackage;
    if (!pkg) {
      const { foregroundPackage } = await this.listProcesses(serial);
      pkg = foregroundPackage;
    }
    if (!pkg) throw new Error("No foreground app detected to snapshot.");

    const { stdout: memOut } = await this._adb(serial, ["shell", "dumpsys", "meminfo", pkg], { timeout: 10000 });
    const meminfo = parseMeminfoOutput(memOut);

    const id = crypto.randomBytes(4).toString("hex");
    await fs.mkdir(this.dataDir, { recursive: true });
    const localHprof = path.join(this.dataDir, `android-heap-${id}.hprof`);
    const remoteHprof = `/data/local/tmp/agy_heap_${id}.hprof`;

    let hprof = null;
    let hprofNote = "";
    let filePath = null;

    if (includeHeap) {
      try {
        await this._adb(serial, ["shell", "am", "dumpheap", pkg, remoteHprof], { timeout: 20000 });
        // Wait for ART to finish writing the .hprof file
        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 350));
          const { stdout: sz1 } = await this._adb(serial, ["shell", "stat", "-c", "%s", remoteHprof], { timeout: 3000 }).catch(() => ({ stdout: "0" }));
          if (Number(sz1.trim()) > 1024) {
            await new Promise((r) => setTimeout(r, 350));
            const { stdout: sz2 } = await this._adb(serial, ["shell", "stat", "-c", "%s", remoteHprof], { timeout: 3000 }).catch(() => ({ stdout: "0" }));
            if (sz1.trim() === sz2.trim()) break;
          }
        }
        await this._adb(serial, ["pull", remoteHprof, localHprof], { timeout: 25000 });
        await this._adb(serial, ["shell", "rm", "-f", remoteHprof], { timeout: 5000 }).catch(() => {});
        hprof = await parseAndroidHprof(localHprof);
        filePath = localHprof;
      } catch (e) {
        await this._adb(serial, ["shell", "rm", "-f", remoteHprof], { timeout: 5000 }).catch(() => {});
        hprofNote = `Heap dump (.hprof) skipped — app may be non-debuggable (${e?.message || "restricted"}). Meminfo breakdown captured.`;
      }
    }

    const capture = {
      id,
      kind: "memory",
      ts: Date.now(),
      packageName: pkg,
      meminfo,
      hprof,
      filePath,
      note: hprofNote,
    };
    this.events.push({ ts: Date.now(), kind: "info", code: "mem_snap", label: `Heap Snapshot (${round1(meminfo.totalPssKB / 1024)} MB)` });
    this.captures.unshift(capture);
    if (this.captures.length > 30) this.captures.pop();
    return { ok: true, capture };
  }

  // ===========================================================================
  // Deep Capture 3: Perfetto System Trace (.perfetto-trace)
  // ===========================================================================
  async startSystemTrace(serial, { preset = "ui_jank", durationSec = 8, packageName } = {}) {
    if (this.systemRecording) {
      throw new Error("A Perfetto system trace is already recording.");
    }
    const dur = Math.max(3, Math.min(30, Number(durationSec) || 8));
    const pkg = packageName && packageName !== "__foreground__" && packageName !== "__system__" ? packageName : this.resolvedPackage;

    await fs.mkdir(this.dataDir, { recursive: true });
    const id = crypto.randomBytes(4).toString("hex");
    const remotePath = `/data/misc/perfetto-traces/agy_trace_${id}.perfetto-trace`;
    const localPath = path.join(this.dataDir, `android-${preset}-${id}.perfetto-trace`);

    const atraceCats =
      preset === "memory"
        ? ['"dalvik"', '"bionic"', '"am"', '"wm"']
        : preset === "full"
        ? ['"gfx"', '"input"', '"view"', '"wm"', '"am"', '"res"', '"dalvik"', '"binder_driver"', '"sched"', '"freq"', '"idle"', '"power"', '"memory"']
        : ['"gfx"', '"input"', '"view"', '"wm"', '"am"', '"res"', '"dalvik"', '"sched"', '"freq"'];

    const appLine = pkg ? `      atrace_apps: "${pkg}"` : '      atrace_apps: "*"';
    const pbtxt = `
buffers: { size_kb: 32768 fill_policy: RING_BUFFER }
buffers: { size_kb: 4096 fill_policy: RING_BUFFER }
data_sources: {
  config {
    name: "linux.ftrace"
    ftrace_config {
      ftrace_events: "sched/sched_switch"
      ftrace_events: "sched/sched_waking"
      ftrace_events: "power/cpu_frequency"
      ftrace_events: "power/cpu_idle"
      ${atraceCats.map((c) => `atrace_categories: ${c}`).join("\n      ")}
${appLine}
    }
  }
}
data_sources: {
  config {
    name: "linux.process_stats"
    target_buffer: 1
    process_stats_config { scan_all_processes_on_start: true proc_stats_poll_ms: 500 }
  }
}
data_sources: {
  config {
    name: "linux.sys_stats"
    target_buffer: 1
    sys_stats_config { meminfo_period_ms: 500 stat_period_ms: 500 }
  }
}
data_sources: {
  config {
    name: "android.surfaceflinger.frametimeline"
  }
}
duration_ms: ${dur * 1000}
`.trim();

    const adb = await this.android.resolveAdb();
    const proc = spawn(adb, ["-s", serial, "shell", "perfetto", "--txt", "-c", "-", "-o", remotePath], {
      env: EXEC_ENV,
      stdio: ["pipe", "pipe", "pipe"],
    });
    proc.stdin.end(pbtxt);

    let stderr = "";
    proc.stderr.on("data", (d) => (stderr += d.toString("utf8")));

    const startedAt = Date.now();
    const startSampleSeq = this.samples.length ? this.samples[this.samples.length - 1].seq : 0;

    const donePromise = new Promise((resolve) => {
      proc.on("close", (code) => resolve({ code, stderr }));
    });

    this.events.push({ ts: startedAt, kind: "info", code: "perfetto", label: `Perfetto Trace (${preset}, ${dur}s)` });

    this.systemRecording = {
      id,
      serial,
      preset,
      packageName: pkg,
      remotePath,
      localPath,
      startedAt,
      durationSec: dur,
      startSampleSeq,
      proc,
      donePromise,
    };

    donePromise.then(async ({ code, stderr: errOut }) => {
      if (this.systemRecording?.id === id) {
        await this._finalizePerfetto(this.systemRecording, code, errOut).catch(() => {});
      }
    });

    return { ok: true, recording: { id, preset, durationSec: dur, packageName: pkg } };
  }

  async stopSystemTrace() {
    const rec = this.systemRecording;
    if (!rec) return { ok: true, capture: null };
    try {
      await this._adb(rec.serial, ["shell", "pkill", "-INT", "perfetto"], { timeout: 4000 });
    } catch {}
    const res = await rec.donePromise;
    return this._finalizePerfetto(rec, res.code, res.stderr);
  }

  async _finalizePerfetto(rec, code, errOut) {
    if (this.systemRecording?.id === rec.id) {
      this.systemRecording = null;
    } else {
      return { ok: true, capture: this.captures.find((c) => c.id === rec.id) || null };
    }

    let sizeKB = 0;
    let note = "";
    try {
      await this._adb(rec.serial, ["pull", rec.remotePath, rec.localPath], { timeout: 25000 });
      await this._adb(rec.serial, ["shell", "rm", "-f", rec.remotePath], { timeout: 5000 }).catch(() => {});
      const st = await fs.stat(rec.localPath);
      sizeKB = round1(st.size / 1024);
    } catch (e) {
      note = `Failed to pull Perfetto trace (${errOut || e?.message || `exit ${code}`})`;
    }

    // Aggregate correlated metrics captured during the trace window
    const winSamples = this.samples.filter((s) => s.seq > rec.startSampleSeq);
    const avgCpu = winSamples.length
      ? round1(winSamples.reduce((a, s) => a + s.cpu.appPct, 0) / winSamples.length)
      : 0;
    const peakCpu = winSamples.length ? round1(Math.max(...winSamples.map((s) => s.cpu.appPct))) : 0;
    const peakMemMB = winSamples.length ? round1(Math.max(...winSamples.map((s) => s.memory.appPssMB))) : 0;
    const lastGfx = winSamples.length ? winSamples[winSamples.length - 1].graphics : this.latestGfxinfo;

    const capture = {
      id: rec.id,
      kind: "system",
      engine: "perfetto",
      preset: rec.preset,
      ts: Date.now(),
      durationSec: round1((Date.now() - rec.startedAt) / 1000),
      packageName: rec.packageName || "System",
      filePath: sizeKB > 0 ? rec.localPath : null,
      sizeKB,
      summary: {
        avgCpuPct: avgCpu,
        peakCpuPct: peakCpu,
        peakMemMB,
        fps: lastGfx?.fps ?? 0,
        jankyPct: lastGfx?.jankyPct ?? 0,
        p95Ms: lastGfx?.p95 ?? 0,
      },
      note,
    };
    this.captures.unshift(capture);
    if (this.captures.length > 30) this.captures.pop();
    return { ok: true, capture };
  }

  async openCaptureExternally(filePath, { reveal = false } = {}) {
    if (!filePath) throw new Error("Missing capture file path.");
    await fs.access(filePath);
    if (process.platform === "darwin") {
      if (reveal) {
        await execFileAsync("open", ["-R", filePath], { timeout: 5000 });
      } else {
        await execFileAsync("open", [filePath], { timeout: 5000 });
      }
      return { ok: true, filePath };
    }
    throw new Error("Opening external capture is only supported on macOS.");
  }

  deleteCapture(id) {
    const idx = this.captures.findIndex((c) => c.id === id);
    if (idx === -1) return { ok: false };
    const [removed] = this.captures.splice(idx, 1);
    if (removed?.filePath) {
      fs.unlink(removed.filePath).catch(() => {});
    }
    return { ok: true };
  }
}
