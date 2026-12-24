import uPlot from "uplot";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtMB(mb) {
  const n = Number(mb) || 0;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} GB`;
  return `${n.toFixed(n >= 100 ? 0 : 1)} MB`;
}

function fmtKB(kb) {
  const n = Number(kb) || 0;
  if (Math.abs(n) >= 1024) return `${(n / 1024).toFixed(2)} MB`;
  return `${Math.round(n)} KB`;
}

function fmtRate(kbps) {
  const n = Number(kbps) || 0;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} MB/s`;
  return `${n.toFixed(n >= 10 ? 0 : 1)} KB/s`;
}

function fmtTime(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function shortPkgName(pkg) {
  const s = String(pkg || "").trim();
  if (!s) return "";
  if (s.length <= 24) return s;
  const parts = s.split(".");
  if (parts.length >= 3) {
    return `${parts[0]}.${parts.slice(-2).join(".")}`;
  }
  return s;
}

const FLAME_COLORS = {
  app: { dark: "#3ddc84", light: "#16a34a" },
  "react-native": { dark: "#f59e0b", light: "#d97706" },
  framework: { dark: "#60a5fa", light: "#2563eb" },
  runtime: { dark: "#c084fc", light: "#7c3aed" },
  native: { dark: "#2dd4bf", light: "#0d9488" },
  system: { dark: "#64748b", light: "#64748b" },
  root: { dark: "#3f4a5c", light: "#94a3b8" },
};

function isLightTheme() {
  return document.documentElement.getAttribute("data-theme") === "light";
}

function themeColors(isAndroid = true) {
  const light = isLightTheme();
  return {
    light,
    grid: light ? "rgba(15, 23, 42, 0.06)" : "rgba(255, 255, 255, 0.055)",
    axis: light ? "#8b8f9c" : "#6c707a",
    cpuApp: isAndroid ? (light ? "#16a34a" : "#3ddc84") : light ? "#2563eb" : "#3b82f6",
    cpuAppFill: isAndroid
      ? light
        ? "rgba(22, 163, 74, 0.11)"
        : "rgba(61, 220, 132, 0.13)"
      : light
        ? "rgba(37, 99, 235, 0.11)"
        : "rgba(59, 130, 246, 0.14)",
    cpuSys: light ? "#8b8f9c" : "#8b909c",
    cpuRn: light ? "#d97706" : "#f59e0b",
    memJava: light ? "#2563eb" : "#60a5fa",
    memNative: light ? "#16a34a" : "#3ddc84",
    memGfx: light ? "#d97706" : "#fbbf24",
    memCode: light ? "#7c3aed" : "#c084fc",
    memOther: light ? "#64748b" : "#94a3b8",
    fpsLine: light ? "#0284c7" : "#38bdf8",
    fpsFill: light ? "rgba(2, 132, 199, 0.10)" : "rgba(56, 189, 248, 0.12)",
    p95Line: light ? "#dc2626" : "#f87171",
    netRx: light ? "#0d9488" : "#2dd4bf",
    netTx: light ? "#7c3aed" : "#a78bfa",
    diskLine: light ? "#d97706" : "#fbbf24",
    eventErr: "#ef4444",
    eventWarn: "#f59e0b",
    eventInfo: "#38bdf8",
  };
}

/**
 * Interactive high-DPI Canvas Flame Graph renderer (60fps zoom, search, hover).
 */
class FlameGraphView {
  constructor(canvasEl, tooltipEl) {
    this.canvas = canvasEl;
    this.tooltip = tooltipEl;
    this.root = null;
    this.zoomNode = null;
    this.search = "";
    this.rects = [];
    this.hovered = null;

    this.canvas.addEventListener("mousemove", (e) => this._onMove(e));
    this.canvas.addEventListener("mouseleave", () => this._hideTip());
    this.canvas.addEventListener("click", (e) => this._onClick(e));
  }

  setData(root) {
    this.root = root;
    this.zoomNode = root;
    this.render();
  }

  setSearch(q) {
    this.search = String(q || "").trim().toLowerCase();
    this.render();
  }

  resetZoom() {
    this.zoomNode = this.root;
    this.render();
  }

  render() {
    const canvas = this.canvas;
    const parent = canvas.parentElement;
    if (!parent) return;
    const w = Math.max(280, parent.clientWidth - 12 || 440);
    const root = this.zoomNode || this.root;
    this.rects = [];

    if (!root || (!root.children?.length && !root.value)) {
      canvas.width = w;
      canvas.height = 120;
      canvas.style.width = `${w}px`;
      canvas.style.height = "120px";
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, w, 120);
      ctx.fillStyle = isLightTheme() ? "#8b8f9c" : "#6c707a";
      ctx.font = '11.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
      ctx.textAlign = "center";
      ctx.fillText("No callstack samples yet — click Record CPU to capture a Flame Graph", w / 2, 64);
      return;
    }

    let maxDepth = 0;
    const walkDepth = (n, d) => {
      if (d > maxDepth) maxDepth = d;
      if (d >= 28) return;
      for (const c of n.children || []) walkDepth(c, d + 1);
    };
    walkDepth(root, 0);

    const rowH = 21;
    const padY = 8;
    const h = Math.max(96, (maxDepth + 1) * rowH + padY * 2);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const light = isLightTheme();
    const totalVal = Math.max(0.01, root.value || root.children.reduce((s, c) => s + (c.value || 0), 0));
    const q = this.search;

    const drawNode = (node, depth, x, width) => {
      if (width < 1.2 || depth > 28) return;
      const y = h - padY - (depth + 1) * rowH;
      const cat = FLAME_COLORS[node.category] || FLAME_COLORS.native;
      const matched = q && node.name.toLowerCase().includes(q);
      const dimmed = q && !matched;

      ctx.fillStyle = matched ? "#ec4899" : light ? cat.light : cat.dark;
      ctx.globalAlpha = dimmed ? 0.24 : this.hovered === node ? 1 : 0.86;
      const rx = Math.round(x);
      const rw = Math.max(1, Math.round(width) - 1);
      ctx.beginPath();
      ctx.roundRect(rx, y, rw, rowH - 2, 3);
      ctx.fill();

      ctx.globalAlpha = dimmed ? 0.45 : 1;
      if (rw >= 30) {
        const darkSlate = !light && !matched && (node.category === "root" || node.category === "system");
        ctx.fillStyle = light || darkSlate ? "#f8fafc" : "#0b0d10";
        ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif';
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const label = `${node.name} (${node.value.toFixed(1)}%)`;
        const maxChars = Math.max(3, Math.floor((rw - 8) / 5.8));
        const clipped = label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
        ctx.fillText(clipped, rx + 4, y + (rowH - 2) / 2);
      }
      ctx.globalAlpha = 1;

      this.rects.push({ x: rx, y, w: rw, h: rowH - 2, node });

      let cx = x;
      const kids = [...(node.children || [])].sort((a, b) => (b.value || 0) - (a.value || 0));
      for (const child of kids) {
        const cw = (Math.max(0, child.value || 0) / totalVal) * w;
        if (cw >= 1.2) {
          drawNode(child, depth + 1, cx, cw);
          cx += cw;
        }
      }
    };

    drawNode(root, 0, 0, w);
  }

  _hitTest(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    for (let i = this.rects.length - 1; i >= 0; i--) {
      const box = this.rects[i];
      if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
        return box.node;
      }
    }
    return null;
  }

  _onMove(e) {
    const hit = this._hitTest(e);
    if (hit !== this.hovered) {
      this.hovered = hit;
      this.canvas.style.cursor = hit ? "pointer" : "default";
      this.render();
    }
    if (!hit || !this.tooltip) {
      this._hideTip();
      return;
    }
    this.tooltip.innerHTML = `<div class="fg-tip-name">${esc(hit.name)}</div><div class="fg-tip-meta">Total <b>${hit.value.toFixed(1)}%</b> · Self <b>${(hit.self || 0).toFixed(1)}%</b> · <span class="fg-cat-dot cat-${esc(hit.category)}"></span>${esc(hit.category)}</div>`;
    this.tooltip.classList.remove("hidden");
    const pr = this.canvas.parentElement.getBoundingClientRect();
    const left = Math.min(pr.width - 240, Math.max(8, e.clientX - pr.left + 12));
    const top = Math.max(8, e.clientY - pr.top - 48);
    this.tooltip.style.left = `${Math.round(left)}px`;
    this.tooltip.style.top = `${Math.round(top)}px`;
  }

  _hideTip() {
    if (this.hovered) {
      this.hovered = null;
      this.render();
    }
    this.tooltip?.classList.add("hidden");
  }

  _onClick(e) {
    const hit = this._hitTest(e);
    if (hit) {
      this.zoomNode = hit === this.zoomNode ? this.root : hit;
      this.render();
    }
  }
}

const ANDROID_TRACE_PRESETS = [
  { value: "ui_jank", label: "Perfetto: UI & Frame Jank", shortLabel: "UI & Frame Jank", hint: "ftrace · FrameTimeline" },
  { value: "startup", label: "Perfetto: Cold Startup (TTID)", shortLabel: "Cold Startup", hint: "am · wm · binder · inflate" },
  { value: "full", label: "Perfetto: Full System + Power", shortLabel: "Full System + Power", hint: "CPU · GPU · Power" },
  { value: "memory", label: "Perfetto: Memory & ART", shortLabel: "Memory & ART", hint: "RSS · Heap · GC" },
];

function formatStepChip(step) {
  if (!step) return "";
  switch (step.type) {
    case "force_stop":
      return "force-stop";
    case "launch":
      return "launch";
    case "open_url":
      return `url ${String(step.url || "").slice(0, 18)}`;
    case "tap":
      if (step.text) return `tap "${step.text}"`;
      if (step.id) return `tap #${step.id}`;
      if (step.rx !== undefined) return `${step.holdMs ? "hold" : "tap"} (${Math.round(step.rx * 100)}%,${Math.round(step.ry * 100)}%)`;
      return `tap (${step.x},${step.y})`;
    case "swipe": {
      if (step.gesture) return `swipe ${step.gesture}`;
      if (step.startRy !== undefined && step.endRy !== undefined) {
        const dy = step.endRy - step.startRy;
        const dx = (step.endRx ?? 0.5) - (step.startRx ?? 0.5);
        const dir = Math.abs(dy) >= Math.abs(dx) ? (dy < 0 ? "↑" : "↓") : dx < 0 ? "←" : "→";
        return `swipe ${dir} ${step.durationMs || 240}ms`;
      }
      return `swipe ${step.durationMs || 240}ms`;
    }
    case "type":
      return step.text ? `type "${String(step.text).slice(0, 14)}"` : `key ${step.key || step.keycode}`;
    case "button":
      return `btn ${step.button}`;
    case "wait":
      return `wait ${step.ms >= 1000 ? `${(step.ms / 1000).toFixed(1)}s` : `${step.ms}ms`}`;
    case "force_gc":
      return "force-gc";
    case "repeat":
      return `repeat ×${step.count || 2}`;
    default:
      return step.type || "step";
  }
}

const IOS_TRACE_PRESETS = [
  { value: "Animation Hitches", label: "Animation Hitches", hint: "CoreAnimation" },
  { value: "SwiftUI", label: "SwiftUI", hint: "Body evals" },
  { value: "App Launch", label: "App Launch", hint: "dyld · init" },
  { value: "Allocations", label: "Allocations", hint: "Heap growth" },
  { value: "Leaks", label: "Leaks", hint: "Retain cycles" },
  { value: "Metal System Trace", label: "Metal System Trace", hint: "GPU pipeline" },
  { value: "System Trace", label: "System Trace", hint: "Sched · VM" },
];

export function createProfilerController({
  platform, // "android" | "ios"
  container,
  hudEl,
  createAgySelect,
  callProfiler,
  getCorrelatedEvents,
  onAttachToChat,
  onOpenExternalUrl,
  onLiveChange,
  onMacroRecordingChange,
  showToast,
}) {
  const isAndroid = platform === "android";
  const st = {
    open: false,
    live: false,
    hudPinned: false,
    subview: "monitor", // "monitor" | "cpu" | "memory" | "system"
    sysMode: "automation", // "automation" | "manual" (Android only)
    windowSec: 60,
    targetPackage: "__foreground__",
    resolvedPackage: null,
    resolvedPid: null,
    targetCapabilities: null,
    hardware: null,
    processes: [],
    samples: [],
    events: [],
    anomalies: [],
    captures: [],
    recordings: { cpu: null, system: null },
    latestSeq: 0,
    pollTimer: null,
    polling: false,
    selectedCpuCaptureId: null,
    selectedMemA: null,
    selectedMemB: null,
    cpuEngine: isAndroid ? "simpleperf" : "sample",
    cpuDuration: 6,
    sysPreset: isAndroid ? "ui_jank" : "Animation Hitches",
    sysDuration: 8,
    hwExpanded: false,
    lastProcSig: "",
    lastMemSig: "",
    // Perfetto Automation state (Android)
    autoScenarios: [],
    autoBaselines: {},
    autoRuns: [],
    autoActiveRun: null,
    autoTrigger: {
      enabled: false,
      jankPctThreshold: 20,
      p95MsThreshold: 40,
      rnJsPctThreshold: 80,
      durationSec: 5,
      cooldownSec: 45,
      triggerCount: 0,
    },
    selectedScenarioId: "cold_startup",
    autoIterations: 3,
    selectedAutoRunId: null,
    autoStepsExpanded: false,
    autoImportOpen: false,
    autoTriggerOpen: false,
    lastAutoScenarioSig: "",
    lastAutoRunCount: 0,
    // Live Macro Recorder state
    macroRecording: false,
    macroReviewing: false,
    macroSteps: [],
    macroLastStepAt: 0,
    macroName: "",
    macroPreset: "ui_jank",
  };

  // Build strict AGY Minimal Profiler DOM (matches Network / Logcat / Extended Controls / Settings)
  container.innerHTML = `
    <div class="prof-shell">
      <div class="prof-action-bar">
        <div class="prof-action-left">
          <button type="button" class="prof-live-btn" data-prof-act="toggle-live" data-tip="Start / Pause live hardware monitor">
            <span class="prof-live-dot"></span>
            <span data-prof-el="liveLabel">Live</span>
          </button>
          <div class="agy-select prof-select-sm grow" data-prof-el="procSelect" data-value="__foreground__"></div>
        </div>

        <div class="prof-action-right">
          <div class="prof-seg-track" role="group" aria-label="Time window">
            <button type="button" class="prof-seg-opt" data-prof-win="30">30s</button>
            <button type="button" class="prof-seg-opt active" data-prof-win="60">1m</button>
            <button type="button" class="prof-seg-opt" data-prof-win="300">5m</button>
          </div>
          <button type="button" class="prof-mini-btn neutral-toggle" data-prof-act="toggle-hud" data-tip="Pin live CPU · RAM · FPS HUD on topbar">HUD</button>
          <button type="button" class="prof-mini-btn" data-prof-act="attach" data-tip="Attach profiler telemetry & diagnostics to chat">Attach</button>
          <button type="button" class="prof-mini-btn" data-prof-act="clear" data-tip="Clear live chart history">Clear</button>
        </div>
      </div>

      <div class="prof-subtabs-wrap">
        <div class="prof-subtabs" role="tablist" aria-label="Profiler Views">
          <button type="button" class="prof-subtab active" data-prof-view="monitor" role="tab" aria-selected="true">Monitor</button>
          <button type="button" class="prof-subtab" data-prof-view="cpu" role="tab" aria-selected="false">CPU Trace</button>
          <button type="button" class="prof-subtab" data-prof-view="memory" role="tab" aria-selected="false">Memory</button>
          <button type="button" class="prof-subtab" data-prof-view="system" role="tab" aria-selected="false">${isAndroid ? "Perfetto" : "Instruments"}</button>
        </div>
      </div>

      <!-- SUBVIEW 1: LIVE HARDWARE & APP MONITOR -->
      <div class="prof-view" data-prof-panel="monitor">
        <div class="prof-alerts hidden" data-prof-el="alerts"></div>

        <div class="prof-kpi-grid" data-prof-el="kpiGrid">
          <div class="prof-kpi">
            <div class="prof-kpi-head"><span class="prof-kpi-label">CPU</span><span class="prof-kpi-tag hidden" data-prof-el="kpiRnBadge">RN JS</span></div>
            <div class="prof-kpi-val" data-prof-el="kpiCpu">—</div>
            <div class="prof-kpi-sub" data-prof-el="kpiCpuSub">Waiting…</div>
          </div>
          <div class="prof-kpi">
            <div class="prof-kpi-head"><span class="prof-kpi-label">${isAndroid ? "Memory" : "Footprint"}</span></div>
            <div class="prof-kpi-val" data-prof-el="kpiMem">—</div>
            <div class="prof-kpi-sub" data-prof-el="kpiMemSub">—</div>
          </div>
          <div class="prof-kpi">
            <div class="prof-kpi-head"><span class="prof-kpi-label">${isAndroid ? "Frame Rate" : "Graphics"}</span></div>
            <div class="prof-kpi-val" data-prof-el="kpiFps">—</div>
            <div class="prof-kpi-sub" data-prof-el="kpiFpsSub">—</div>
          </div>
          <div class="prof-kpi">
            <div class="prof-kpi-head"><span class="prof-kpi-label">Network</span></div>
            <div class="prof-kpi-val" data-prof-el="kpiNet">—</div>
            <div class="prof-kpi-sub" data-prof-el="kpiNetSub">—</div>
          </div>
          <div class="prof-kpi">
            <div class="prof-kpi-head"><span class="prof-kpi-label">${isAndroid ? "Battery" : "Energy"}</span></div>
            <div class="prof-kpi-val" data-prof-el="kpiBat">—</div>
            <div class="prof-kpi-sub" data-prof-el="kpiBatSub">—</div>
          </div>
          <div class="prof-kpi">
            <div class="prof-kpi-head"><span class="prof-kpi-label">${isAndroid ? "Storage" : "Disk I/O"}</span></div>
            <div class="prof-kpi-val" data-prof-el="kpiDisk">—</div>
            <div class="prof-kpi-sub" data-prof-el="kpiDiskSub">—</div>
          </div>
        </div>

        <div class="prof-charts" data-prof-el="chartsWrap">
          <div class="prof-chart-card" data-prof-card="cpu">
            <div class="prof-chart-head">
              <span class="prof-chart-title">CPU Utilization</span>
              <div class="prof-legend" data-prof-el="cpuLegend">
                <span class="prof-leg-item"><i class="prof-dot" data-prof-dot="cpuApp"></i>App</span>
                <span class="prof-leg-item"><i class="prof-dot" data-prof-dot="cpuSys"></i>System</span>
                <span class="prof-leg-item hidden" data-prof-el="legRn"><i class="prof-dot" data-prof-dot="cpuRn"></i>RN JS</span>
              </div>
              <div class="prof-chart-readout hidden" data-prof-readout="cpu"></div>
            </div>
            <div class="prof-chart-host" data-prof-chart="cpu"></div>
            <div class="prof-cores hidden" data-prof-el="coresBar"></div>
          </div>

          <div class="prof-chart-card" data-prof-card="mem">
            <div class="prof-chart-head">
              <span class="prof-chart-title">${isAndroid ? "Memory Breakdown" : "Memory Footprint"}</span>
              <div class="prof-legend" data-prof-el="memLegend"></div>
              <div class="prof-chart-readout hidden" data-prof-readout="mem"></div>
            </div>
            <div class="prof-chart-host" data-prof-chart="mem"></div>
          </div>

          <div class="prof-chart-card" data-prof-card="gfx">
            <div class="prof-chart-head">
              <span class="prof-chart-title">${isAndroid ? "Frame Time & FPS" : "Energy & Disk"}</span>
              <div class="prof-legend" data-prof-el="gfxLegend"></div>
              <div class="prof-chart-readout hidden" data-prof-readout="gfx"></div>
            </div>
            <div class="prof-chart-host" data-prof-chart="gfx"></div>
            <div class="prof-jank-strip hidden" data-prof-el="jankStrip"></div>
          </div>

          <div class="prof-chart-card" data-prof-card="net">
            <div class="prof-chart-head">
              <span class="prof-chart-title">Network I/O</span>
              <div class="prof-legend" data-prof-el="netLegend">
                <span class="prof-leg-item"><i class="prof-dot" data-prof-dot="netRx"></i>Down</span>
                <span class="prof-leg-item"><i class="prof-dot" data-prof-dot="netTx"></i>Up</span>
              </div>
              <div class="prof-chart-readout hidden" data-prof-readout="net"></div>
            </div>
            <div class="prof-chart-host" data-prof-chart="net"></div>
          </div>

          <div class="prof-chart-tip hidden" data-prof-el="chartTip" role="tooltip"></div>
        </div>

        <div class="prof-section">
          <div class="prof-section-head">
            <span>Active Threads <span class="prof-muted" data-prof-el="threadMeta"></span></span>
            <span class="prof-muted">Native &amp; RN</span>
          </div>
          <div class="prof-threads-list" data-prof-el="threadsList">
            <div class="prof-empty-sm">Start live monitoring with an active app to inspect live threads.</div>
          </div>
        </div>

        <div class="prof-section">
          <button type="button" class="prof-section-toggle" data-prof-act="toggle-hw" aria-expanded="false">
            <span class="prof-toggle-left">
              <svg class="prof-toggle-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4.5L9.5 8 6 11.5"/></svg>
              <span>Hardware Specs</span>
            </span>
            <span class="prof-muted" data-prof-el="hwSummary">Detecting…</span>
          </button>
          <div class="prof-hw-grid hidden" data-prof-el="hwGrid"></div>
        </div>
      </div>

      <!-- SUBVIEW 2: CPU CALLSTACK & FLAME GRAPH -->
      <div class="prof-view hidden" data-prof-panel="cpu">
        <div class="prof-rec-bar">
          <div class="prof-seg-track" data-prof-el="cpuEngineSeg">
            ${
              isAndroid
                ? `<button type="button" class="prof-seg-opt tonal active" data-cpu-eng="simpleperf">Simpleperf</button>
                   <button type="button" class="prof-seg-opt tonal" data-cpu-eng="art">ART Method</button>`
                : `<button type="button" class="prof-seg-opt tonal active" data-cpu-eng="sample">Sample (1kHz)</button>
                   <button type="button" class="prof-seg-opt tonal" data-cpu-eng="xctrace">Time Profiler</button>`
            }
          </div>
          <div class="prof-seg-track" data-prof-el="cpuDurSeg">
            <button type="button" class="prof-seg-opt" data-cpu-dur="4">4s</button>
            <button type="button" class="prof-seg-opt active" data-cpu-dur="6">6s</button>
            <button type="button" class="prof-seg-opt" data-cpu-dur="12">12s</button>
          </div>
          <button type="button" class="prof-primary-btn prof-ml-auto" data-prof-act="rec-cpu">
            <span class="prof-rec-dot"></span>
            <span data-prof-el="cpuRecLabel">Record CPU</span>
          </button>
        </div>

        <div class="prof-alerts hidden" data-prof-el="cpuCapNotice"></div>

        <div class="prof-flame-bar">
          <div class="prof-search-wrap">
            <svg class="prof-search-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7.2" cy="7.2" r="4.4"/><path d="M10.5 10.5L13.5 13.5"/></svg>
            <input type="text" class="prof-search-input" data-prof-el="flameSearch" placeholder="Highlight symbol (hermes, RCT, View…)" autocomplete="off" spellcheck="false" />
            <button type="button" class="prof-search-clear hidden" data-prof-act="flame-clear" aria-label="Clear search">×</button>
          </div>
          <button type="button" class="prof-mini-btn" data-prof-act="flame-reset">Reset</button>
          <button type="button" class="prof-mini-btn" data-prof-act="attach-cpu">Attach</button>
        </div>

        <div class="prof-flame-wrap">
          <div class="prof-flame-head">
            <span class="prof-chart-title">Callstack Flame Graph</span>
            <div class="prof-flame-legend">
              <span class="prof-leg-item"><i class="fg-cat-dot cat-app"></i>App</span>
              <span class="prof-leg-item"><i class="fg-cat-dot cat-react-native"></i>RN</span>
              <span class="prof-leg-item"><i class="fg-cat-dot cat-framework"></i>Framework</span>
              <span class="prof-leg-item"><i class="fg-cat-dot cat-runtime"></i>Runtime</span>
              <span class="prof-leg-item"><i class="fg-cat-dot cat-native"></i>Native</span>
              <span class="prof-leg-item"><i class="fg-cat-dot cat-system"></i>Sys</span>
            </div>
          </div>
          <div class="prof-flame-canvas-scroll">
            <canvas data-prof-el="flameCanvas"></canvas>
          </div>
          <div class="prof-fg-tip hidden" data-prof-el="flameTip"></div>
        </div>

        <div class="prof-section">
          <div class="prof-section-head">
            <span>Hot Functions</span>
            <span class="prof-muted" data-prof-el="cpuMeta">No capture selected</span>
          </div>
          <div class="prof-table-wrap" data-prof-el="hotTable">
            <div class="prof-empty-sm">Record a CPU trace to see top self-time &amp; total-time functions.</div>
          </div>
        </div>

        <div class="prof-section">
          <div class="prof-section-head"><span>Saved Captures</span></div>
          <div class="prof-cap-list" data-prof-el="cpuCapList"></div>
        </div>
      </div>

      <!-- SUBVIEW 3: MEMORY SNAPSHOT & LEAK DIFF -->
      <div class="prof-view hidden" data-prof-panel="memory">
        <div class="prof-rec-bar">
          <button type="button" class="prof-primary-btn" data-prof-act="mem-snap">Take Snapshot</button>
          <button type="button" class="prof-mini-btn" data-prof-act="force-gc">${isAndroid ? "Force GC" : "Memory Warning"}</button>
          <button type="button" class="prof-mini-btn" data-prof-act="attach-mem">Attach</button>
          <span class="prof-muted prof-ml-auto" data-prof-el="memSnapStatus"></span>
        </div>

        <div class="prof-alerts hidden" data-prof-el="memCapNotice"></div>

        <div class="prof-diff-bar hidden" data-prof-el="diffBar">
          <span class="prof-diff-lbl">Compare</span>
          <div class="agy-select prof-select-sm grow" data-prof-el="selMemA" data-value=""></div>
          <span class="prof-diff-arrow" aria-hidden="true">→</span>
          <div class="agy-select prof-select-sm grow" data-prof-el="selMemB" data-value=""></div>
        </div>

        <div class="prof-mem-bar-card" data-prof-el="memBarCard">
          <div class="prof-empty-sm">Take a Memory Snapshot to inspect Heap classes, VM regions, and Leaks. Take two snapshots to compare A → B growth.</div>
        </div>

        <div class="prof-alerts hidden" data-prof-el="memSuspects"></div>

        <div class="prof-section">
          <div class="prof-section-head">
            <span data-prof-el="memTableTitle">Top Classes / Allocations</span>
            <span class="prof-muted" data-prof-el="memTableMeta"></span>
          </div>
          <div class="prof-table-wrap" data-prof-el="memTable"></div>
        </div>
      </div>

      <!-- SUBVIEW 4: SYSTEM TRACE (PERFETTO AUTOMATION + MANUAL / XCODE INSTRUMENTS) -->
      <div class="prof-view hidden" data-prof-panel="system">
        ${
          isAndroid
            ? `
          <div class="prof-auto-modebar">
            <div class="prof-seg-track" role="tablist" aria-label="Perfetto Mode">
              <button type="button" class="prof-seg-opt tonal active" data-sys-mode="automation">Automation</button>
              <button type="button" class="prof-seg-opt tonal" data-sys-mode="manual">Manual Trace</button>
            </div>
            <button type="button" class="prof-mini-btn prof-ml-auto" data-prof-act="toggle-trigger-panel" data-prof-el="autoTrigPill" data-tip="Configure automatic Perfetto flight recorder on live Jank/Stall spikes">
              <span class="prof-trig-dot" data-prof-el="autoTrigDot"></span>
              <span data-prof-el="autoTrigLabel">Auto-Trigger: Off</span>
            </button>
          </div>

          <div class="prof-auto-config hidden" data-prof-el="autoTrigPanel">
            <div class="prof-auto-config-head">
              <strong>Anomaly Auto-Trigger (Flight Recorder)</strong>
              <button type="button" class="prof-mini-btn tonal" data-prof-act="auto-trig-toggle" data-prof-el="autoTrigToggleBtn">Enable</button>
            </div>
            <p class="prof-auto-desc">Automatically captures a Perfetto trace + PerfettoSQL analysis when live monitoring detects severe frame jank, P95 latency spikes, or RN JS stalls.</p>
            <div class="prof-auto-fields">
              <label class="prof-auto-field"><span>Jank ≥ %</span><input type="number" min="3" max="95" data-prof-el="trigJank" value="20" /></label>
              <label class="prof-auto-field"><span>P95 ≥ ms</span><input type="number" min="16" max="250" data-prof-el="trigP95" value="40" /></label>
              <label class="prof-auto-field"><span>RN JS ≥ %</span><input type="number" min="30" max="100" data-prof-el="trigRn" value="80" /></label>
              <label class="prof-auto-field"><span>Dur (s)</span><input type="number" min="3" max="15" data-prof-el="trigDur" value="5" /></label>
              <label class="prof-auto-field"><span>Cool (s)</span><input type="number" min="15" max="600" data-prof-el="trigCool" value="45" /></label>
            </div>
            <div class="prof-auto-config-foot">
              <span class="prof-muted" data-prof-el="autoTrigMeta"></span>
              <button type="button" class="prof-mini-btn tonal" data-prof-act="auto-trig-save">Save Thresholds</button>
            </div>
          </div>

          <!-- ANDROID AUTOMATION PANE -->
          <div class="prof-auto-pane" data-prof-el="autoPane">
            <div class="prof-rec-bar">
              <div class="agy-select prof-select-sm grow" data-prof-el="autoScenarioSel" data-value="cold_startup"></div>
              <div class="prof-seg-track" data-prof-el="autoIterSeg" role="group" aria-label="Iterations">
                <button type="button" class="prof-seg-opt" data-auto-iter="1">1×</button>
                <button type="button" class="prof-seg-opt active" data-auto-iter="3">3×</button>
                <button type="button" class="prof-seg-opt" data-auto-iter="5">5×</button>
              </div>
              <button type="button" class="prof-primary-btn" data-prof-act="auto-run" data-prof-el="autoRunBtn">
                <span class="prof-rec-dot hidden" data-prof-el="autoRunDot"></span>
                <span data-prof-el="autoRunLabel">Run</span>
              </button>
            </div>

            <div class="prof-auto-tools">
              <button type="button" class="prof-mini-btn" data-prof-act="macro-toggle" data-prof-el="macroBtn" data-tip="Record live touches, swipes, keys & buttons on screen as a repeatable benchmark flow">
                <span class="prof-rec-dot"></span>
                <span data-prof-el="macroBtnLabel">Record Flow</span>
              </button>
              <button type="button" class="prof-mini-btn" data-prof-act="auto-steps-toggle" data-prof-el="autoStepsBtn">Steps</button>
              <button type="button" class="prof-mini-btn" data-prof-act="auto-import-toggle" data-prof-el="autoImportBtn">Import JSON</button>
              <button type="button" class="prof-mini-btn" data-prof-act="auto-export">Export JSON</button>
              <button type="button" class="prof-mini-btn danger hidden prof-ml-auto" data-prof-act="auto-del-scenario" data-prof-el="autoDelScenarioBtn">Delete Flow</button>
            </div>

            <!-- Live Macro Recorder Studio -->
            <div class="prof-auto-macro hidden" data-prof-el="macroBox">
              <div class="prof-auto-macro-head">
                <span class="prof-macro-status" data-prof-el="macroStatus">Recording live interactions…</span>
                <div class="prof-cap-actions">
                  <button type="button" class="prof-mini-btn" data-prof-act="macro-undo">Undo</button>
                  <button type="button" class="prof-mini-btn danger" data-prof-act="macro-discard">Discard</button>
                </div>
              </div>
              <div class="prof-macro-chips" data-prof-el="macroChips">
                <span class="prof-muted">Interact with the Android screen (tap, swipe, buttons, text) to capture steps.</span>
              </div>
              <div class="prof-macro-save">
                <input type="text" class="prof-search-input prof-macro-input" data-prof-el="macroNameInput" placeholder="Flow name (e.g. Checkout Scroll)…" autocomplete="off" spellcheck="false" />
                <div class="prof-seg-track" data-prof-el="macroPresetSeg">
                  <button type="button" class="prof-seg-opt active" data-macro-preset="ui_jank">UI Jank</button>
                  <button type="button" class="prof-seg-opt" data-macro-preset="startup">Startup</button>
                  <button type="button" class="prof-seg-opt" data-macro-preset="full">Full</button>
                </div>
                <button type="button" class="prof-primary-btn" data-prof-act="macro-save">Save Flow</button>
              </div>
            </div>

            <!-- Collapsible Scenario Steps Preview -->
            <div class="prof-auto-steps hidden" data-prof-el="autoStepsBox"></div>

            <!-- Collapsible Import Scenario JSON -->
            <div class="prof-auto-import hidden" data-prof-el="autoImportBox">
              <div class="prof-auto-config-head">
                <strong>Import Scenario JSON (Schema v1)</strong>
                <button type="button" class="prof-mini-btn" data-prof-act="auto-import-toggle">Close</button>
              </div>
              <textarea class="prof-json-area" data-prof-el="autoImportText" rows="5" spellcheck="false" placeholder='{"schemaVersion":1,"name":"Feed Scroll","tracePreset":"ui_jank","steps":[{"type":"swipe","startRx":0.5,"startRy":0.78,"endRx":0.5,"endRy":0.22,"durationMs":220},{"type":"wait","ms":500}],"budgets":{"maxP95Ms":16.6,"maxJankPct":5}}'></textarea>
              <div class="prof-auto-config-foot">
                <span class="prof-muted">Supports tap, swipe, type, button, launch, force_stop, open_url, wait, repeat</span>
                <button type="button" class="prof-primary-btn" data-prof-act="auto-import-save">Save &amp; Select</button>
              </div>
            </div>

            <!-- Active Automation Execution Progress -->
            <div class="prof-auto-progress hidden" data-prof-el="autoProgress">
              <div class="prof-auto-prog-top">
                <span class="prof-auto-prog-phase" data-prof-el="autoProgPhase">Starting…</span>
                <span class="prof-muted" data-prof-el="autoProgTime">0s</span>
              </div>
              <div class="prof-auto-prog-track"><div class="prof-auto-prog-fill" data-prof-el="autoProgFill"></div></div>
            </div>

            <!-- Diagnostic Report Card for Selected Automation Run -->
            <div class="prof-auto-report" data-prof-el="autoReport">
              <div class="prof-empty-sm">Select a benchmark preset (e.g. <b>Cold Startup</b> or <b>Scroll Jank</b>) and click <b>Run</b> to capture Perfetto traces, run PerfettoSQL diagnostics, and compare Before vs After baselines.</div>
            </div>

            <!-- Saved Automation Runs History -->
            <div class="prof-section">
              <div class="prof-section-head">
                <span>Benchmark History</span>
                <span class="prof-muted" data-prof-el="autoRunsMeta">0 runs</span>
              </div>
              <div class="prof-cap-list" data-prof-el="autoRunList">
                <div class="prof-empty-sm">No automated benchmark runs yet.</div>
              </div>
            </div>
          </div>

          <!-- ANDROID MANUAL PERFETTO PANE -->
          <div class="prof-manual-pane hidden" data-prof-el="manualPane">
            <div class="prof-rec-bar">
              <div class="agy-select prof-select-sm grow" data-prof-el="sysPresetSel" data-value="${esc(st.sysPreset)}"></div>
              <div class="prof-seg-track" data-prof-el="sysDurSeg">
                <button type="button" class="prof-seg-opt" data-sys-dur="5">5s</button>
                <button type="button" class="prof-seg-opt active" data-sys-dur="8">8s</button>
                <button type="button" class="prof-seg-opt" data-sys-dur="15">15s</button>
              </div>
              <button type="button" class="prof-primary-btn" data-prof-act="rec-sys">
                <span class="prof-rec-dot"></span>
                <span data-prof-el="sysRecLabel">Record</span>
              </button>
            </div>

            <div class="prof-sys-hint">
              Records native <code>.perfetto-trace</code> and runs <b>PerfettoSQL TraceProcessor</b> automatically after pull. Open in <b>ui.perfetto.dev</b> or attach diagnostics to Chat.
            </div>

            <div class="prof-cap-list cards" data-prof-el="sysCapList">
              <div class="prof-empty-sm">No manual Perfetto traces recorded yet.</div>
            </div>
          </div>
            `
            : `
        <div class="prof-rec-bar">
          <div class="agy-select prof-select-sm grow" data-prof-el="sysPresetSel" data-value="${esc(st.sysPreset)}"></div>
          <div class="prof-seg-track" data-prof-el="sysDurSeg">
            <button type="button" class="prof-seg-opt" data-sys-dur="5">5s</button>
            <button type="button" class="prof-seg-opt active" data-sys-dur="8">8s</button>
            <button type="button" class="prof-seg-opt" data-sys-dur="15">15s</button>
          </div>
          <button type="button" class="prof-primary-btn" data-prof-act="rec-sys">
            <span class="prof-rec-dot"></span>
            <span data-prof-el="sysRecLabel">Record</span>
          </button>
        </div>

        <div class="prof-sys-hint">
          Records native Xcode Instruments <code>.trace</code> bundles via <code>xcrun xctrace</code>. Inspect schemas inline, open 1-click in <b>Xcode Instruments</b>, or attach summary to Chat.
        </div>

        <div class="prof-cap-list cards" data-prof-el="sysCapList">
          <div class="prof-empty-sm">No system traces recorded yet.</div>
        </div>
            `
        }
      </div>
    </div>
  `;

  const q = (sel) => container.querySelector(sel);
  const el = {
    liveBtn: q('[data-prof-act="toggle-live"]'),
    liveLabel: q('[data-prof-el="liveLabel"]'),
    procSelectMount: q('[data-prof-el="procSelect"]'),
    hudBtn: q('[data-prof-act="toggle-hud"]'),
    alerts: q('[data-prof-el="alerts"]'),
    kpiRnBadge: q('[data-prof-el="kpiRnBadge"]'),
    kpiCpu: q('[data-prof-el="kpiCpu"]'),
    kpiCpuSub: q('[data-prof-el="kpiCpuSub"]'),
    kpiMem: q('[data-prof-el="kpiMem"]'),
    kpiMemSub: q('[data-prof-el="kpiMemSub"]'),
    kpiFps: q('[data-prof-el="kpiFps"]'),
    kpiFpsSub: q('[data-prof-el="kpiFpsSub"]'),
    kpiNet: q('[data-prof-el="kpiNet"]'),
    kpiNetSub: q('[data-prof-el="kpiNetSub"]'),
    kpiBat: q('[data-prof-el="kpiBat"]'),
    kpiBatSub: q('[data-prof-el="kpiBatSub"]'),
    kpiDisk: q('[data-prof-el="kpiDisk"]'),
    kpiDiskSub: q('[data-prof-el="kpiDiskSub"]'),
    chartsWrap: q('[data-prof-el="chartsWrap"]'),
    chartTip: q('[data-prof-el="chartTip"]'),
    cpuLegend: q('[data-prof-el="cpuLegend"]'),
    legRn: q('[data-prof-el="legRn"]'),
    memLegend: q('[data-prof-el="memLegend"]'),
    gfxLegend: q('[data-prof-el="gfxLegend"]'),
    netLegend: q('[data-prof-el="netLegend"]'),
    readoutCpu: q('[data-prof-readout="cpu"]'),
    readoutMem: q('[data-prof-readout="mem"]'),
    readoutGfx: q('[data-prof-readout="gfx"]'),
    readoutNet: q('[data-prof-readout="net"]'),
    cardCpu: q('[data-prof-card="cpu"]'),
    cardMem: q('[data-prof-card="mem"]'),
    cardGfx: q('[data-prof-card="gfx"]'),
    cardNet: q('[data-prof-card="net"]'),
    coresBar: q('[data-prof-el="coresBar"]'),
    jankStrip: q('[data-prof-el="jankStrip"]'),
    threadsList: q('[data-prof-el="threadsList"]'),
    threadMeta: q('[data-prof-el="threadMeta"]'),
    hwSummary: q('[data-prof-el="hwSummary"]'),
    hwGrid: q('[data-prof-el="hwGrid"]'),
    hwToggle: q('[data-prof-act="toggle-hw"]'),
    chartCpu: q('[data-prof-chart="cpu"]'),
    chartMem: q('[data-prof-chart="mem"]'),
    chartGfx: q('[data-prof-chart="gfx"]'),
    chartNet: q('[data-prof-chart="net"]'),
    cpuRecBtn: q('[data-prof-act="rec-cpu"]'),
    cpuRecLabel: q('[data-prof-el="cpuRecLabel"]'),
    cpuCapNotice: q('[data-prof-el="cpuCapNotice"]'),
    flameCanvas: q('[data-prof-el="flameCanvas"]'),
    flameTip: q('[data-prof-el="flameTip"]'),
    flameSearch: q('[data-prof-el="flameSearch"]'),
    flameClear: q('[data-prof-act="flame-clear"]'),
    cpuMeta: q('[data-prof-el="cpuMeta"]'),
    hotTable: q('[data-prof-el="hotTable"]'),
    cpuCapList: q('[data-prof-el="cpuCapList"]'),
    memSnapBtn: q('[data-prof-act="mem-snap"]'),
    memSnapStatus: q('[data-prof-el="memSnapStatus"]'),
    memCapNotice: q('[data-prof-el="memCapNotice"]'),
    diffBar: q('[data-prof-el="diffBar"]'),
    selMemAMount: q('[data-prof-el="selMemA"]'),
    selMemBMount: q('[data-prof-el="selMemB"]'),
    memBarCard: q('[data-prof-el="memBarCard"]'),
    memSuspects: q('[data-prof-el="memSuspects"]'),
    memTableTitle: q('[data-prof-el="memTableTitle"]'),
    memTableMeta: q('[data-prof-el="memTableMeta"]'),
    memTable: q('[data-prof-el="memTable"]'),
    sysPresetMount: q('[data-prof-el="sysPresetSel"]'),
    sysRecBtn: q('[data-prof-act="rec-sys"]'),
    sysRecLabel: q('[data-prof-el="sysRecLabel"]'),
    sysCapList: q('[data-prof-el="sysCapList"]'),
    // Android Perfetto Automation elements (null on iOS)
    autoPane: q('[data-prof-el="autoPane"]'),
    manualPane: q('[data-prof-el="manualPane"]'),
    autoScenarioMount: q('[data-prof-el="autoScenarioSel"]'),
    autoRunBtn: q('[data-prof-el="autoRunBtn"]'),
    autoRunDot: q('[data-prof-el="autoRunDot"]'),
    autoRunLabel: q('[data-prof-el="autoRunLabel"]'),
    autoDelScenarioBtn: q('[data-prof-el="autoDelScenarioBtn"]'),
    autoStepsBtn: q('[data-prof-el="autoStepsBtn"]'),
    autoStepsBox: q('[data-prof-el="autoStepsBox"]'),
    autoImportBtn: q('[data-prof-el="autoImportBtn"]'),
    autoImportBox: q('[data-prof-el="autoImportBox"]'),
    autoImportText: q('[data-prof-el="autoImportText"]'),
    autoProgress: q('[data-prof-el="autoProgress"]'),
    autoProgPhase: q('[data-prof-el="autoProgPhase"]'),
    autoProgTime: q('[data-prof-el="autoProgTime"]'),
    autoProgFill: q('[data-prof-el="autoProgFill"]'),
    autoReport: q('[data-prof-el="autoReport"]'),
    autoRunsMeta: q('[data-prof-el="autoRunsMeta"]'),
    autoRunList: q('[data-prof-el="autoRunList"]'),
    autoTrigPill: q('[data-prof-el="autoTrigPill"]'),
    autoTrigDot: q('[data-prof-el="autoTrigDot"]'),
    autoTrigLabel: q('[data-prof-el="autoTrigLabel"]'),
    autoTrigPanel: q('[data-prof-el="autoTrigPanel"]'),
    autoTrigToggleBtn: q('[data-prof-el="autoTrigToggleBtn"]'),
    autoTrigMeta: q('[data-prof-el="autoTrigMeta"]'),
    trigJank: q('[data-prof-el="trigJank"]'),
    trigP95: q('[data-prof-el="trigP95"]'),
    trigRn: q('[data-prof-el="trigRn"]'),
    trigDur: q('[data-prof-el="trigDur"]'),
    trigCool: q('[data-prof-el="trigCool"]'),
    macroBtn: q('[data-prof-el="macroBtn"]'),
    macroBtnLabel: q('[data-prof-el="macroBtnLabel"]'),
    macroBox: q('[data-prof-el="macroBox"]'),
    macroStatus: q('[data-prof-el="macroStatus"]'),
    macroChips: q('[data-prof-el="macroChips"]'),
    macroNameInput: q('[data-prof-el="macroNameInput"]'),
  };

  // Mount standard AGY Minimal Custom Selects (zero native <select> elements)
  const makeSelect = (opts) => {
    if (typeof createAgySelect === "function") return createAgySelect(opts);
    // Safe fallback if controller ever instantiated standalone
    return {
      getValue: () => opts.value,
      setValue: () => {},
      setOptions: () => {},
    };
  };

  const buildProcessOptions = () => {
    const fgProc = st.processes.find(
      (p) => p.isForeground || (st.resolvedPackage && p.packageName === st.resolvedPackage) || (st.resolvedPid && String(p.pid) === String(st.resolvedPid))
    );
    const fgLabel = fgProc?.displayName || shortPkgName(st.resolvedPackage);
    const opts = [
      { group: "Target" },
      {
        value: "__foreground__",
        label: "Auto (Foreground App)",
        shortLabel: fgLabel ? `Auto · ${fgLabel}` : "Auto (Foreground)",
        hint: st.resolvedPackage || "Active app",
        dot: "#22c55e",
      },
      {
        value: "__system__",
        label: "System (All Processes)",
        shortLabel: "System (All)",
        hint: isAndroid ? "Device-wide" : "All Sim procs",
        dot: "#8b909c",
      },
    ];
    if (st.processes.length) {
      opts.push({ group: "Running Processes" });
      for (const p of st.processes.slice(0, 24)) {
        const name = p.displayName || p.packageName;
        opts.push({
          value: String(p.packageName),
          label: name,
          shortLabel: shortPkgName(name),
          hint: `PID ${p.pid} · ${fmtMB(p.rssMB)}`,
          dot: p.isForeground ? "#22c55e" : p.isUserApp ? "#3b82f6" : "#6c707a",
        });
      }
    }
    return opts;
  };

  const procSelect = makeSelect({
    mountEl: el.procSelectMount,
    options: buildProcessOptions(),
    value: st.targetPackage,
    searchable: true,
    searchPlaceholder: "Filter processes or PID…",
    menuMaxWidth: 320,
    onChange: async (val) => {
      st.targetPackage = val;
      if (st.live) await startLive();
      else renderMonitor();
    },
  });

  const memSelectA = makeSelect({
    mountEl: el.selMemAMount,
    options: [{ value: "", label: "Single Snapshot" }],
    value: "",
    menuMaxWidth: 260,
    onChange: (val) => {
      st.selectedMemA = val;
      renderMemoryView();
    },
  });

  const memSelectB = makeSelect({
    mountEl: el.selMemBMount,
    options: [{ value: "", label: "Latest" }],
    value: "",
    menuMaxWidth: 260,
    onChange: (val) => {
      st.selectedMemB = val;
      renderMemoryView();
    },
  });

  const sysPresetSelect = makeSelect({
    mountEl: el.sysPresetMount,
    options: isAndroid ? ANDROID_TRACE_PRESETS : IOS_TRACE_PRESETS,
    value: st.sysPreset,
    menuMaxWidth: 280,
    onChange: (val) => {
      st.sysPreset = val;
    },
  });

  const buildScenarioOptions = () => {
    const builtins = st.autoScenarios.filter((s) => s.builtin);
    const customs = st.autoScenarios.filter((s) => !s.builtin);
    const toOpt = (sc) => {
      const hasBase = Boolean(st.autoBaselines[sc.id]);
      return {
        value: sc.id,
        label: sc.name,
        shortLabel: sc.name,
        hint: `${sc.tracePreset || "ui_jank"} · ${sc.defaultIterations || 1}×${hasBase ? " · ★ Base" : ""}`,
        dot: hasBase ? "#3ddc84" : sc.builtin ? "#60a5fa" : "#f59e0b",
      };
    };
    const opts = [];
    if (builtins.length) {
      opts.push({ group: "Built-in Benchmarks" });
      for (const s of builtins) opts.push(toOpt(s));
    }
    if (customs.length) {
      opts.push({ group: "Saved Flows" });
      for (const s of customs) opts.push(toOpt(s));
    }
    if (!opts.length) {
      opts.push({ value: "cold_startup", label: "Cold Startup (TTID)", hint: "startup · 3×" });
    }
    return opts;
  };

  const autoScenarioSelect =
    isAndroid && el.autoScenarioMount
      ? makeSelect({
          mountEl: el.autoScenarioMount,
          options: buildScenarioOptions(),
          value: st.selectedScenarioId,
          searchable: true,
          searchPlaceholder: "Search benchmarks or flows…",
          menuMaxWidth: 320,
          onChange: (val) => {
            st.selectedScenarioId = val;
            const sc = st.autoScenarios.find((s) => s.id === val);
            if (sc?.defaultIterations) {
              const allowed = [1, 3, 5];
              const nearest = allowed.reduce((a, b) => (Math.abs(b - sc.defaultIterations) < Math.abs(a - sc.defaultIterations) ? b : a), 1);
              st.autoIterations = nearest;
              container.querySelectorAll("[data-auto-iter]").forEach((b) => {
                b.classList.toggle("active", Number(b.dataset.autoIter) === st.autoIterations);
              });
            }
            renderAutomationView();
          },
        })
      : null;

  // Sync legend dots with exact plotted series colors for current theme
  function syncChartLegends(c) {
    const setDot = (key, color) => {
      const dot = container.querySelector(`[data-prof-dot="${key}"]`);
      if (dot) dot.style.background = color;
    };
    setDot("cpuApp", c.cpuApp);
    setDot("cpuSys", c.cpuSys);
    setDot("cpuRn", c.cpuRn);
    setDot("netRx", c.netRx);
    setDot("netTx", c.netTx);

    el.memLegend.innerHTML = isAndroid
      ? `<span class="prof-leg-item"><i class="prof-dot" style="background:${c.memNative}"></i>PSS</span>
         <span class="prof-leg-item"><i class="prof-dot" style="background:${c.memJava}"></i>Native</span>
         <span class="prof-leg-item"><i class="prof-dot" style="background:${c.memCode}"></i>Java</span>
         <span class="prof-leg-item"><i class="prof-dot" style="background:${c.memGfx}"></i>Gfx</span>`
      : `<span class="prof-leg-item"><i class="prof-dot" style="background:${c.cpuApp}"></i>Footprint</span>
         <span class="prof-leg-item"><i class="prof-dot" style="background:${c.cpuSys}"></i>RSS</span>`;

    el.gfxLegend.innerHTML = isAndroid
      ? `<span class="prof-leg-item"><i class="prof-dot" style="background:${c.fpsLine}"></i>FPS</span>
         <span class="prof-leg-item"><i class="prof-dot" style="background:${c.p95Line}"></i>P95 ms</span>`
      : `<span class="prof-leg-item"><i class="prof-dot" style="background:${c.cpuRn}"></i>Wake/s</span>
         <span class="prof-leg-item"><i class="prof-dot" style="background:${c.fpsLine}"></i>Disk KB/s</span>`;
  }
  syncChartLegends(themeColors(isAndroid));

  const flame = new FlameGraphView(el.flameCanvas, el.flameTip);

  // uPlot chart instances & synchronized hover state
  const charts = { cpu: null, mem: null, gfx: null, net: null };
  const syncKey = uPlot.sync(`agy-prof-${platform}`);
  let visSamples = [];
  let hoveredChartKey = null;
  let hoveredIdx = null;
  let lastCursorPos = null; // { left, top } preserved across 1Hz setData updates
  let isUpdatingData = false;

  const chartLegendEls = { cpu: el.cpuLegend, mem: el.memLegend, gfx: el.gfxLegend, net: el.netLegend };
  const chartReadoutEls = { cpu: el.readoutCpu, mem: el.readoutMem, gfx: el.readoutGfx, net: el.readoutNet };
  const chartHostEls = { cpu: el.chartCpu, mem: el.chartMem, gfx: el.chartGfx, net: el.chartNet };
  const chartCardEls = { cpu: el.cardCpu, mem: el.cardMem, gfx: el.cardGfx, net: el.cardNet };

  const allCorrelatedEvents = () => {
    const extra = typeof getCorrelatedEvents === "function" ? getCorrelatedEvents() || [] : [];
    return [...st.events, ...extra];
  };

  function clearChartHover() {
    hoveredChartKey = null;
    hoveredIdx = null;
    lastCursorPos = null;
    el.chartTip?.classList.add("hidden");
    for (const k of ["cpu", "mem", "gfx", "net"]) {
      chartLegendEls[k]?.classList.remove("hidden");
      chartReadoutEls[k]?.classList.add("hidden");
    }
  }

  for (const [key, hostEl] of Object.entries(chartHostEls)) {
    if (!hostEl) continue;
    hostEl.addEventListener("mouseenter", () => {
      hoveredChartKey = key;
    });
    hostEl.addEventListener("mousemove", () => {
      hoveredChartKey = key;
    });
    hostEl.addEventListener("mouseleave", () => {
      if (hoveredChartKey === key) clearChartHover();
    });
  }
  el.chartsWrap?.addEventListener("mouseleave", () => clearChartHover());

  function buildChartTooltipHtml(key, s, c) {
    const tsStr = fmtTime(s.ts);
    const ageSec = Math.max(0, Math.round((Date.now() - s.ts) / 1000));
    const ageTag = ageSec <= 1 ? "now" : `-${ageSec}s`;
    const rows = [];
    const metaLines = [];

    if (key === "cpu") {
      rows.push({ dot: c.cpuApp, label: "App CPU", val: `${(s.cpu?.appPct ?? 0).toFixed(1)}%` });
      rows.push({ dot: c.cpuSys, label: "System", val: `${(s.cpu?.totalPct ?? 0).toFixed(1)}%` });
      if (s.cpu?.rnDetected) {
        rows.push({ dot: c.cpuRn, label: "RN JS", val: `${(s.cpu?.rnJsThreadPct ?? 0).toFixed(1)}%` });
      }
      const parts = [];
      if (s.cpu?.threadCount) parts.push(`${s.cpu.threadCount} threads`);
      if (s.cpu?.load1m != null) parts.push(`load ${s.cpu.load1m}`);
      if (parts.length) metaLines.push(parts.join(" · "));

      const topThr = (s.threads || [])[0];
      if (topThr && topThr.cpuPct > 0) {
        metaLines.push(`Top: ${topThr.name} (${topThr.cpuPct.toFixed(1)}%)`);
      }
      const cores = s.cpu?.cores || [];
      if (cores.length) {
        const peak = cores.reduce((best, cur) => (cur.pct > best.pct ? cur : best), cores[0]);
        metaLines.push(
          `Peak ${peak.core.toUpperCase()} ${Math.round(peak.pct)}%${peak.mhz ? ` · ${(peak.mhz / 1000).toFixed(1)} GHz` : ""}`
        );
      }
    } else if (key === "mem") {
      const m = s.memory || {};
      if (isAndroid) {
        rows.push({ dot: c.memNative, label: "Total PSS", val: fmtMB(m.appPssMB || 0) });
        rows.push({ dot: c.memJava, label: "Native", val: fmtMB(m.nativeMB || 0) });
        rows.push({ dot: c.memCode, label: "Java", val: fmtMB(m.javaMB || 0) });
        rows.push({ dot: c.memGfx, label: "Graphics", val: fmtMB(m.graphicsMB || 0) });
        if (m.codeMB > 0) rows.push({ dot: c.memOther, label: "Code", val: fmtMB(m.codeMB) });
        if (m.sysTotalMB > 0) metaLines.push(`Sys ${fmtMB(m.sysUsedMB)} / ${fmtMB(m.sysTotalMB)}`);
        if (m.views || m.activities) {
          metaLines.push(`${m.views || 0} Views · ${m.activities || 0} Act${m.webViews ? ` · ${m.webViews} WebView` : ""}`);
        }
      } else {
        rows.push({ dot: c.cpuApp, label: "Footprint", val: fmtMB(m.appPssMB || 0) });
        rows.push({ dot: c.cpuSys, label: "RSS", val: fmtMB(m.appRssMB || 0) });
        if (m.sysTotalMB > 0) metaLines.push(`Host ${fmtMB(m.sysUsedMB)} / ${fmtMB(m.sysTotalMB)}`);
      }
    } else if (key === "gfx") {
      if (isAndroid) {
        const g = s.graphics || {};
        rows.push({ dot: c.fpsLine, label: "FPS", val: g.fps ? `${Math.round(g.fps)} fps` : "—" });
        rows.push({ dot: c.p95Line, label: "P95 Frame", val: `${g.p95 ?? 0} ms` });
        rows.push({
          dot: g.jankyPct >= 15 ? c.eventErr : g.jankyPct >= 5 ? c.eventWarn : c.axis,
          label: "Jank",
          val: `${g.jankyPct ?? 0}%`,
        });
        if (g.gpuBusyPct != null) rows.push({ dot: c.cpuApp, label: "GPU Load", val: `${g.gpuBusyPct}%` });
        if (g.p50 || g.p90 || g.p99) {
          metaLines.push(`P50 ${g.p50 ?? 0} · P90 ${g.p90 ?? 0} · P99 ${g.p99 ?? 0} ms`);
        }
        const ca = g.causes;
        if (ca && (ca.slowUiThread || ca.slowIssueDraw || ca.slowBitmapUploads || ca.missedVsync)) {
          metaLines.push(`UI ${ca.slowUiThread || 0} · Draw ${ca.slowIssueDraw || 0} · Bmp ${ca.slowBitmapUploads || 0} · VSync ${ca.missedVsync || 0}`);
        }
      } else {
        const b = s.battery || {};
        const d = s.storage || {};
        rows.push({ dot: c.cpuRn, label: "Wakeups", val: `${Math.round(b.wakeupsPerSec || 0)} /s` });
        rows.push({ dot: c.fpsLine, label: "Disk Read", val: fmtRate(d.readKBps || 0) });
        rows.push({ dot: c.netTx, label: "Disk Write", val: fmtRate(d.writeKBps || 0) });
        metaLines.push(`Energy ${b.energyLabel || "Low"} (${b.energyScore ?? 0}/20)`);
      }
    } else if (key === "net") {
      const n = s.network || {};
      rows.push({ dot: c.netRx, label: "Down (RX)", val: fmtRate(n.rxKBps || 0) });
      rows.push({ dot: c.netTx, label: "Up (TX)", val: fmtRate(n.txKBps || 0) });
      metaLines.push(`Total ${fmtRate((n.rxKBps || 0) + (n.txKBps || 0))}`);
    }

    // Correlated events near this timestamp (±1.5s)
    const nearbyEvts = allCorrelatedEvents()
      .filter((ev) => Math.abs((ev.ts || 0) - s.ts) <= 1500)
      .slice(0, 2);

    return `
      <div class="prof-ctip-head">
        <span class="prof-ctip-ts">${esc(tsStr)}</span>
        <span class="prof-ctip-age">${esc(ageTag)}</span>
      </div>
      <div class="prof-ctip-rows">
        ${rows
          .map(
            (r) => `<div class="prof-ctip-row">
              <span class="prof-ctip-k"><i class="prof-dot" style="background:${r.dot}"></i>${esc(r.label)}</span>
              <span class="prof-ctip-v">${esc(r.val)}</span>
            </div>`
          )
          .join("")}
      </div>
      ${
        metaLines.length
          ? `<div class="prof-ctip-meta">${metaLines.map((l) => `<div>${esc(l)}</div>`).join("")}</div>`
          : ""
      }
      ${
        nearbyEvts.length
          ? `<div class="prof-ctip-evts">${nearbyEvts
              .map(
                (ev) => `<div class="prof-ctip-evt ${esc(ev.kind || "info")}">
                  <i class="prof-dot" style="background:${ev.kind === "error" ? c.eventErr : ev.kind === "warn" ? c.eventWarn : c.eventInfo}"></i>
                  <span>${esc(ev.label || ev.code || "Event")}</span>
                </div>`
              )
              .join("")}</div>`
          : ""
      }
    `;
  }

  function renderHoverReadouts(s, c) {
    const tsStr = fmtTime(s.ts);
    const hasRn = Boolean(s.cpu?.rnDetected);
    const cpuHtml = `<span class="ro-ts">${esc(tsStr)}</span><span class="ro-sep">·</span><span><i class="prof-dot" style="background:${c.cpuApp}"></i><b>${(s.cpu?.appPct ?? 0).toFixed(1)}%</b></span><span><i class="prof-dot" style="background:${c.cpuSys}"></i><b>${Math.round(s.cpu?.totalPct ?? 0)}%</b></span>${
      hasRn ? `<span><i class="prof-dot" style="background:${c.cpuRn}"></i><b>${Math.round(s.cpu?.rnJsThreadPct ?? 0)}%</b></span>` : ""
    }`;

    const m = s.memory || {};
    const memHtml = isAndroid
      ? `<span><i class="prof-dot" style="background:${c.memNative}"></i><b>${fmtMB(m.appPssMB || 0)}</b></span><span><i class="prof-dot" style="background:${c.memJava}"></i><b>${Math.round(m.nativeMB || 0)}M</b></span><span><i class="prof-dot" style="background:${c.memCode}"></i><b>${Math.round(m.javaMB || 0)}M</b></span>`
      : `<span><i class="prof-dot" style="background:${c.cpuApp}"></i><b>${fmtMB(m.appPssMB || 0)}</b></span><span><i class="prof-dot" style="background:${c.cpuSys}"></i><b>${fmtMB(m.appRssMB || 0)}</b></span>`;

    const gfxHtml = isAndroid
      ? `<span><i class="prof-dot" style="background:${c.fpsLine}"></i><b>${s.graphics?.fps ? `${Math.round(s.graphics.fps)} fps` : "—"}</b></span><span><i class="prof-dot" style="background:${c.p95Line}"></i><b>${s.graphics?.p95 ?? 0}ms</b></span>`
      : `<span><i class="prof-dot" style="background:${c.cpuRn}"></i><b>${Math.round(s.battery?.wakeupsPerSec || 0)} w/s</b></span><span><i class="prof-dot" style="background:${c.fpsLine}"></i><b>${fmtRate((s.storage?.readKBps || 0) + (s.storage?.writeKBps || 0))}</b></span>`;

    const netHtml = `<span><i class="prof-dot" style="background:${c.netRx}"></i><b>↓ ${fmtRate(s.network?.rxKBps || 0)}</b></span><span><i class="prof-dot" style="background:${c.netTx}"></i><b>↑ ${fmtRate(s.network?.txKBps || 0)}</b></span>`;

    const map = { cpu: cpuHtml, mem: memHtml, gfx: gfxHtml, net: netHtml };
    for (const k of ["cpu", "mem", "gfx", "net"]) {
      chartLegendEls[k]?.classList.add("hidden");
      if (chartReadoutEls[k]) {
        chartReadoutEls[k].innerHTML = map[k];
        chartReadoutEls[k].classList.remove("hidden");
      }
    }
  }

  function renderChartHover(key, idx, u) {
    const s = visSamples[idx];
    if (!s || !el.chartTip || !el.chartsWrap) {
      clearChartHover();
      return;
    }
    const c = themeColors(isAndroid);
    renderHoverReadouts(s, c);

    el.chartTip.innerHTML = buildChartTooltipHtml(key, s, c);
    el.chartTip.classList.remove("hidden");

    const wrapRect = el.chartsWrap.getBoundingClientRect();
    const cardEl = chartCardEls[key];
    const overEl = u?.over || chartHostEls[key];
    if (!wrapRect.width || !overEl) return;

    const overRect = overEl.getBoundingClientRect();
    const cardRect = (cardEl || overEl).getBoundingClientRect();
    const tipRect = el.chartTip.getBoundingClientRect();
    const cursorX = (overRect.left - wrapRect.left) + Math.max(0, u?.cursor?.left ?? 0);

    let left = cursorX + 14;
    if (left + tipRect.width > wrapRect.width - 6) {
      left = cursorX - tipRect.width - 14;
    }
    left = Math.max(6, Math.min(wrapRect.width - tipRect.width - 6, left));

    let top = (cardRect.top - wrapRect.top) + 26;
    if (top + tipRect.height > wrapRect.height - 6) {
      top = wrapRect.height - tipRect.height - 6;
    }
    top = Math.max(6, top);

    el.chartTip.style.left = `${Math.round(left)}px`;
    el.chartTip.style.top = `${Math.round(top)}px`;
  }

  function onChartCursor(key, u) {
    if (isUpdatingData) return;
    const idx = u.cursor?.idx;
    if (idx == null || !visSamples[idx]) {
      if (hoveredChartKey === key) clearChartHover();
      return;
    }
    // uPlot.sync triggers setCursor on sibling charts too; only drive the tooltip from the hovered chart
    if (!hoveredChartKey && u.cursor.top >= 0) {
      hoveredChartKey = key;
    }
    if (hoveredChartKey !== key) return;
    hoveredIdx = idx;
    if (u.cursor.left >= 0) {
      lastCursorPos = { left: u.cursor.left, top: Math.max(0, u.cursor.top ?? 0) };
    }
    renderChartHover(key, idx, u);
  }

  function makeEventDrawHook(getEventsFn) {
    return (u) => {
      const evts = getEventsFn();
      if (!evts.length) return;
      const c = themeColors(isAndroid);
      const { left, top, width, height } = u.bbox;
      const ctx = u.ctx;
      ctx.save();
      for (const ev of evts) {
        const x = u.valToPos(ev.ts / 1000, "x", true);
        if (x < left || x > left + width) continue;
        ctx.strokeStyle = ev.kind === "error" ? c.eventErr : ev.kind === "warn" ? c.eventWarn : c.eventInfo;
        ctx.lineWidth = 1.25;
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + height);
        ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.arc(x, top + 4, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    };
  }

  function buildCharts() {
    const c = themeColors(isAndroid);
    syncChartLegends(c);
    clearChartHover();
    const w = Math.max(240, el.chartCpu.clientWidth || 380);
    lastChartWidth = w;
    const h = 88;

    const baseOpts = (chartKey, series, yLabel, yRange, drawExtra) => ({
      width: w,
      height: h,
      cursor: { sync: { key: syncKey.key, setSeries: false }, drag: { x: false, y: false } },
      legend: { show: false },
      scales: {
        x: { time: true },
        y: yRange ? { auto: false, range: yRange } : { auto: true, range: (u, min, max) => [0, Math.max(10, max * 1.15)] },
      },
      axes: [
        {
          stroke: c.axis,
          grid: { stroke: c.grid, width: 1 },
          ticks: { stroke: c.grid, width: 1, size: 4 },
          font: '10px -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif',
          size: 20,
        },
        {
          stroke: c.axis,
          grid: { stroke: c.grid, width: 1 },
          ticks: { show: false },
          font: '10px ui-monospace, SFMono-Regular, Menlo, monospace',
          size: 38,
          values: (u, vals) => vals.map((v) => `${Math.round(v)}${yLabel}`),
        },
      ],
      series,
      hooks: {
        draw: [makeEventDrawHook(allCorrelatedEvents), ...(drawExtra ? [drawExtra] : [])],
        setCursor: [(u) => onChartCursor(chartKey, u)],
      },
    });

    for (const k of Object.keys(charts)) {
      if (charts[k]) {
        charts[k].destroy();
        charts[k] = null;
      }
    }

    el.chartCpu.innerHTML = "";
    charts.cpu = new uPlot(
      baseOpts(
        "cpu",
        [
          {},
          { label: "App %", stroke: c.cpuApp, fill: c.cpuAppFill, width: 1.65 },
          { label: "System %", stroke: c.cpuSys, width: 1.15, dash: [4, 3] },
          { label: "RN JS %", stroke: c.cpuRn, width: 1.4 },
        ],
        "%",
        [0, 100]
      ),
      [[], [], [], []],
      el.chartCpu
    );

    el.chartMem.innerHTML = "";
    charts.mem = new uPlot(
      baseOpts(
        "mem",
        isAndroid
          ? [
              {},
              { label: "Total PSS", stroke: c.memNative, fill: c.cpuAppFill, width: 1.65 },
              { label: "Native", stroke: c.memJava, width: 1.2 },
              { label: "Java", stroke: c.memCode, width: 1.2 },
              { label: "Graphics", stroke: c.memGfx, width: 1.2 },
            ]
          : [
              {},
              { label: "Footprint", stroke: c.cpuApp, fill: c.cpuAppFill, width: 1.65 },
              { label: "RSS", stroke: c.cpuSys, width: 1.15, dash: [4, 3] },
            ],
        "M",
        null
      ),
      isAndroid ? [[], [], [], [], []] : [[], [], []],
      el.chartMem
    );

    el.chartGfx.innerHTML = "";
    charts.gfx = new uPlot(
      baseOpts(
        "gfx",
        isAndroid
          ? [
              {},
              { label: "FPS", stroke: c.fpsLine, fill: c.fpsFill, width: 1.5 },
              { label: "P95 ms", stroke: c.p95Line, width: 1.3 },
            ]
          : [
              {},
              { label: "Wakeups/s", stroke: c.cpuRn, fill: "rgba(245, 158, 11, 0.10)", width: 1.5 },
              { label: "Disk KB/s", stroke: c.fpsLine, width: 1.3 },
            ],
        "",
        isAndroid ? [0, 120] : null,
        isAndroid
          ? (u) => {
              const y = u.valToPos(16.6, "y", true);
              if (y >= u.bbox.top && y <= u.bbox.top + u.bbox.height) {
                const ctx = u.ctx;
                ctx.save();
                ctx.strokeStyle = "rgba(245, 158, 11, 0.4)";
                ctx.setLineDash([3, 3]);
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(u.bbox.left, y);
                ctx.lineTo(u.bbox.left + u.bbox.width, y);
                ctx.stroke();
                ctx.restore();
              }
            }
          : null
      ),
      [[], [], []],
      el.chartGfx
    );

    el.chartNet.innerHTML = "";
    charts.net = new uPlot(
      baseOpts(
        "net",
        [
          {},
          { label: "RX KB/s", stroke: c.netRx, fill: "rgba(45, 212, 191, 0.10)", width: 1.5 },
          { label: "TX KB/s", stroke: c.netTx, width: 1.3 },
        ],
        "K",
        null
      ),
      [[], [], []],
      el.chartNet
    );
  }

  let lastChartWidth = 0;
  function resizeCharts() {
    if (!st.open) return;
    if (st.subview === "monitor") {
      const w = Math.max(240, el.chartCpu.clientWidth || 380);
      if (w === lastChartWidth) return;
      lastChartWidth = w;
      isUpdatingData = true;
      try {
        for (const k of Object.keys(charts)) {
          if (charts[k]) charts[k].setSize({ width: w, height: 88 });
        }
      } finally {
        isUpdatingData = false;
      }
      if (hoveredChartKey && lastCursorPos && charts[hoveredChartKey]) {
        charts[hoveredChartKey].setCursor(lastCursorPos);
      }
    } else if (st.subview === "cpu") {
      flame.render();
    }
  }

  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => resizeCharts());
    ro.observe(container);
  }

  function updateChartsData() {
    if (!charts.cpu) buildCharts();
    const cutoff = Date.now() - st.windowSec * 1000;
    const vis = st.samples.filter((s) => s.ts >= cutoff);
    visSamples = vis;
    if (!vis.length) {
      clearChartHover();
      return;
    }

    const xs = vis.map((s) => s.ts / 1000);
    const hasRn = vis.some((s) => s.cpu?.rnDetected);
    el.legRn.classList.toggle("hidden", !hasRn);

    isUpdatingData = true;
    try {
      charts.cpu.setData([
        xs,
        vis.map((s) => s.cpu?.appPct ?? 0),
        vis.map((s) => s.cpu?.totalPct ?? 0),
        vis.map((s) => (hasRn ? s.cpu?.rnJsThreadPct ?? 0 : null)),
      ]);

      if (isAndroid) {
        charts.mem.setData([
          xs,
          vis.map((s) => s.memory?.appPssMB ?? 0),
          vis.map((s) => s.memory?.nativeMB ?? 0),
          vis.map((s) => s.memory?.javaMB ?? 0),
          vis.map((s) => s.memory?.graphicsMB ?? 0),
        ]);
        charts.gfx.setData([
          xs,
          vis.map((s) => s.graphics?.fps ?? 0),
          vis.map((s) => Math.min(120, s.graphics?.p95 ?? 0)),
        ]);
      } else {
        charts.mem.setData([
          xs,
          vis.map((s) => s.memory?.appPssMB ?? 0),
          vis.map((s) => s.memory?.appRssMB ?? 0),
        ]);
        charts.gfx.setData([
          xs,
          vis.map((s) => s.battery?.wakeupsPerSec ?? 0),
          vis.map((s) => (s.storage?.readKBps || 0) + (s.storage?.writeKBps || 0)),
        ]);
      }

      charts.net.setData([
        xs,
        vis.map((s) => s.network?.rxKBps ?? 0),
        vis.map((s) => s.network?.txKBps ?? 0),
      ]);
    } finally {
      isUpdatingData = false;
    }

    if (hoveredChartKey && lastCursorPos && charts[hoveredChartKey]) {
      charts[hoveredChartKey].setCursor(lastCursorPos);
    }
  }

  function renderHud(latest) {
    if (!hudEl) return;
    if (!st.hudPinned || !latest) {
      hudEl.classList.add("hidden");
      return;
    }
    hudEl.classList.remove("hidden");
    const cpu = `${(latest.cpu?.appPct ?? 0).toFixed(0)}%`;
    const mem = fmtMB(latest.memory?.appPssMB ?? 0);
    const third = isAndroid
      ? `${Math.round(latest.graphics?.fps || 0)}fps`
      : `${Math.round(latest.battery?.wakeupsPerSec || 0)}w/s`;
    const hasErr = st.anomalies.some((a) => a.severity === "error");
    hudEl.classList.toggle("warn", hasErr);
    hudEl.textContent = `CPU ${cpu} · ${mem} · ${third}`;
  }

  function syncProcessSelect() {
    const sig = `${st.targetPackage}|${st.resolvedPackage || ""}|${st.processes
      .slice(0, 24)
      .map((p) => `${p.packageName}:${p.pid}:${Math.round(p.rssMB || 0)}`)
      .join(",")}`;
    if (sig === st.lastProcSig) return;
    st.lastProcSig = sig;
    procSelect.setOptions(buildProcessOptions(), st.targetPackage);
  }

  function renderMonitor() {
    const latest = st.samples[st.samples.length - 1];
    renderHud(latest);
    syncProcessSelect();

    // Calm AGY Minimal Anomaly Rows (thin left border + subtle tint, matching Logcat/Network rows)
    if (st.anomalies.length) {
      el.alerts.classList.remove("hidden");
      el.alerts.innerHTML = st.anomalies
        .map((a) => {
          const isErr = a.severity === "error";
          const badge = isErr ? "CRIT" : a.severity === "warn" ? "WARN" : "INFO";
          return `<div class="prof-alert ${esc(a.severity)}">
            <span class="prof-alert-badge ${esc(a.severity)}">${badge}</span>
            <div class="prof-alert-body">
              <strong>${esc(a.title)}</strong>
              <span title="${esc(a.detail)}">${esc(a.detail)}</span>
            </div>
            <button type="button" class="prof-mini-btn" data-prof-act="attach">Ask AI</button>
          </div>`;
        })
        .join("");
    } else {
      el.alerts.classList.add("hidden");
      el.alerts.innerHTML = "";
    }

    if (!latest) return;

    // Concise, zero-ellipsis KPI Cards
    el.kpiCpu.textContent = `${(latest.cpu?.appPct ?? 0).toFixed(1)}%`;
    el.kpiCpuSub.textContent = `Sys ${(latest.cpu?.totalPct ?? 0).toFixed(0)}% · ${latest.cpu?.threadCount || 0} thr`;
    el.kpiCpuSub.title = `System ${(latest.cpu?.totalPct ?? 0).toFixed(1)}% · ${latest.cpu?.threadCount || 0} threads · load ${latest.cpu?.load1m ?? 0}`;
    if (latest.cpu?.rnDetected) {
      el.kpiRnBadge.classList.remove("hidden");
      el.kpiRnBadge.textContent = `RN ${(latest.cpu.rnJsThreadPct || 0).toFixed(0)}%`;
      el.kpiRnBadge.classList.toggle("hot", (latest.cpu.rnJsThreadPct || 0) >= 65);
    } else {
      el.kpiRnBadge.classList.add("hidden");
    }

    el.kpiMem.textContent = fmtMB(latest.memory?.appPssMB || latest.memory?.sysUsedMB || 0);
    if (isAndroid) {
      el.kpiMemSub.textContent = `Sys ${fmtMB(latest.memory?.sysUsedMB)} / ${fmtMB(latest.memory?.sysTotalMB)}`;
      el.kpiMemSub.title = `System ${fmtMB(latest.memory?.sysUsedMB)} / ${fmtMB(latest.memory?.sysTotalMB)} · ${latest.memory?.views || 0} views · ${latest.memory?.activities || 0} activities`;
    } else {
      el.kpiMemSub.textContent = `RSS ${fmtMB(latest.memory?.appRssMB)}`;
      el.kpiMemSub.title = `RSS ${fmtMB(latest.memory?.appRssMB)} · Host ${fmtMB(latest.memory?.sysUsedMB)} / ${fmtMB(latest.memory?.sysTotalMB)}`;
    }

    if (isAndroid) {
      const g = latest.graphics || {};
      el.kpiFps.textContent = g.fps ? `${Math.round(g.fps)} fps` : "—";
      el.kpiFpsSub.textContent = `Jank ${g.jankyPct ?? 0}% · P95 ${g.p95 ?? 0}ms`;
      el.kpiFpsSub.title = `Jank ${g.jankyPct ?? 0}% · P95 ${g.p95 ?? 0}ms${g.gpuBusyPct != null ? ` · GPU ${g.gpuBusyPct}%` : ""}`;

      if (g.causes && g.totalFrames > 0) {
        const c = g.causes;
        el.jankStrip.classList.remove("hidden");
        el.jankStrip.innerHTML = `
          <span>P50 <b>${g.p50}ms</b></span>
          <span>P90 <b>${g.p90}ms</b></span>
          <span>P99 <b>${g.p99}ms</b></span>
          <span class="${c.slowUiThread > 0 ? "warn" : ""}">UI <b>${c.slowUiThread}</b></span>
          <span class="${c.slowIssueDraw > 0 ? "warn" : ""}">Draw <b>${c.slowIssueDraw}</b></span>
          <span class="${c.slowBitmapUploads > 0 ? "warn" : ""}">Bitmap <b>${c.slowBitmapUploads}</b></span>
          <span class="${c.missedVsync > 0 ? "warn" : ""}">VSync <b>${c.missedVsync}</b></span>
        `;
      } else {
        el.jankStrip.classList.add("hidden");
      }
    } else {
      el.kpiFps.textContent = "Metal";
      el.kpiFpsSub.textContent = "Instruments → Hitches";
    }

    el.kpiNet.textContent = `↓ ${fmtRate(latest.network?.rxKBps || 0)}`;
    el.kpiNetSub.textContent = `↑ ${fmtRate(latest.network?.txKBps || 0)}`;

    if (isAndroid) {
      const b = latest.battery || {};
      const th = latest.thermal || {};
      el.kpiBat.textContent = b.level != null ? `${b.level}%${th.primaryTempC != null ? ` · ${th.primaryTempC}°C` : ""}` : "—";
      const pwr = b.currentMa ? `${b.currentMa}mA · ` : "";
      el.kpiBatSub.textContent = `${pwr}${th.statusLabel || "Nominal"}`;
      el.kpiBatSub.title = `${b.currentMa ? `${b.currentMa}mA${b.powerMw ? ` (${(b.powerMw / 1000).toFixed(1)}W)` : ""} · ` : ""}${b.powerSource || "Battery"} · ${th.statusLabel || "Nominal"}`;

      const s = latest.storage || {};
      el.kpiDisk.textContent = s.totalGB ? `${s.usedGB} / ${s.totalGB} GB` : "—";
      el.kpiDiskSub.textContent = `${s.availGB || 0} GB free`;
      el.kpiDiskSub.title = `Free ${s.availGB || 0} GB${s.writeKBps ? ` · Write ${fmtRate(s.writeKBps)}` : ""}`;
    } else {
      const b = latest.battery || {};
      el.kpiBat.textContent = b.energyLabel || "Low";
      el.kpiBatSub.textContent = `${Math.round(b.wakeupsPerSec || 0)} wake/s · ${b.energyScore ?? 0}/20`;

      const s = latest.storage || {};
      el.kpiDisk.textContent = `R ${fmtRate(s.readKBps || 0)}`;
      el.kpiDiskSub.textContent = `W ${fmtRate(s.writeKBps || 0)}`;
    }

    // Per-core bars (Android)
    const cores = latest.cpu?.cores || [];
    if (cores.length) {
      el.coresBar.classList.remove("hidden");
      el.coresBar.innerHTML = cores
        .map(
          (co) =>
            `<div class="prof-core-chip">
              <span class="prof-core-id">${esc(co.core.toUpperCase())}</span>
              <div class="prof-core-track"><div class="prof-core-fill" style="width:${Math.min(100, co.pct)}%"></div></div>
              <span class="prof-core-val">${Math.round(co.pct)}%${co.mhz ? ` · ${(co.mhz / 1000).toFixed(1)}G` : ""}</span>
            </div>`
        )
        .join("");
    } else {
      el.coresBar.classList.add("hidden");
    }

    // Live threads table
    const threads = latest.threads || [];
    el.threadMeta.textContent = threads.length ? `· ${threads.length} / ${latest.cpu?.threadCount || threads.length}` : "";
    if (threads.length) {
      el.threadsList.innerHTML = threads
        .slice(0, 14)
        .map(
          (t) =>
            `<div class="prof-thread-row role-${esc(t.role)}">
              <span class="prof-thr-badge role-${esc(t.role)}">${t.role === "react-native" ? "RN" : esc(t.role)}</span>
              <span class="prof-thr-name" title="${esc(t.name)}">${esc(t.name)}</span>
              <span class="prof-thr-state">${esc(t.state)}</span>
              <div class="prof-thr-bar"><div style="width:${Math.min(100, t.cpuPct)}%"></div></div>
              <span class="prof-thr-cpu">${t.cpuPct.toFixed(1)}%</span>
            </div>`
        )
        .join("");
    }

    // Hardware card
    if (st.hardware) {
      const hw = st.hardware;
      el.hwSummary.textContent = `${hw.model || "Device"} · ${hw.connectionType || ""}`;
      const rows = [
        ["Device", `${hw.manufacturer ? `${hw.manufacturer} ` : ""}${hw.model || ""}`],
        ["Connection", hw.connectionType || ""],
        ["SoC / CPU", `${hw.soc || "—"} (${hw.cpuCores || "?"} cores${hw.cpuMaxMhz ? ` @ ${(hw.cpuMaxMhz / 1000).toFixed(2)} GHz` : ""})`],
        ["ABI / OS", `${hw.abi || "—"} · ${hw.androidVersion ? `Android ${hw.androidVersion} (API ${hw.apiLevel})` : hw.osVersion || ""}`],
        ["RAM", hw.totalRamMB ? fmtMB(hw.totalRamMB) : "—"],
        ["GPU / Render", hw.gpuRenderer || "—"],
        ["Display", `${hw.displaySize || "—"}${hw.refreshRateHz ? ` @ ${hw.refreshRateHz}Hz` : ""}${hw.displayDensity ? ` (${hw.displayDensity} dpi)` : ""}`],
        [
          "Native Tools",
          isAndroid
            ? `Perfetto ${hw.tools?.perfetto ? "✓" : "✗"} · Simpleperf ${hw.tools?.simpleperf ? "✓" : "✗"}`
            : `sim-profiler ${hw.tools?.nativeProfiler ? "✓" : "fallback"} · xctrace ${hw.tools?.xctrace ? "✓" : "✗"}`,
        ],
      ];
      el.hwGrid.innerHTML = rows
        .map(([k, v]) => `<div class="prof-hw-row"><span class="prof-hw-k">${esc(k)}</span><span class="prof-hw-v">${esc(v)}</span></div>`)
        .join("");
    }

    updateChartsData();
  }

  function renderCapabilityNotices() {
    const caps = isAndroid ? st.targetCapabilities : null;

    if (el.cpuCapNotice) {
      if (caps && caps.canProfileCpu === false) {
        const pkgLabel = shortPkgName(caps.packageName || st.resolvedPackage || "Target app");
        el.cpuCapNotice.classList.remove("hidden");
        el.cpuCapNotice.innerHTML = `<div class="prof-alert warn">
          <span class="prof-alert-badge warn">RELEASE</span>
          <div class="prof-alert-body">
            <strong>${esc(pkgLabel)} is not debuggable or profileable</strong>
            <span>Needs a debug build or <code>&lt;profileable android:shell="true"/&gt;</code> on non-root devices.</span>
          </div>
          <button type="button" class="prof-mini-btn" data-prof-view="system">Perfetto</button>
        </div>`;
      } else {
        el.cpuCapNotice.classList.add("hidden");
        el.cpuCapNotice.innerHTML = "";
      }
    }

    if (el.memCapNotice) {
      if (caps && caps.canDumpHeap === false) {
        const pkgLabel = shortPkgName(caps.packageName || st.resolvedPackage || "Target app");
        el.memCapNotice.classList.remove("hidden");
        el.memCapNotice.innerHTML = `<div class="prof-alert info">
          <span class="prof-alert-badge info">INFO</span>
          <div class="prof-alert-body">
            <strong>Meminfo active · HPROF class dump requires a debuggable build</strong>
            <span>Snapshots on ${esc(pkgLabel)} still capture full PSS, Java, Native, Graphics &amp; Views breakdown.</span>
          </div>
        </div>`;
      } else {
        el.memCapNotice.classList.add("hidden");
        el.memCapNotice.innerHTML = "";
      }
    }
  }

  function renderCpuView() {
    renderCapabilityNotices();
    const rec = st.recordings.cpu;
    el.cpuRecBtn.classList.toggle("recording", Boolean(rec));
    el.cpuRecBtn.disabled = Boolean(rec?.finalizing);
    el.cpuRecLabel.textContent = rec
      ? rec.finalizing
        ? "Finalizing…"
        : `Stop (${Math.max(1, Math.round((Date.now() - rec.startedAt) / 1000))}s / ${rec.durationSec}s)`
      : "Record CPU";

    const cpuCaps = st.captures.filter((c) => c.kind === "cpu");
    if (!st.selectedCpuCaptureId && cpuCaps.length) {
      st.selectedCpuCaptureId = cpuCaps[0].id;
    }
    const cur = cpuCaps.find((c) => c.id === st.selectedCpuCaptureId) || cpuCaps[0] || null;

    if (cur) {
      el.cpuMeta.textContent = `${shortPkgName(cur.packageName)} · ${cur.engine} · ${cur.durationSec}s${cur.sampleCount ? ` · ${cur.sampleCount} samples` : ""}`;
      flame.setData(cur.flameRoot);
      if (cur.hotFunctions?.length) {
        el.hotTable.innerHTML = `<table class="prof-table">
          <thead><tr><th>Function / Symbol</th><th>Cat</th><th class="num">Self %</th><th class="num">Total %</th></tr></thead>
          <tbody>${cur.hotFunctions
            .slice(0, 35)
            .map(
              (f) => `<tr>
                <td class="mono clip" title="${esc(f.name)}">${esc(f.name)}</td>
                <td><span class="fg-cat-pill cat-${esc(f.category)}">${esc(f.category === "react-native" ? "RN" : f.category)}</span></td>
                <td class="num mono">${f.selfPct.toFixed(1)}%</td>
                <td class="num mono">${f.totalPct.toFixed(1)}%</td>
              </tr>`
            )
            .join("")}</tbody></table>`;
      } else {
        el.hotTable.innerHTML = `<div class="prof-empty-sm">${esc(cur.note || "No symbol frames parsed for this trace.")}</div>`;
      }
    } else {
      el.cpuMeta.textContent = "No capture yet";
      flame.setData(null);
    }

    el.cpuCapList.innerHTML = cpuCaps.length
      ? cpuCaps
          .map(
            (c) => `<div class="prof-cap-row ${cur && c.id === cur.id ? "active" : ""}" data-select-cpu="${esc(c.id)}">
              <div class="prof-cap-info">
                <strong>${esc(c.packageName)}</strong>
                <span>${esc(c.engine)} · ${c.durationSec}s${c.sizeKB ? ` · ${fmtKB(c.sizeKB)}` : ""} · ${fmtTime(c.ts)}${c.note ? ` · ${esc(c.note.slice(0, 50))}` : ""}</span>
              </div>
              <div class="prof-cap-actions">
                ${c.filePath ? `<button type="button" class="prof-mini-btn" data-open-cap="${esc(c.filePath)}" data-reveal="1">Reveal</button>` : ""}
                ${!isAndroid && c.filePath && c.filePath.endsWith(".trace") ? `<button type="button" class="prof-mini-btn" data-open-cap="${esc(c.filePath)}">Instruments</button>` : ""}
                <button type="button" class="prof-mini-btn danger" data-del-cap="${esc(c.id)}" aria-label="Delete capture">×</button>
              </div>
            </div>`
          )
          .join("")
      : `<div class="prof-empty-sm">No CPU traces captured yet.</div>`;
  }

  function renderMemoryView() {
    renderCapabilityNotices();
    const memCaps = st.captures.filter((c) => c.kind === "memory");
    if (!memCaps.length) {
      el.diffBar.classList.add("hidden");
      return;
    }

    if (!st.selectedMemB || !memCaps.some((c) => c.id === st.selectedMemB)) {
      st.selectedMemB = memCaps[0].id;
    }
    if (memCaps.length >= 2) {
      if (!st.selectedMemA || !memCaps.some((c) => c.id === st.selectedMemA)) {
        st.selectedMemA = memCaps[1].id;
      }
      el.diffBar.classList.remove("hidden");
      const memSig = `${st.selectedMemA}|${st.selectedMemB}|${memCaps.map((c) => c.id).join(",")}`;
      if (memSig !== st.lastMemSig) {
        st.lastMemSig = memSig;
        const capOpts = memCaps.map((c, idx) => ({
          value: c.id,
          label: `#${memCaps.length - idx} · ${fmtMB((c.meminfo?.totalPssKB || 0) / 1024)}`,
          hint: fmtTime(c.ts),
        }));
        memSelectA.setOptions([{ value: "", label: "Single Snapshot", hint: "No diff" }, ...capOpts], st.selectedMemA || "");
        memSelectB.setOptions(capOpts, st.selectedMemB || "");
      }
    } else {
      el.diffBar.classList.add("hidden");
      st.selectedMemA = "";
    }

    const snapB = memCaps.find((c) => c.id === st.selectedMemB) || memCaps[0];
    const snapA = st.selectedMemA && st.selectedMemA !== snapB.id ? memCaps.find((c) => c.id === st.selectedMemA) : null;
    const m = snapB.meminfo || {};
    const totalKB = Math.max(1, m.totalPssKB || 1);

    const segs = [
      { label: isAndroid ? "Java Heap" : "JS / JIT", kb: m.javaHeapKB || 0, color: "#60a5fa" },
      { label: isAndroid ? "Native Heap" : "Malloc", kb: m.nativeHeapKB || 0, color: "#3ddc84" },
      { label: "Graphics", kb: m.graphicsKB || 0, color: "#fbbf24" },
      { label: "Code", kb: m.codeKB || 0, color: "#c084fc" },
      { label: "Stack", kb: m.stackKB || 0, color: "#f472b6" },
      { label: "Other", kb: (m.privateOtherKB || 0) + (m.systemKB || 0), color: "#94a3b8" },
    ];

    const deltaPss = snapA ? round1Diff((m.totalPssKB - (snapA.meminfo?.totalPssKB || 0)) / 1024) : null;

    el.memBarCard.innerHTML = `
      <div class="prof-mem-summary">
        <div>
          <strong>${esc(snapB.packageName)}</strong>
          <span class="prof-muted"> · ${fmtTime(snapB.ts)}${snapB.hprof?.leakCount ? ` · <b class="txt-err">${snapB.hprof.leakCount} leaks</b>` : ""}</span>
        </div>
        <div class="prof-mem-total">
          ${fmtMB(totalKB / 1024)}
          ${deltaPss !== null ? `<span class="prof-delta ${deltaPss > 0 ? "up" : "down"}">${deltaPss > 0 ? "+" : ""}${deltaPss} MB</span>` : ""}
        </div>
      </div>
      <div class="prof-stack-bar">
        ${segs
          .filter((s) => s.kb > 0)
          .map((s) => `<div style="width:${Math.max(1.5, (s.kb / totalKB) * 100)}%;background:${s.color}" title="${esc(s.label)}: ${fmtKB(s.kb)}"></div>`)
          .join("")}
      </div>
      <div class="prof-mem-cats">
        ${segs
          .map((s) => `<span><i class="prof-dot" style="background:${s.color}"></i>${esc(s.label)} <b>${fmtKB(s.kb)}</b></span>`)
          .join("")}
      </div>
      ${
        isAndroid
          ? `<div class="prof-mem-objs">
              <span>Views <b>${m.views || 0}</b></span>
              <span>Activities <b>${m.activities || 0}</b></span>
              <span>WebViews <b>${m.webViews || 0}</b></span>
              <span>Binders <b>${(m.localBinders || 0) + (m.proxyBinders || 0)}</b></span>
              <span>Swap <b>${fmtKB(m.totalSwapPssKB || 0)}</b></span>
            </div>`
          : ""
      }
      ${snapB.note ? `<div class="prof-note">${esc(snapB.note)}</div>` : ""}
    `;

    // Suspected leaks (calm AGY Minimal rows)
    const suspects = snapB.hprof?.suspects || [];
    if (suspects.length) {
      el.memSuspects.classList.remove("hidden");
      el.memSuspects.innerHTML = suspects
        .slice(0, 8)
        .map(
          (su) => `<div class="prof-alert warn">
            <span class="prof-alert-badge warn">LEAK</span>
            <div class="prof-alert-body">
              <strong>${esc(su.name)} <span class="prof-muted">${su.count}× · ${fmtKB(su.shallowKB)}</span></strong>
              <span>${esc(su.reason)}</span>
            </div>
          </div>`
        )
        .join("");
    } else {
      el.memSuspects.classList.add("hidden");
    }

    // Classes / Diff Table
    const classesB = snapB.hprof?.topClasses || [];
    if (snapA && classesB.length) {
      const mapA = new Map((snapA.hprof?.topClasses || []).map((c) => [c.name, c]));
      const rows = classesB
        .map((c) => {
          const prev = mapA.get(c.name);
          return {
            name: c.name,
            count: c.count,
            dCount: c.count - (prev?.count || 0),
            kb: c.shallowKB,
            dKB: Math.round((c.shallowKB - (prev?.shallowKB || 0)) * 10) / 10,
          };
        })
        .sort((a, b) => b.dKB - a.dKB || b.kb - a.kb);

      el.memTableTitle.textContent = "Heap Diff (A → B)";
      el.memTableMeta.textContent = `${rows.length} classes`;
      el.memTable.innerHTML = `<table class="prof-table">
        <thead><tr><th>Class</th><th class="num">Δ Count</th><th class="num">Δ Size</th><th class="num">Total</th></tr></thead>
        <tbody>${rows
          .slice(0, 35)
          .map(
            (r) => `<tr>
              <td class="mono clip" title="${esc(r.name)}">${esc(r.name)}</td>
              <td class="num mono ${r.dCount > 0 ? "txt-err" : r.dCount < 0 ? "txt-ok" : ""}">${r.dCount > 0 ? `+${r.dCount}` : r.dCount}</td>
              <td class="num mono ${r.dKB > 0 ? "txt-err" : r.dKB < 0 ? "txt-ok" : ""}">${r.dKB > 0 ? `+${fmtKB(r.dKB)}` : fmtKB(r.dKB)}</td>
              <td class="num mono">${fmtKB(r.kb)}</td>
            </tr>`
          )
          .join("")}</tbody></table>`;
    } else if (classesB.length) {
      el.memTableTitle.textContent = `Top Heap Classes (${snapB.hprof?.uniqueClasses || classesB.length})`;
      el.memTableMeta.textContent = snapB.hprof?.totalShallowMB ? `${snapB.hprof.totalShallowMB} MB shallow` : "";
      el.memTable.innerHTML = `<table class="prof-table">
        <thead><tr><th>Class</th><th class="num">Instances</th><th class="num">Size</th></tr></thead>
        <tbody>${classesB
          .slice(0, 35)
          .map(
            (c) => `<tr>
              <td class="mono clip" title="${esc(c.name)}">${esc(c.name)}</td>
              <td class="num mono">${c.count.toLocaleString()}</td>
              <td class="num mono">${fmtKB(c.shallowKB)}</td>
            </tr>`
          )
          .join("")}</tbody></table>`;
    } else if (snapB.regions?.length) {
      el.memTableTitle.textContent = "VM Memory Regions";
      el.memTableMeta.textContent = `${snapB.regions.length} regions`;
      el.memTable.innerHTML = `<table class="prof-table">
        <thead><tr><th>Region</th><th class="num">Dirty</th><th class="num">Resident</th></tr></thead>
        <tbody>${snapB.regions
          .map(
            (r) => `<tr>
              <td class="mono clip">${esc(r.name)}</td>
              <td class="num mono">${fmtKB(r.dirtyKB)}</td>
              <td class="num mono">${fmtKB(r.residentKB)}</td>
            </tr>`
          )
          .join("")}</tbody></table>`;
    } else {
      el.memTable.innerHTML = `<div class="prof-empty-sm">Detailed class table requires a debuggable build; Meminfo category breakdown above is complete.</div>`;
    }
  }

  function syncMacroUI() {
    if (!isAndroid || !el.macroBox) return;
    const showBox = st.macroRecording || st.macroReviewing;
    el.macroBox.classList.toggle("hidden", !showBox);
    if (el.macroBtn) {
      el.macroBtn.classList.toggle("recording", st.macroRecording);
      el.macroBtnLabel.textContent = st.macroRecording
        ? `Stop (${st.macroSteps.filter((s) => s.type !== "wait").length})`
        : "Record Flow";
    }
    if (!showBox) return;

    const actionCount = st.macroSteps.filter((s) => s.type !== "wait").length;
    el.macroStatus.textContent = st.macroRecording
      ? `Recording touches, swipes, keys & buttons — ${actionCount} action${actionCount === 1 ? "" : "s"} (${st.macroSteps.length} steps)`
      : `Captured ${actionCount} action${actionCount === 1 ? "" : "s"} — name & save your flow`;

    if (st.macroSteps.length) {
      el.macroChips.innerHTML = st.macroSteps
        .map((step, i) => `<span class="prof-step-chip kind-${esc(step.type)}">${i + 1}. ${esc(formatStepChip(step))}</span>`)
        .join("");
    } else {
      el.macroChips.innerHTML = `<span class="prof-muted">Interact directly with the Android screen to capture repeatable steps.</span>`;
    }
  }

  function renderAutoDiagnosticReport(run) {
    if (!run) {
      return `<div class="prof-empty-sm">Select a benchmark preset (e.g. <b>Cold Startup</b> or <b>Scroll Jank</b>) and click <b>Run</b> to capture Perfetto traces, run PerfettoSQL diagnostics, and compare Before vs After baselines.</div>`;
    }

    const s = run.summary || {};
    const budgetStatus = String(run.budget?.status || "info").toLowerCase();
    const isBaseline = st.autoBaselines[run.scenarioId] === run.id;
    const hasScenarioBase = Boolean(st.autoBaselines[run.scenarioId]);

    const fmtDeltaTag = (metricKey) => {
      const dr = run.diff?.rows?.find((r) => r.key === metricKey);
      if (!dr || dr.status === "unchanged") return "";
      const sign = dr.deltaPct > 0 ? "+" : "";
      const cls = dr.status === "improved" ? "good" : "bad";
      return `<span class="prof-auto-delta ${cls}">${sign}${dr.deltaPct}%</span>`;
    };

    const kpis = [];
    if (s.ttidMs != null) {
      const range = run.stats?.ttidMs && run.stats.ttidMs.samples?.length > 1
        ? `${run.stats.ttidMs.min}–${run.stats.ttidMs.max}ms`
        : s.startupType || "cold";
      kpis.push({ label: "Startup TTID", val: `${s.ttidMs}ms`, sub: range, delta: fmtDeltaTag("ttidMs") });
    }
    if (s.jankyPct != null) {
      kpis.push({
        label: "Frame Jank",
        val: `${s.jankyPct}%`,
        sub: s.totalFrames ? `${s.jankyFrames}/${s.totalFrames} frames` : s.fps ? `${s.fps} fps` : "—",
        delta: fmtDeltaTag("jankyPct"),
      });
    }
    if (s.p95Ms != null) {
      kpis.push({
        label: "P95 Frame",
        val: `${s.p95Ms}ms`,
        sub: s.p50Ms != null ? `P50 ${s.p50Ms} · P99 ${s.p99Ms ?? "—"}` : s.fps ? `${s.fps} fps` : "—",
        delta: fmtDeltaTag("p95Ms"),
      });
    }
    if (s.mainStallMaxMs != null && kpis.length < 4) {
      kpis.push({
        label: "Main Stall",
        val: `${s.mainStallMaxMs}ms`,
        sub: s.binderMainTotalMs ? `Binder ${s.binderMainTotalMs}ms` : s.rnJsStallMaxMs ? `RN JS ${s.rnJsStallMaxMs}ms` : "max slice",
        delta: fmtDeltaTag("mainStallMaxMs"),
      });
    }
    if (s.peakRssMB != null && kpis.length < 4) {
      kpis.push({
        label: "Peak RSS",
        val: fmtMB(s.peakRssMB),
        sub: s.deltaRssMB != null ? `Δ ${s.deltaRssMB >= 0 ? "+" : ""}${s.deltaRssMB} MB` : "process memory",
        delta: fmtDeltaTag("peakRssMB"),
      });
    }

    const diffHtml = run.diff?.rows?.length
      ? `<div class="prof-auto-subblock">
          <div class="prof-auto-subhead">
            <span>Before vs After Regression Diff</span>
            <span class="prof-budget-pill verdict-${esc(run.diff.verdict)}">${esc(run.diff.verdict.toUpperCase())}</span>
          </div>
          <div class="prof-table-wrap">
            <table class="prof-table">
              <thead><tr><th>Metric</th><th class="num">Baseline</th><th class="num">Current</th><th class="num">Delta</th></tr></thead>
              <tbody>${run.diff.rows
                .map((r) => {
                  const sign = r.delta > 0 ? "+" : "";
                  const cls = r.status === "improved" ? "txt-ok" : r.status === "regressed" ? "txt-err" : "prof-muted";
                  return `<tr>
                    <td>${esc(r.label)}</td>
                    <td class="num mono">${esc(r.baseline)}${esc(r.unit)}</td>
                    <td class="num mono">${esc(r.candidate)}${esc(r.unit)}</td>
                    <td class="num mono ${cls}">${sign}${esc(r.delta)}${esc(r.unit)} (${sign}${esc(r.deltaPct)}%)</td>
                  </tr>`;
                })
                .join("")}</tbody>
            </table>
          </div>
        </div>`
      : "";

    const startupBarsHtml = run.startup?.breakdowns?.length
      ? `<div class="prof-auto-subblock">
          <div class="prof-auto-subhead">
            <span>Startup Phase Breakdown</span>
            <span class="prof-muted">${esc(run.startup.startupType || "cold")} · ${run.startup.ttidMs}ms</span>
          </div>
          <div class="prof-auto-bars">
            ${run.startup.breakdowns
              .slice(0, 6)
              .map(
                (b) => `<div class="prof-auto-barrow">
                  <span class="prof-auto-barlbl" title="${esc(b.reason)}">${esc(b.reason)}</span>
                  <div class="prof-core-track"><div class="prof-core-fill" style="width:${Math.min(100, Math.max(3, b.pct))}%"></div></div>
                  <span class="prof-auto-barval">${b.ms}ms · ${b.pct}%</span>
                </div>`
              )
              .join("")}
          </div>
        </div>`
      : "";

    const bottlenecksHtml = run.bottlenecks?.length
      ? `<div class="prof-auto-subblock">
          <div class="prof-auto-subhead">
            <span>Top Ranked Bottlenecks</span>
            <span class="prof-muted">${run.bottlenecks.length} findings</span>
          </div>
          <div class="prof-alerts">
            ${run.bottlenecks
              .slice(0, 5)
              .map((b) => {
                const sev = b.severity === "error" ? "error" : b.severity === "warn" ? "warn" : "info";
                const badge = sev === "error" ? "CRIT" : sev === "warn" ? "WARN" : "INFO";
                return `<div class="prof-alert ${sev}">
                  <span class="prof-alert-badge ${sev}">${badge}</span>
                  <div class="prof-alert-body">
                    <strong>${esc(b.title)}${b.tsRelMs ? ` <span class="prof-muted">@ ${b.tsRelMs}ms</span>` : ""}</strong>
                    <span title="${esc(b.detail)}">${esc(b.detail)}</span>
                  </div>
                </div>`;
              })
              .join("")}
          </div>
        </div>`
      : "";

    const worstFramesHtml = run.worstFrames?.length
      ? `<div class="prof-auto-subblock">
          <div class="prof-auto-subhead">
            <span>Worst Janky Frames → Culprit Slices</span>
            <span class="prof-muted">Top ${run.worstFrames.length}</span>
          </div>
          <div class="prof-table-wrap">
            <table class="prof-table">
              <thead><tr><th>@ Time</th><th class="num">Dur</th><th>Cause</th><th>Main / Render / RN Slice</th></tr></thead>
              <tbody>${run.worstFrames
                .slice(0, 5)
                .map((wf) => {
                  const sliceText = wf.topRnSlice || wf.topMainSlice || wf.topRenderSlice || "—";
                  return `<tr>
                    <td class="mono">${wf.tsRelMs}ms</td>
                    <td class="num mono ${wf.durMs >= 33 ? "txt-err" : ""}">${wf.durMs}ms</td>
                    <td class="clip" title="${esc(wf.jankType)}">${esc(wf.jankType)}</td>
                    <td class="mono clip" title="${esc(sliceText)}">${esc(sliceText)}</td>
                  </tr>`;
                })
                .join("")}</tbody>
            </table>
          </div>
        </div>`
      : "";

    const budgetsHtml = run.budget?.checks?.length
      ? `<div class="prof-auto-checks">
          ${run.budget.checks
            .map(
              (c) => `<span class="prof-check-pill ${c.passed ? "pass" : c.status === "warn" ? "warn" : "fail"}">${c.passed ? "✓" : "✗"} ${esc(c.label)} ${c.actual}${esc(c.unit)} / ${c.limit}${esc(c.unit)}</span>`
            )
            .join("")}
        </div>`
      : "";

    return `
      <div class="prof-auto-rep-head">
        <div class="prof-auto-rep-title">
          <strong>${esc(run.scenarioName || run.label)}</strong>
          <span class="prof-budget-pill status-${esc(budgetStatus)}">${esc(budgetStatus.toUpperCase())}</span>
          ${isBaseline ? `<span class="prof-base-pill">★ BASELINE</span>` : ""}
          ${run.trigger === "auto_anomaly" ? `<span class="prof-auto-tag">AUTO</span>` : ""}
        </div>
        <div class="prof-muted">${esc(shortPkgName(run.packageName))} · ${s.iterations || 1}× · ${run.elapsedSec || 0}s · ${fmtTime(run.ts)}</div>
      </div>

      <div class="prof-auto-rep-actions">
        <button type="button" class="prof-mini-btn ${isBaseline ? "tonal" : ""}" data-auto-base="${esc(run.id)}">${isBaseline ? "★ Baseline" : "Set Baseline"}</button>
        ${hasScenarioBase ? `<button type="button" class="prof-mini-btn tonal" data-auto-rerun="${esc(run.scenarioId)}">Re-run &amp; Diff</button>` : ""}
        ${run.tracePath ? `<button type="button" class="prof-mini-btn tonal" data-open-perfetto="${esc(run.tracePath)}">Perfetto UI</button>` : ""}
        ${run.tracePath ? `<button type="button" class="prof-mini-btn" data-open-cap="${esc(run.tracePath)}" data-reveal="1">Reveal</button>` : ""}
        <button type="button" class="prof-mini-btn" data-attach-auto="${esc(run.id)}">Attach</button>
      </div>

      ${
        kpis.length
          ? `<div class="prof-auto-kpis">
              ${kpis
                .map(
                  (k) => `<div class="prof-auto-kpi">
                    <div class="prof-auto-kpi-top"><span class="prof-kpi-label">${esc(k.label)}</span>${k.delta}</div>
                    <div class="prof-auto-kpi-val">${esc(k.val)}</div>
                    <div class="prof-kpi-sub">${esc(k.sub)}</div>
                  </div>`
                )
                .join("")}
            </div>`
          : ""
      }

      ${budgetsHtml}
      ${diffHtml}
      ${startupBarsHtml}
      ${bottlenecksHtml}
      ${worstFramesHtml}
    `;
  }

  function renderAutomationView() {
    if (!isAndroid || !el.autoPane) return;

    // Sync scenario selector options cleanly
    const sig = `${st.selectedScenarioId}|${st.autoScenarios.map((s) => `${s.id}:${s.name}:${st.autoBaselines[s.id] || ""}`).join(",")}`;
    if (sig !== st.lastAutoScenarioSig && autoScenarioSelect) {
      st.lastAutoScenarioSig = sig;
      if (st.autoScenarios.length && !st.autoScenarios.some((s) => s.id === st.selectedScenarioId)) {
        st.selectedScenarioId = st.autoScenarios[0].id;
      }
      autoScenarioSelect.setOptions(buildScenarioOptions(), st.selectedScenarioId);
    }

    const curScenario = st.autoScenarios.find((s) => s.id === st.selectedScenarioId) || null;
    if (el.autoDelScenarioBtn) {
      el.autoDelScenarioBtn.classList.toggle("hidden", !curScenario || Boolean(curScenario.builtin));
    }

    // Active run progress & Run/Cancel CTA
    const active = st.autoActiveRun;
    if (el.autoRunBtn) {
      el.autoRunBtn.classList.toggle("recording", Boolean(active));
      el.autoRunDot?.classList.toggle("hidden", !active);
      el.autoRunLabel.textContent = active ? "Cancel" : "Run";
    }
    if (el.autoProgress) {
      el.autoProgress.classList.toggle("hidden", !active);
      if (active) {
        el.autoProgPhase.textContent = active.phase || "Running…";
        el.autoProgTime.textContent = `${Math.max(0, Math.round((Date.now() - (active.startedAt || Date.now())) / 1000))}s`;
        const total = Math.max(1, active.totalIterations || 1);
        const stepFrac = active.totalSteps ? (active.stepIndex || 0) / active.totalSteps : 0.5;
        const pct = Math.min(96, Math.max(8, Math.round((((Math.max(1, active.iteration || 1) - 1) + stepFrac) / total) * 100)));
        el.autoProgFill.style.width = `${pct}%`;
      }
    }

    // Auto-Trigger pill & panel state
    const trig = st.autoTrigger || {};
    if (el.autoTrigPill) {
      el.autoTrigPill.classList.toggle("tonal", Boolean(trig.enabled));
      el.autoTrigDot?.classList.toggle("on", Boolean(trig.enabled));
      el.autoTrigLabel.textContent = trig.enabled ? `Auto-Trigger: On` : "Auto-Trigger: Off";
    }
    if (el.autoTrigPanel) {
      el.autoTrigPanel.classList.toggle("hidden", !st.autoTriggerOpen);
      if (el.autoTrigToggleBtn) {
        el.autoTrigToggleBtn.textContent = trig.enabled ? "Disable" : "Enable";
        el.autoTrigToggleBtn.classList.toggle("tonal", !trig.enabled);
        el.autoTrigToggleBtn.classList.toggle("danger", Boolean(trig.enabled));
      }
      if (el.autoTrigMeta) {
        el.autoTrigMeta.textContent = trig.triggerCount ? `${trig.triggerCount} auto-captures recorded` : "Idle · waits for live anomalies";
      }
      // Sync input values only when not focused so typing isn't clobbered by 1Hz poll
      const syncInp = (inp, val) => {
        if (inp && document.activeElement !== inp && val !== undefined) inp.value = String(val);
      };
      syncInp(el.trigJank, trig.jankPctThreshold);
      syncInp(el.trigP95, trig.p95MsThreshold);
      syncInp(el.trigRn, trig.rnJsPctThreshold);
      syncInp(el.trigDur, trig.durationSec);
      syncInp(el.trigCool, trig.cooldownSec);
    }

    // Steps preview collapsible
    if (el.autoStepsBox) {
      el.autoStepsBox.classList.toggle("hidden", !st.autoStepsExpanded);
      el.autoStepsBtn?.classList.toggle("tonal", st.autoStepsExpanded);
      if (st.autoStepsExpanded && curScenario) {
        const pre = curScenario.preSteps || [];
        const main = curScenario.steps || [];
        el.autoStepsBox.innerHTML = `
          <div class="prof-auto-steps-desc">${esc(curScenario.description || "Custom Perfetto benchmark flow.")}</div>
          ${
            pre.length
              ? `<div class="prof-steps-row"><span class="prof-muted">Pre:</span>${pre.map((s) => `<span class="prof-step-chip kind-${esc(s.type)}">${esc(formatStepChip(s))}</span>`).join("")}</div>`
              : ""
          }
          <div class="prof-steps-row"><span class="prof-muted">Trace (${esc(curScenario.tracePreset)}):</span>${main.map((s) => `<span class="prof-step-chip kind-${esc(s.type)}">${esc(formatStepChip(s))}</span>`).join("")}</div>
        `;
      }
    }

    // Import JSON collapsible
    if (el.autoImportBox) {
      el.autoImportBox.classList.toggle("hidden", !st.autoImportOpen);
      el.autoImportBtn?.classList.toggle("tonal", st.autoImportOpen);
    }

    syncMacroUI();

    // Auto-select latest completed run when a new run lands
    if (st.autoRuns.length && (!st.selectedAutoRunId || !st.autoRuns.some((r) => r.id === st.selectedAutoRunId))) {
      st.selectedAutoRunId = st.autoRuns[0].id;
    }
    const selRun = st.autoRuns.find((r) => r.id === st.selectedAutoRunId) || st.autoRuns[0] || null;
    if (el.autoReport) {
      el.autoReport.innerHTML = renderAutoDiagnosticReport(selRun);
    }

    // History list
    if (el.autoRunsMeta) {
      el.autoRunsMeta.textContent = `${st.autoRuns.length} run${st.autoRuns.length === 1 ? "" : "s"}`;
    }
    if (el.autoRunList) {
      el.autoRunList.innerHTML = st.autoRuns.length
        ? st.autoRuns
            .map((r) => {
              const s = r.summary || {};
              const isBase = st.autoBaselines[r.scenarioId] === r.id;
              const bStatus = String(r.budget?.status || "info").toLowerCase();
              const kpiStr = [
                s.ttidMs != null ? `TTID ${s.ttidMs}ms` : null,
                s.jankyPct != null ? `Jank ${s.jankyPct}%` : null,
                s.p95Ms != null ? `P95 ${s.p95Ms}ms` : null,
                s.peakRssMB != null ? fmtMB(s.peakRssMB) : null,
              ]
                .filter(Boolean)
                .join(" · ");
              return `<div class="prof-cap-row ${selRun && selRun.id === r.id ? "active" : ""}" data-select-autorun="${esc(r.id)}">
                <div class="prof-cap-info">
                  <div class="prof-autorun-row-head">
                    <strong>${esc(r.scenarioName || r.label)}</strong>
                    <span class="prof-budget-pill status-${esc(bStatus)}">${esc(bStatus.toUpperCase())}</span>
                    ${isBase ? `<span class="prof-base-pill">★</span>` : ""}
                    ${r.trigger === "auto_anomaly" ? `<span class="prof-auto-tag">AUTO</span>` : ""}
                  </div>
                  <span>${esc(shortPkgName(r.packageName))} · ${kpiStr || `${r.elapsedSec || 0}s`} · ${fmtTime(r.ts)}</span>
                </div>
                <div class="prof-cap-actions">
                  <button type="button" class="prof-mini-btn danger" data-del-autorun="${esc(r.id)}" aria-label="Delete run">×</button>
                </div>
              </div>`;
            })
            .join("")
        : `<div class="prof-empty-sm">No automated benchmark runs yet.</div>`;
    }
  }

  function renderSystemView() {
    if (isAndroid && el.autoPane && el.manualPane) {
      const isAuto = st.sysMode === "automation";
      el.autoPane.classList.toggle("hidden", !isAuto);
      el.manualPane.classList.toggle("hidden", isAuto);
      container.querySelectorAll("[data-sys-mode]").forEach((b) => {
        b.classList.toggle("active", b.dataset.sysMode === st.sysMode);
      });
      if (isAuto) renderAutomationView();
    }

    const rec = st.recordings.system;
    el.sysRecBtn.classList.toggle("recording", Boolean(rec));
    el.sysRecBtn.disabled = Boolean(rec?.finalizing);
    el.sysRecLabel.textContent = rec
      ? rec.finalizing
        ? "Pulling…"
        : `Stop (${Math.max(1, Math.round((Date.now() - rec.startedAt) / 1000))}s / ${rec.durationSec}s)`
      : "Record";

    const sysCaps = st.captures.filter((c) => c.kind === "system");
    el.sysCapList.innerHTML = sysCaps.length
      ? sysCaps
          .map((c) => {
            const topB = c.analysis?.bottlenecks?.[0];
            const sqlLine = c.analysis?.ok
              ? [
                  c.analysis.startup?.detected ? `TTID ${c.analysis.startup.ttidMs}ms` : null,
                  c.analysis.frames?.totalFrames ? `Jank ${c.analysis.frames.jankyPct}% · P95 ${c.analysis.frames.p95Ms}ms` : null,
                  topB ? topB.title : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "";
            return `<div class="prof-cap-row">
              <div class="prof-cap-info">
                <strong>${esc(c.preset || c.engine)} · ${esc(shortPkgName(c.packageName))}</strong>
                <span>${c.durationSec}s · ${fmtKB(c.sizeKB)} · Avg CPU ${c.summary?.avgCpuPct ?? 0}% · Peak ${fmtMB(c.summary?.peakMemMB || 0)}${c.summary?.jankyPct != null ? ` · Jank ${c.summary.jankyPct}%` : ""} · ${fmtTime(c.ts)}</span>
                ${sqlLine ? `<span class="prof-sql-hint">${esc(sqlLine)}</span>` : ""}
                ${c.schemas?.length ? `<span class="prof-schemas">Tables: ${esc(c.schemas.slice(0, 5).join(", "))}</span>` : ""}
              </div>
              <div class="prof-cap-actions">
                ${
                  isAndroid && c.filePath
                    ? `<button type="button" class="prof-mini-btn tonal" data-open-perfetto="${esc(c.filePath)}">Perfetto UI</button>`
                    : ""
                }
                ${
                  !isAndroid && c.filePath
                    ? `<button type="button" class="prof-mini-btn tonal" data-open-cap="${esc(c.filePath)}">Instruments</button>`
                    : ""
                }
                ${c.filePath ? `<button type="button" class="prof-mini-btn" data-open-cap="${esc(c.filePath)}" data-reveal="1">Reveal</button>` : ""}
                <button type="button" class="prof-mini-btn" data-attach-sys="${esc(c.id)}">Attach</button>
                <button type="button" class="prof-mini-btn danger" data-del-cap="${esc(c.id)}" aria-label="Delete trace">×</button>
              </div>
            </div>`;
          })
          .join("")
      : `<div class="prof-empty-sm">No ${isAndroid ? "Perfetto" : "Xcode Instruments"} traces recorded yet.</div>`;
  }

  function round1Diff(v) {
    return Math.round(v * 10) / 10;
  }

  function applyPollData(data) {
    if (!data) return;
    st.live = Boolean(data.running);
    el.liveBtn.classList.toggle("active", st.live);
    el.liveLabel.textContent = st.live ? "Live" : "Paused";
    onLiveChange?.(st.live);

    if (data.hardware) st.hardware = data.hardware;
    if (Array.isArray(data.processes)) st.processes = data.processes;
    if (data.resolvedPackage !== undefined) st.resolvedPackage = data.resolvedPackage;
    if (data.resolvedPid !== undefined) st.resolvedPid = data.resolvedPid;
    if (data.targetCapabilities !== undefined) st.targetCapabilities = data.targetCapabilities;
    if (Array.isArray(data.events)) st.events = data.events;
    if (Array.isArray(data.anomalies)) st.anomalies = data.anomalies;
    if (data.recordings) st.recordings = data.recordings;
    if (Array.isArray(data.captures)) st.captures = data.captures;
    if (isAndroid && data.automation) {
      const prevFirstId = st.autoRuns[0]?.id || null;
      if (Array.isArray(data.automation.scenarios)) st.autoScenarios = data.automation.scenarios;
      if (data.automation.baselines) st.autoBaselines = data.automation.baselines;
      if (Array.isArray(data.automation.runs)) st.autoRuns = data.automation.runs;
      st.autoActiveRun = data.automation.activeRun || null;
      if (data.automation.autoTrigger) st.autoTrigger = data.automation.autoTrigger;
      // Auto-focus newly completed automation run
      if (st.autoRuns.length && st.autoRuns[0].id !== prevFirstId && prevFirstId !== null) {
        st.selectedAutoRunId = st.autoRuns[0].id;
      }
    }

    if (Array.isArray(data.samples) && data.samples.length) {
      for (const s of data.samples) {
        if (!st.samples.length || s.seq > st.samples[st.samples.length - 1].seq) {
          st.samples.push(s);
        }
      }
      if (st.samples.length > 360) st.samples.splice(0, st.samples.length - 360);
      st.latestSeq = st.samples[st.samples.length - 1].seq;
    }

    renderMonitor();
    if (st.subview === "cpu") renderCpuView();
    if (st.subview === "memory") renderMemoryView();
    if (st.subview === "system") renderSystemView();
  }

  async function pollOnce() {
    if (st.polling) return;
    st.polling = true;
    try {
      const res = await callProfiler("poll", { sinceSeq: st.latestSeq });
      applyPollData(res);
    } catch {
      // ignore transient poll errors
    } finally {
      st.polling = false;
    }
  }

  function ensurePollLoop() {
    if (st.pollTimer) return;
    st.pollTimer = setInterval(() => {
      if (!st.open && !st.hudPinned && !st.recordings.cpu && !st.recordings.system && !st.autoActiveRun) {
        clearInterval(st.pollTimer);
        st.pollTimer = null;
        return;
      }
      pollOnce();
    }, 1000);
  }

  async function startLive() {
    try {
      const res = await callProfiler("start", { packageName: st.targetPackage, intervalMs: 1000 });
      applyPollData(res);
      ensurePollLoop();
    } catch (e) {
      showToast?.(e?.message || "Failed to start profiler", 2800);
    }
  }

  async function stopLive() {
    try {
      await callProfiler("stop", {});
      st.live = false;
      el.liveBtn.classList.remove("active");
      el.liveLabel.textContent = "Paused";
      onLiveChange?.(false);
    } catch {}
  }

  function buildAttachSummary(mode = "monitor", sysCapId = null) {
    const hw = st.hardware || {};
    const latest = st.samples[st.samples.length - 1];
    const lines = [
      `# ${isAndroid ? "Android" : "iOS Simulator"} Profiler Report (${hw.model || "Device"})`,
      `- Target: ${st.resolvedPackage || st.targetPackage}${st.resolvedPid ? ` (PID ${st.resolvedPid})` : ""}`,
      `- Environment: ${hw.connectionType || platform} · ${hw.soc || ""} · ${hw.abi || ""} · RAM ${fmtMB(hw.totalRamMB || 0)}`,
    ];

    if (mode === "cpu") {
      const cur = st.captures.find((c) => c.kind === "cpu" && c.id === st.selectedCpuCaptureId) || st.captures.find((c) => c.kind === "cpu");
      if (cur) {
        lines.push(`- CPU Capture: ${cur.engine}, ${cur.durationSec}s, ${cur.sampleCount || 0} samples`);
        if (cur.hotFunctions?.length) {
          lines.push("\n## Top Hot Functions (Bottom-Up)");
          for (const f of cur.hotFunctions.slice(0, 15)) {
            lines.push(`- [${f.category}] ${f.name} — Self ${f.selfPct}% | Total ${f.totalPct}%`);
          }
        }
      }
    } else if (mode === "memory") {
      const memCaps = st.captures.filter((c) => c.kind === "memory");
      const snapB = memCaps.find((c) => c.id === st.selectedMemB) || memCaps[0];
      const snapA = st.selectedMemA ? memCaps.find((c) => c.id === st.selectedMemA) : null;
      if (snapB) {
        const m = snapB.meminfo || {};
        lines.push(`- Memory Snapshot (${snapB.packageName}): Total ${fmtMB((m.totalPssKB || 0) / 1024)} (Java/JS ${fmtKB(m.javaHeapKB)}, Native ${fmtKB(m.nativeHeapKB)}, Graphics ${fmtKB(m.graphicsKB)}, Code ${fmtKB(m.codeKB)})`);
        if (snapA) {
          const dMB = round1Diff(((m.totalPssKB || 0) - (snapA.meminfo?.totalPssKB || 0)) / 1024);
          lines.push(`- Snapshot Diff (A → B): ${dMB >= 0 ? "+" : ""}${dMB} MB`);
        }
        if (snapB.hprof?.suspects?.length) {
          lines.push("\n## Suspected Leaks");
          for (const s of snapB.hprof.suspects.slice(0, 10)) {
            lines.push(`- ${s.name} (${s.count}×, ${fmtKB(s.shallowKB)}): ${s.reason}`);
          }
        }
        if (snapB.hprof?.topClasses?.length) {
          lines.push("\n## Top Heap Classes");
          for (const c of snapB.hprof.topClasses.slice(0, 15)) {
            lines.push(`- ${c.name}: ${c.count} instances (${fmtKB(c.shallowKB)})`);
          }
        }
      }
    } else if (mode === "automation" && sysCapId) {
      const run = st.autoRuns.find((r) => r.id === sysCapId) || st.autoRuns[0];
      if (run) {
        const s = run.summary || {};
        lines.push(`- Scenario: **${run.scenarioName}** (${run.tracePreset}, ${s.iterations || 1}×, elapsed ${run.elapsedSec}s)`);
        lines.push(`- Budget Verdict: **${String(run.budget?.status || "info").toUpperCase()}**`);
        if (run.tracePath) lines.push(`- Trace File: \`${run.tracePath}\` (${fmtKB(run.sizeKB || 0)})`);
        lines.push("\n## Aggregated PerfettoSQL Metrics (Median)");
        if (s.ttidMs != null) lines.push(`- Startup TTID: ${s.ttidMs}ms (${s.startupType || "cold"})`);
        if (s.jankyPct != null) lines.push(`- Frame Jank: ${s.jankyPct}% (${s.jankyFrames}/${s.totalFrames} frames · ${s.fps ?? 0} fps)`);
        if (s.p95Ms != null) lines.push(`- Frame Time: P50 ${s.p50Ms ?? "-"}ms · P90 ${s.p90Ms ?? "-"}ms · P95 ${s.p95Ms}ms · P99 ${s.p99Ms ?? "-"}ms`);
        if (s.mainStallMaxMs != null) lines.push(`- Max Main Thread Stall: ${s.mainStallMaxMs}ms · Sync Binder IPC: ${s.binderMainTotalMs ?? 0}ms · GC: ${s.gcTotalMs ?? 0}ms`);
        if (s.rnDetected) lines.push(`- React Native JS Stall Max: ${s.rnJsStallMaxMs ?? 0}ms`);
        if (s.peakRssMB != null) lines.push(`- Peak Process RSS: ${fmtMB(s.peakRssMB)}${s.deltaRssMB != null ? ` (Δ ${s.deltaRssMB >= 0 ? "+" : ""}${s.deltaRssMB} MB)` : ""}`);
        if (run.diff?.rows?.length) {
          lines.push(`\n## Before vs After Regression Diff (${String(run.diff.verdict).toUpperCase()})`);
          for (const r of run.diff.rows) {
            const sign = r.delta > 0 ? "+" : "";
            lines.push(`- ${r.label}: ${r.baseline}${r.unit} → ${r.candidate}${r.unit} (${sign}${r.delta}${r.unit} / ${sign}${r.deltaPct}%, ${r.status})`);
          }
        }
        if (run.startup?.breakdowns?.length) {
          lines.push("\n## Startup Breakdown");
          for (const b of run.startup.breakdowns.slice(0, 6)) {
            lines.push(`- ${b.reason}: ${b.ms}ms (${b.pct}%)`);
          }
        }
        if (run.bottlenecks?.length) {
          lines.push("\n## Top Ranked Bottlenecks");
          for (const b of run.bottlenecks.slice(0, 6)) {
            lines.push(`- [${String(b.severity || "info").toUpperCase()}] ${b.title}: ${b.detail}`);
          }
        }
        if (run.worstFrames?.length) {
          lines.push("\n## Worst Janky Frames");
          for (const wf of run.worstFrames.slice(0, 5)) {
            lines.push(`- @ ${wf.tsRelMs}ms (${wf.durMs}ms, ${wf.jankType}): ${wf.topRnSlice || wf.topMainSlice || wf.topRenderSlice || "n/a"}`);
          }
        }
        return {
          label: `Perfetto Auto · ${run.scenarioName} (${String(run.budget?.status || "done").toUpperCase()})`,
          description: `Automated PerfettoSQL benchmark & regression report for ${run.packageName}`,
          text: lines.join("\n"),
        };
      }
    } else if (mode === "system" && sysCapId) {
      const c = st.captures.find((x) => x.id === sysCapId);
      if (c) {
        lines.push(`- Trace: ${c.engine} (${c.preset}), ${c.durationSec}s, ${fmtKB(c.sizeKB)}, file: ${c.filePath || "n/a"}`);
        if (c.summary) {
          lines.push(`- Window Metrics: Avg CPU ${c.summary.avgCpuPct}%, Peak CPU ${c.summary.peakCpuPct}%, Peak RAM ${fmtMB(c.summary.peakMemMB || 0)}${c.summary.jankyPct != null ? `, Jank ${c.summary.jankyPct}%, P95 ${c.summary.p95Ms}ms` : ""}`);
        }
        if (c.analysis?.bottlenecks?.length) {
          lines.push("\n## PerfettoSQL Bottlenecks");
          for (const b of c.analysis.bottlenecks.slice(0, 5)) {
            lines.push(`- [${String(b.severity || "info").toUpperCase()}] ${b.title}: ${b.detail}`);
          }
        }
      }
    } else if (latest) {
      const win = st.samples.slice(-Math.min(st.samples.length, st.windowSec));
      const avgCpu = (win.reduce((a, s) => a + (s.cpu?.appPct || 0), 0) / win.length).toFixed(1);
      const peakCpu = Math.max(...win.map((s) => s.cpu?.appPct || 0)).toFixed(1);
      const peakMem = Math.max(...win.map((s) => s.memory?.appPssMB || 0)).toFixed(1);
      lines.push(`- Live Window (${win.length}s): App CPU avg ${avgCpu}% / peak ${peakCpu}% · Peak RAM ${peakMem} MB · RN detected: ${latest.cpu?.rnDetected ? `yes (JS thread ${latest.cpu.rnJsThreadPct}%)` : "no"}`);
      if (isAndroid) {
        const g = latest.graphics || {};
        lines.push(`- Graphics: ${g.fps || 0} fps · Jank ${g.jankyPct || 0}% · P50/P90/P95/P99 = ${g.p50}/${g.p90}/${g.p95}/${g.p99}ms${g.gpuBusyPct != null ? ` · GPU ${g.gpuBusyPct}%` : ""}`);
        lines.push(`- Battery & Thermal: ${latest.battery?.level ?? "?"}% · ${latest.thermal?.primaryTempC ?? "?"}°C (${latest.thermal?.statusLabel || "Nominal"})${latest.battery?.currentMa ? ` · ${latest.battery.currentMa}mA` : ""}`);
      } else {
        lines.push(`- Energy & Disk: ${latest.battery?.energyLabel || "Low"} (${latest.battery?.wakeupsPerSec || 0} wakeups/s) · Disk R ${fmtRate(latest.storage?.readKBps || 0)} / W ${fmtRate(latest.storage?.writeKBps || 0)}`);
      }
      if (st.anomalies.length) {
        lines.push("\n## Detected Anomalies");
        for (const a of st.anomalies) lines.push(`- [${a.severity.toUpperCase()}] ${a.title}: ${a.detail}`);
      }
      if (latest.threads?.length) {
        lines.push("\n## Top Active Threads");
        for (const t of latest.threads.slice(0, 8)) {
          lines.push(`- [${t.role}] ${t.name} (TID ${t.tid}): ${t.cpuPct}% (${t.state})`);
        }
      }
    }

    return {
      label: `${isAndroid ? "Android" : "iOS"} Profiler (${st.resolvedPackage || hw.model || "Live"})`,
      description: `Hardware & App performance telemetry (${mode})`,
      text: lines.join("\n"),
    };
  }

  // Event delegation
  container.addEventListener("click", async (e) => {
    const subBtn = e.target.closest("[data-prof-view]");
    if (subBtn) {
      st.subview = subBtn.dataset.profView;
      container.querySelectorAll("[data-prof-view]").forEach((b) => {
        const active = b.dataset.profView === st.subview;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      });
      container.querySelectorAll("[data-prof-panel]").forEach((p) => {
        p.classList.toggle("hidden", p.dataset.profPanel !== st.subview);
      });
      if (st.subview === "monitor") resizeCharts();
      else clearChartHover();
      if (st.subview === "cpu") renderCpuView();
      if (st.subview === "memory") renderMemoryView();
      if (st.subview === "system") renderSystemView();
      return;
    }

    const winBtn = e.target.closest("[data-prof-win]");
    if (winBtn) {
      st.windowSec = Number(winBtn.dataset.profWin) || 60;
      container.querySelectorAll("[data-prof-win]").forEach((b) => b.classList.toggle("active", b === winBtn));
      updateChartsData();
      return;
    }

    const engBtn = e.target.closest("[data-cpu-eng]");
    if (engBtn) {
      st.cpuEngine = engBtn.dataset.cpuEng;
      container.querySelectorAll("[data-cpu-eng]").forEach((b) => b.classList.toggle("active", b === engBtn));
      return;
    }

    const durBtn = e.target.closest("[data-cpu-dur]");
    if (durBtn) {
      st.cpuDuration = Number(durBtn.dataset.cpuDur) || 6;
      container.querySelectorAll("[data-cpu-dur]").forEach((b) => b.classList.toggle("active", b === durBtn));
      return;
    }

    const sysDurBtn = e.target.closest("[data-sys-dur]");
    if (sysDurBtn) {
      st.sysDuration = Number(sysDurBtn.dataset.sysDur) || 8;
      container.querySelectorAll("[data-sys-dur]").forEach((b) => b.classList.toggle("active", b === sysDurBtn));
      return;
    }

    const sysModeBtn = e.target.closest("[data-sys-mode]");
    if (sysModeBtn) {
      st.sysMode = sysModeBtn.dataset.sysMode || "automation";
      renderSystemView();
      return;
    }

    const autoIterBtn = e.target.closest("[data-auto-iter]");
    if (autoIterBtn) {
      st.autoIterations = Number(autoIterBtn.dataset.autoIter) || 1;
      container.querySelectorAll("[data-auto-iter]").forEach((b) => b.classList.toggle("active", b === autoIterBtn));
      return;
    }

    const macroPresetBtn = e.target.closest("[data-macro-preset]");
    if (macroPresetBtn) {
      st.macroPreset = macroPresetBtn.dataset.macroPreset || "ui_jank";
      container.querySelectorAll("[data-macro-preset]").forEach((b) => b.classList.toggle("active", b === macroPresetBtn));
      return;
    }

    const selAutoRun = e.target.closest("[data-select-autorun]");
    if (selAutoRun && !e.target.closest("button")) {
      st.selectedAutoRunId = selAutoRun.dataset.selectAutorun;
      renderAutomationView();
      return;
    }

    const delAutoRun = e.target.closest("[data-del-autorun]");
    if (delAutoRun) {
      await callProfiler("auto_delete_run", { runId: delAutoRun.dataset.delAutorun }).catch(() => {});
      await pollOnce();
      return;
    }

    const autoBaseBtn = e.target.closest("[data-auto-base]");
    if (autoBaseBtn) {
      const runId = autoBaseBtn.dataset.autoBase;
      const run = st.autoRuns.find((r) => r.id === runId);
      try {
        await callProfiler("auto_set_baseline", { scenarioId: run?.scenarioId, runId });
        showToast?.(`Pinned "${run?.scenarioName || "run"}" as Baseline`);
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Failed to set baseline", 2600);
      }
      return;
    }

    const autoRerunBtn = e.target.closest("[data-auto-rerun]");
    if (autoRerunBtn) {
      const scId = autoRerunBtn.dataset.autoRerun;
      try {
        await callProfiler("auto_run", {
          scenarioId: scId,
          packageName: st.targetPackage,
          iterations: st.autoIterations,
          compareToBaseline: true,
          background: true,
        });
        ensurePollLoop();
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Failed to start benchmark", 3000);
      }
      return;
    }

    const attachAuto = e.target.closest("[data-attach-auto]");
    if (attachAuto) {
      onAttachToChat?.(buildAttachSummary("automation", attachAuto.dataset.attachAuto));
      return;
    }

    const selCpu = e.target.closest("[data-select-cpu]");
    if (selCpu && !e.target.closest("button")) {
      st.selectedCpuCaptureId = selCpu.dataset.selectCpu;
      renderCpuView();
      return;
    }

    const openPerf = e.target.closest("[data-open-perfetto]");
    if (openPerf) {
      const fp = openPerf.dataset.openPerfetto;
      await callProfiler("open_trace", { filePath: fp, reveal: true }).catch(() => {});
      onOpenExternalUrl?.("https://ui.perfetto.dev");
      showToast?.("Revealed .perfetto-trace — drag it onto ui.perfetto.dev", 3200);
      return;
    }

    const openCap = e.target.closest("[data-open-cap]");
    if (openCap) {
      const fp = openCap.dataset.openCap;
      const isReveal = openCap.dataset.reveal === "1";
      const fileName = fp ? fp.split("/").pop() : "capture";
      try {
        const res = await callProfiler("open_trace", { filePath: fp, reveal: isReveal });
        showToast?.(
          res?.revealed || isReveal ? `Revealed ${fileName} in Finder` : `Opened ${fileName}`,
          2400
        );
      } catch (err) {
        showToast?.(err?.message || "Failed to open trace", 2600);
      }
      return;
    }

    const delCap = e.target.closest("[data-del-cap]");
    if (delCap) {
      await callProfiler("delete_capture", { id: delCap.dataset.delCap }).catch(() => {});
      await pollOnce();
      return;
    }

    const attachSys = e.target.closest("[data-attach-sys]");
    if (attachSys) {
      onAttachToChat?.(buildAttachSummary("system", attachSys.dataset.attachSys));
      return;
    }

    const actBtn = e.target.closest("[data-prof-act]");
    if (!actBtn) return;
    const act = actBtn.dataset.profAct;

    if (act === "toggle-live") {
      if (st.live) await stopLive();
      else await startLive();
    } else if (act === "toggle-hud") {
      st.hudPinned = !st.hudPinned;
      el.hudBtn.classList.toggle("active", st.hudPinned);
      if (st.hudPinned && !st.live) await startLive();
      renderHud(st.samples[st.samples.length - 1]);
    } else if (act === "clear") {
      st.samples = [];
      st.events = [];
      st.anomalies = [];
      st.latestSeq = 0;
      await callProfiler("clear", {}).catch(() => {});
      if (charts.cpu) buildCharts();
      renderMonitor();
    } else if (act === "toggle-hw") {
      st.hwExpanded = !st.hwExpanded;
      el.hwGrid.classList.toggle("hidden", !st.hwExpanded);
      el.hwToggle.setAttribute("aria-expanded", String(st.hwExpanded));
    } else if (act === "attach") {
      onAttachToChat?.(buildAttachSummary(st.subview));
    } else if (act === "attach-cpu") {
      onAttachToChat?.(buildAttachSummary("cpu"));
    } else if (act === "attach-mem") {
      onAttachToChat?.(buildAttachSummary("memory"));
    } else if (act === "flame-reset") {
      flame.resetZoom();
    } else if (act === "flame-clear") {
      el.flameSearch.value = "";
      el.flameClear.classList.add("hidden");
      flame.setSearch("");
      el.flameSearch.focus();
    } else if (act === "rec-cpu") {
      try {
        if (st.recordings.cpu) {
          showToast?.("Finalizing CPU Flame Graph…");
          const res = await callProfiler("cpu_trace_stop", {});
          if (res?.capture?.id) st.selectedCpuCaptureId = res.capture.id;
        } else {
          await callProfiler("cpu_trace_start", {
            packageName: st.targetPackage,
            engine: st.cpuEngine,
            durationSec: st.cpuDuration,
          });
          ensurePollLoop();
        }
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "CPU trace failed", 3000);
      }
    } else if (act === "mem-snap") {
      el.memSnapBtn.disabled = true;
      el.memSnapStatus.textContent = "Capturing heap & leaks…";
      try {
        const res = await callProfiler("memory_snapshot", { packageName: st.targetPackage, includeHeap: true });
        if (res?.capture?.id) {
          st.selectedMemA = st.selectedMemB || "";
          st.selectedMemB = res.capture.id;
          st.lastMemSig = "";
        }
        await pollOnce();
        el.memSnapStatus.textContent = "Captured";
      } catch (err) {
        el.memSnapStatus.textContent = "";
        showToast?.(err?.message || "Memory snapshot failed", 3000);
      } finally {
        el.memSnapBtn.disabled = false;
      }
    } else if (act === "force-gc") {
      try {
        await callProfiler("force_gc", { packageName: st.targetPackage });
        showToast?.(isAndroid ? "Triggered ART GC" : "Triggered iOS Memory Warning");
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "GC failed", 2400);
      }
    } else if (act === "rec-sys") {
      try {
        if (st.recordings.system) {
          showToast?.("Pulling trace bundle…");
          await callProfiler("system_trace_stop", {});
        } else {
          await callProfiler("system_trace_start", {
            packageName: st.targetPackage,
            preset: sysPresetSelect.getValue() || st.sysPreset,
            durationSec: st.sysDuration,
          });
          ensurePollLoop();
        }
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "System trace failed", 3000);
      }
    } else if (act === "auto-run") {
      try {
        if (st.autoActiveRun) {
          showToast?.("Cancelling automation run…");
          await callProfiler("auto_cancel", {});
        } else {
          const scId = autoScenarioSelect?.getValue() || st.selectedScenarioId;
          await callProfiler("auto_run", {
            scenarioId: scId,
            packageName: st.targetPackage,
            iterations: st.autoIterations,
            compareToBaseline: true,
            background: true,
          });
          ensurePollLoop();
        }
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Automation failed", 3000);
      }
    } else if (act === "macro-toggle") {
      if (st.macroRecording) {
        st.macroRecording = false;
        st.macroReviewing = st.macroSteps.length > 0;
        onMacroRecordingChange?.(false);
        if (!st.macroSteps.length) showToast?.("No interactions recorded", 1800);
        else showToast?.(`Captured ${st.macroSteps.length} steps — name & save flow`, 2400);
      } else {
        st.macroRecording = true;
        st.macroReviewing = false;
        st.macroSteps = [];
        st.macroLastStepAt = 0;
        if (el.macroNameInput) el.macroNameInput.value = "";
        onMacroRecordingChange?.(true);
        showToast?.("Macro recording started — tap, swipe or type on screen", 2400);
      }
      syncMacroUI();
    } else if (act === "macro-undo") {
      if (st.macroSteps.length) {
        st.macroSteps.pop();
        if (st.macroSteps.length && st.macroSteps[st.macroSteps.length - 1].type === "wait") {
          st.macroSteps.pop();
        }
        syncMacroUI();
      }
    } else if (act === "macro-discard") {
      st.macroRecording = false;
      st.macroReviewing = false;
      st.macroSteps = [];
      onMacroRecordingChange?.(false);
      syncMacroUI();
    } else if (act === "macro-save") {
      if (!st.macroSteps.length) {
        showToast?.("Record at least one interaction before saving", 2200);
        return;
      }
      const name = (el.macroNameInput?.value || "").trim() || `Recorded Flow ${fmtTime(Date.now())}`;
      try {
        const res = await callProfiler("auto_save_scenario", {
          scenario: {
            schemaVersion: 1,
            name,
            description: `Recorded live macro (${st.macroSteps.filter((s) => s.type !== "wait").length} actions)`,
            platform: "android",
            tracePreset: st.macroPreset,
            defaultIterations: 2,
            preSteps: [],
            steps: [...st.macroSteps, { type: "wait", ms: 400 }],
            budgets: { maxP95Ms: 16.6, maxJankPct: 5, maxMainStallMs: 32 },
          },
        });
        st.macroRecording = false;
        st.macroReviewing = false;
        st.macroSteps = [];
        onMacroRecordingChange?.(false);
        if (res?.scenario?.id) st.selectedScenarioId = res.scenario.id;
        st.lastAutoScenarioSig = "";
        showToast?.(`Saved flow "${name}"`);
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Failed to save flow", 2800);
      }
    } else if (act === "auto-steps-toggle") {
      st.autoStepsExpanded = !st.autoStepsExpanded;
      renderAutomationView();
    } else if (act === "auto-import-toggle") {
      st.autoImportOpen = !st.autoImportOpen;
      renderAutomationView();
    } else if (act === "auto-import-save") {
      const raw = (el.autoImportText?.value || "").trim();
      if (!raw) {
        showToast?.("Paste a Scenario JSON definition first", 2200);
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        const res = await callProfiler("auto_save_scenario", { scenario: parsed });
        st.autoImportOpen = false;
        if (el.autoImportText) el.autoImportText.value = "";
        if (res?.scenario?.id) st.selectedScenarioId = res.scenario.id;
        st.lastAutoScenarioSig = "";
        showToast?.(`Imported "${res?.scenario?.name || "scenario"}"`);
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Invalid Scenario JSON", 3200);
      }
    } else if (act === "auto-export") {
      const sc = st.autoScenarios.find((s) => s.id === st.selectedScenarioId);
      if (!sc) return;
      const jsonStr = JSON.stringify(sc, null, 2);
      try {
        await callProfiler("copy_clipboard", { text: jsonStr });
        showToast?.(`Copied "${sc.name}" JSON to clipboard`);
      } catch {
        try {
          await navigator.clipboard.writeText(jsonStr);
          showToast?.(`Copied "${sc.name}" JSON to clipboard`);
        } catch {
          showToast?.("Clipboard export unavailable", 2400);
        }
      }
    } else if (act === "auto-del-scenario") {
      const sc = st.autoScenarios.find((s) => s.id === st.selectedScenarioId);
      if (!sc || sc.builtin) return;
      try {
        await callProfiler("auto_delete_scenario", { scenarioId: sc.id });
        st.selectedScenarioId = "cold_startup";
        st.lastAutoScenarioSig = "";
        showToast?.(`Deleted flow "${sc.name}"`);
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Failed to delete flow", 2600);
      }
    } else if (act === "toggle-trigger-panel") {
      st.autoTriggerOpen = !st.autoTriggerOpen;
      renderAutomationView();
    } else if (act === "auto-trig-toggle") {
      try {
        const next = !st.autoTrigger?.enabled;
        await callProfiler("auto_trigger_config", { autoTrigger: { enabled: next } });
        showToast?.(next ? "Anomaly Auto-Trigger enabled" : "Anomaly Auto-Trigger disabled");
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Failed to toggle Auto-Trigger", 2600);
      }
    } else if (act === "auto-trig-save") {
      try {
        await callProfiler("auto_trigger_config", {
          autoTrigger: {
            jankPctThreshold: Number(el.trigJank?.value) || 20,
            p95MsThreshold: Number(el.trigP95?.value) || 40,
            rnJsPctThreshold: Number(el.trigRn?.value) || 80,
            durationSec: Number(el.trigDur?.value) || 5,
            cooldownSec: Number(el.trigCool?.value) || 45,
          },
        });
        showToast?.("Saved Auto-Trigger thresholds");
        await pollOnce();
      } catch (err) {
        showToast?.(err?.message || "Failed to save thresholds", 2600);
      }
    }
  });

  el.flameSearch.addEventListener("input", () => {
    const val = el.flameSearch.value;
    el.flameClear.classList.toggle("hidden", !val);
    flame.setSearch(val);
  });

  return {
    async setOpen(open) {
      st.open = Boolean(open);
      if (st.open) {
        if (!charts.cpu) buildCharts();
        else resizeCharts();
        if (!st.live) {
          await startLive();
        } else {
          ensurePollLoop();
          await pollOnce();
        }
      } else if (!st.hudPinned && !st.recordings.cpu && !st.recordings.system) {
        await stopLive();
      }
    },
    onThemeChanged() {
      if (charts.cpu) {
        buildCharts();
        updateChartsData();
      }
      if (st.subview === "cpu") flame.render();
    },
    onDeviceChanged() {
      st.samples = [];
      st.events = [];
      st.anomalies = [];
      st.latestSeq = 0;
      st.hardware = null;
      st.targetCapabilities = null;
      st.lastProcSig = "";
      st.lastMemSig = "";
      if (st.open || st.hudPinned) {
        startLive();
      }
    },
    getState() {
      return st;
    },
    isRecordingMacro() {
      return Boolean(isAndroid && st.macroRecording);
    },
    recordMacroStep(step) {
      if (!isAndroid || !st.macroRecording || !step) return;
      const now = Date.now();
      if (st.macroLastStepAt > 0) {
        const gap = Math.round(now - st.macroLastStepAt);
        if (gap >= 150) {
          st.macroSteps.push({ type: "wait", ms: Math.min(4000, gap) });
        }
      }
      st.macroSteps.push(step);
      st.macroLastStepAt = now;
      syncMacroUI();
    },
  };
}
