import {
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";
import { createHostApp, createHostWebSocket } from "./host_bridge.js";
import {
  NET_METHOD_OPTIONS,
  NET_SORT_OPTIONS,
  NET_STATUS_OPTIONS,
  RESOURCE_TYPE_SHORT,
  buildNetworkEntryAttachPayload,
  classifyEntryResourceType,
  computeNetworkListFingerprint,
  filterAndSortNetworkEntries,
  formatNetworkHeadersText,
  getHeaderCaseInsensitive,
  renderNetworkBodyContent,
} from "./network_inspect.js";
import {
  createInspectorTreeController,
  getNodeBounds,
} from "./inspector_tree.js";
import {
  createVisualReviewController,
  buildReviewBatchMarkdown,
} from "./visual_review.js";
import { createProfilerController } from "./profiler.js";
import { createDataInspectorController } from "./data_inspector.js";
import { createUpdateController } from "./update_ui.js";

const FLAG_KEYFRAME = 0x01;
const FLAG_CONFIG = 0x02;

function readPref(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v !== null ? v : fallback;
  } catch {
    return fallback;
  }
}

function writePref(key, val) {
  try {
    localStorage.setItem(key, String(val));
  } catch {
    // ignore storage errors in restricted webviews
  }
}

const DOCK_AUTO_BOTTOM_THRESHOLD = 740;
const DOCK_DEFAULT_W = 480;
const DOCK_DEFAULT_H = 390;

const state = {
  devices: [],
  activeDevice: null,
  display: { width: 402, height: 874, scale: 3, orientation: "portrait", rotation: 0 },
  apps: [],
  axeReady: true,
  streamInfo: null, // { wsUrl, wsToken, supportedFps, codec }
  streaming: true,
  targetFps: 120,
  streamScale: 0.55,
  transportMode: "idle", // "h264-ws" | "jpeg-fallback" | "idle"
  streamLoopId: 0,
  lastSeq: 0,
  appearance: "dark",
  muted: false,
  statusBarClean: false,
  railWidth: 44,
  railExpanded: false,
  lastExpandedRailWidth: 214,
  railExpandedBeforeDock: null,
  activeDrawer: null, // "logs" | "network" | "apps" | "settings" | null
  settings: null,
  dockMode: readPref("agy_ios_dock_mode", "side") === "bottom" ? "bottom" : "side",
  effectiveDockMode: "side",
  dockWidth: Math.min(960, Math.max(320, Number(readPref("agy_ios_dock_w", DOCK_DEFAULT_W)) || DOCK_DEFAULT_W)),
  dockHeight: Math.min(680, Math.max(190, Number(readPref("agy_ios_dock_h", DOCK_DEFAULT_H)) || DOCK_DEFAULT_H)),
  rotating: false,
  inspectorOpen: false,
  inspectorElements: [],
  inspectorMeta: { appName: null, screenTitle: null },
  hoveredElement: null,
  selectedElement: null,
  attachedElements: [],
  capabilities: {},
  booting: false,
};

const els = {
  root: document.getElementById("root"),
  statusDot: document.getElementById("statusDot"),
  devicePicker: document.getElementById("devicePicker"),
  devicePickerBtn: document.getElementById("devicePickerBtn"),
  devicePickerName: document.getElementById("devicePickerName"),
  devicePickerRuntime: document.getElementById("devicePickerRuntime"),
  deviceMenu: document.getElementById("deviceMenu"),
  deviceSearchInput: document.getElementById("deviceSearchInput"),
  deviceMenuList: document.getElementById("deviceMenuList"),
  refreshBtn: document.getElementById("refreshBtn"),
  profHudPill: document.getElementById("profHudPill"),
  streamMeta: document.getElementById("streamMeta"),
  fpsSegment: document.getElementById("fpsSegment"),
  streamToggleBtn: document.getElementById("streamToggleBtn"),
  pauseIcon: document.getElementById("pauseIcon"),
  playIcon: document.getElementById("playIcon"),
  powerBtn: document.getElementById("powerBtn"),
  emptyState: document.getElementById("emptyState"),
  emptyTitle: document.getElementById("emptyTitle"),
  emptySubtitle: document.getElementById("emptySubtitle"),
  bootPrimaryBtn: document.getElementById("bootPrimaryBtn"),
  deviceShell: document.getElementById("deviceShell"),
  deviceBezelSvg: document.getElementById("deviceBezelSvg"),
  hwButtonsLayer: document.getElementById("hwButtonsLayer"),
  screenFrame: document.getElementById("screenFrame"),
  liveCanvas: document.getElementById("liveCanvas"),
  liveImg: document.getElementById("liveImg"),
  inspectorLayer: document.getElementById("inspectorLayer"),
  inspTooltip: document.getElementById("inspTooltip"),
  fxLayer: document.getElementById("fxLayer"),
  touchDot1: document.getElementById("touchDot1"),
  touchDot2: document.getElementById("touchDot2"),
  pinchCenter: document.getElementById("pinchCenter"),
  coordBadge: document.getElementById("coordBadge"),
  stageSplit: document.getElementById("stageSplit"),
  stageCanvasArea: document.getElementById("stageCanvasArea"),
  dockResizer: document.getElementById("dockResizer"),
  dockPanel: document.getElementById("dockPanel"),
  dockTabs: document.getElementById("dockTabs"),
  dockNetDot: document.getElementById("dockNetDot"),
  dockProfDot: document.getElementById("dockProfDot"),
  btnDockPosition: document.getElementById("btnDockPosition"),
  dockIconBottom: document.getElementById("dockIconBottom"),
  dockIconSide: document.getElementById("dockIconSide"),
  btnDockClose: document.getElementById("btnDockClose"),
  inspectorDock: document.getElementById("inspectorDock"),
  inspectorBar: document.getElementById("inspectorBar"),
  inspRole: document.getElementById("inspRole"),
  inspLabel: document.getElementById("inspLabel"),
  inspMeta: document.getElementById("inspMeta"),
  inspPath: document.getElementById("inspPath"),
  inspParentBtn: document.getElementById("inspParentBtn"),
  inspChildBtn: document.getElementById("inspChildBtn"),
  inspRefreshBtn: document.getElementById("inspRefreshBtn"),
  inspTapBtn: document.getElementById("inspTapBtn"),
  inspAttachBtn: document.getElementById("inspAttachBtn"),
  attachedTray: document.getElementById("attachedTray"),
  attachedList: document.getElementById("attachedList"),
  inspClearBtn: document.getElementById("inspClearBtn"),
  inspectCountBadge: document.getElementById("inspectCountBadge"),
  railResizer: document.getElementById("railResizer"),
  actionRail: document.getElementById("actionRail"),
  btnHome: document.getElementById("btnHome"),
  btnLock: document.getElementById("btnLock"),
  btnRotate: document.getElementById("btnRotate"),
  btnTheme: document.getElementById("btnTheme"),
  themeDarkIcon: document.getElementById("themeDarkIcon"),
  themeLightIcon: document.getElementById("themeLightIcon"),
  themeLabel: document.getElementById("themeLabel"),
  btnVolUp: document.getElementById("btnVolUp"),
  btnVolDown: document.getElementById("btnVolDown"),
  btnMute: document.getElementById("btnMute"),
  muteRingIcon: document.getElementById("muteRingIcon"),
  muteSilentIcon: document.getElementById("muteSilentIcon"),
  muteLabel: document.getElementById("muteLabel"),
  btnInspector: document.getElementById("btnInspector"),
  btnApps: document.getElementById("btnApps"),
  btnLogs: document.getElementById("btnLogs"),
  btnNetwork: document.getElementById("btnNetwork"),
  netRailDot: document.getElementById("netRailDot"),
  btnProfiler: document.getElementById("btnProfiler"),
  profRailDot: document.getElementById("profRailDot"),
  btnData: document.getElementById("btnData"),
  dataCountBadge: document.getElementById("dataCountBadge"),
  btnShot: document.getElementById("btnShot"),
  btnStatusBar: document.getElementById("btnStatusBar"),
  btnAttachCtx: document.getElementById("btnAttachCtx"),
  btnSettings: document.getElementById("btnSettings"),
  btnToggleRail: document.getElementById("btnToggleRail"),
  inspectorDrawer: document.getElementById("inspectorDrawer"),
  inspCountBadge: document.getElementById("inspCountBadge"),
  inspSearchInput: document.getElementById("inspSearchInput"),
  btnInspSearchClear: document.getElementById("btnInspSearchClear"),
  inspModeSeg: document.getElementById("inspModeSeg"),
  btnInspExpandToggle: document.getElementById("btnInspExpandToggle"),
  btnInspMeasure: document.getElementById("btnInspMeasure"),
  btnInspRegion: document.getElementById("btnInspRegion"),
  btnInspRefresh: document.getElementById("btnInspRefresh"),
  inspTreeMeta: document.getElementById("inspTreeMeta"),
  inspReviewTray: document.getElementById("inspReviewTray"),
  inspSplit: document.getElementById("inspSplit"),
  inspTreeList: document.getElementById("inspTreeList"),
  inspSplitResizer: document.getElementById("inspSplitResizer"),
  inspPropsPane: document.getElementById("inspPropsPane"),
  settingsDrawer: document.getElementById("settingsDrawer"),
  profilerDrawer: document.getElementById("profilerDrawer"),
  dataDrawer: document.getElementById("dataDrawer"),
  settingShotDir: document.getElementById("settingShotDir"),
  btnBrowseShotDir: document.getElementById("btnBrowseShotDir"),
  btnOpenShotDir: document.getElementById("btnOpenShotDir"),
  btnResetShotDir: document.getElementById("btnResetShotDir"),
  btnSaveSettings: document.getElementById("btnSaveSettings"),
  shortcutsGrid: document.getElementById("shortcutsGrid"),
  appsDrawer: document.getElementById("appsDrawer"),
  deepLinkInput: document.getElementById("deepLinkInput"),
  openUrlBtn: document.getElementById("openUrlBtn"),
  reloadAppsBtn: document.getElementById("reloadAppsBtn"),
  appsFilterInput: document.getElementById("appsFilterInput"),
  appsList: document.getElementById("appsList"),
  logsDrawer: document.getElementById("logsDrawer"),
  logCountBadge: document.getElementById("logCountBadge"),
  btnLogAuto: document.getElementById("btnLogAuto"),
  btnLogWrap: document.getElementById("btnLogWrap"),
  btnLogCopy: document.getElementById("btnLogCopy"),
  btnLogAttach: document.getElementById("btnLogAttach"),
  btnLogClear: document.getElementById("btnLogClear"),
  logAppSelect: document.getElementById("logAppSelect"),
  logWindowSelect: document.getElementById("logWindowSelect"),
  btnLogAppsRefresh: document.getElementById("btnLogAppsRefresh"),
  logLevelSelect: document.getElementById("logLevelSelect"),
  logFilter: document.getElementById("logFilter"),
  btnLogFilterClear: document.getElementById("btnLogFilterClear"),
  btnLogRefresh: document.getElementById("btnLogRefresh"),
  logLevelPills: document.getElementById("logLevelPills"),
  btnLogNoise: document.getElementById("btnLogNoise"),
  logNoiseLabel: document.getElementById("logNoiseLabel"),
  logOutput: document.getElementById("logOutput"),
  networkDrawer: document.getElementById("networkDrawer"),
  netCountBadge: document.getElementById("netCountBadge"),
  netPortBadge: document.getElementById("netPortBadge"),
  btnNetToggle: document.getElementById("btnNetToggle"),
  netToggleLabel: document.getElementById("netToggleLabel"),
  btnNetMitm: document.getElementById("btnNetMitm"),
  btnNetCa: document.getElementById("btnNetCa"),
  btnNetAttach: document.getElementById("btnNetAttach"),
  btnNetClear: document.getElementById("btnNetClear"),
  netSourceSeg: document.getElementById("netSourceSeg"),
  netSourceHint: document.getElementById("netSourceHint"),
  netCdpHint: document.getElementById("netCdpHint"),
  netFocusBar: document.getElementById("netFocusBar"),
  netModeToggle: document.getElementById("netModeToggle"),
  netFocusInput: document.getElementById("netFocusInput"),
  btnNetFocusAdd: document.getElementById("btnNetFocusAdd"),
  netFocusChips: document.getElementById("netFocusChips"),
  netCdpBar: document.getElementById("netCdpBar"),
  netCdpTargetSelect: document.getElementById("netCdpTargetSelect"),
  btnNetCdpRefresh: document.getElementById("btnNetCdpRefresh"),
  netCaBanner: document.getElementById("netCaBanner"),
  netCaStatusPill: document.getElementById("netCaStatusPill"),
  btnNetInstallCa: document.getElementById("btnNetInstallCa"),
  netMethodSelect: document.getElementById("netMethodSelect"),
  netStatusSelect: document.getElementById("netStatusSelect"),
  netSortSelect: document.getElementById("netSortSelect"),
  netFilter: document.getElementById("netFilter"),
  btnNetFilterClear: document.getElementById("btnNetFilterClear"),
  btnNetRegex: document.getElementById("btnNetRegex"),
  btnNetInvert: document.getElementById("btnNetInvert"),
  netTypePills: document.getElementById("netTypePills"),
  btnNetErrOnly: document.getElementById("btnNetErrOnly"),
  btnNetNoise: document.getElementById("btnNetNoise"),
  netNoiseLabel: document.getElementById("netNoiseLabel"),
  netMatchCount: document.getElementById("netMatchCount"),
  netSplit: document.getElementById("netSplit"),
  netList: document.getElementById("netList"),
  netDetail: document.getElementById("netDetail"),
  netDetailMethod: document.getElementById("netDetailMethod"),
  netDetailStatus: document.getElementById("netDetailStatus"),
  netDetailUrl: document.getElementById("netDetailUrl"),
  btnNetDetailFocus: document.getElementById("btnNetDetailFocus"),
  btnNetDetailCurl: document.getElementById("btnNetDetailCurl"),
  btnNetDetailBypass: document.getElementById("btnNetDetailBypass"),
  btnNetDetailAttach: document.getElementById("btnNetDetailAttach"),
  btnNetDetailClose: document.getElementById("btnNetDetailClose"),
  netDetailMeta: document.getElementById("netDetailMeta"),
  netDetailBody: document.getElementById("netDetailBody"),
  agySelectMenu: document.getElementById("agySelectMenu"),
  typeInput: document.getElementById("typeInput"),
  btnPasteSim: document.getElementById("btnPasteSim"),
  btnBackspace: document.getElementById("btnBackspace"),
  btnReturn: document.getElementById("btnReturn"),
  uiTipPop: document.getElementById("uiTipPop"),
  toast: document.getElementById("toast"),
  stageWrap: document.querySelector(".stage-wrap"),
};

const canvasCtx = els.liveCanvas.getContext("2d", {
  alpha: false,
});

const app = createHostApp({ name: "iOS Simulator", version: "1.2.0" });

let toastTimer = null;
function sanitizeToastMessage(msg) {
  let s = String(msg ?? "").trim();
  if (!s) return "";
  s = s
    .replace(/\s+at\s+[\w.$<>/]+\([^)]*\)/g, "")
    .replace(/^Error:\s*/i, "")
    .replace(/^Command failed:\s*[^\n]+\n+/i, "")
    .replace(/Exception occurred while executing '[^']*':?\s*/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > 220) s = `${s.slice(0, 217).trimEnd()}…`;
  return s;
}

function showToast(msg, ms = 2200) {
  const clean = sanitizeToastMessage(msg);
  if (!clean) return;
  els.toast.textContent = clean;
  els.toast.classList.remove("hidden");
  if (toastTimer) clearTimeout(toastTimer);
  const dur = clean.length > 75 ? Math.max(ms, 4500) : ms;
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), dur);
}

let profilerCtrl = null;
let dataCtrl = null;

function applyTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute("data-theme", ctx.theme);
    profilerCtrl?.onThemeChanged();
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

async function callServer(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const errText = res.content?.[0]?.text || "Tool error";
    throw new Error(errText.replace(/^Error:\s*/i, ""));
  }
  return res?.structuredContent ?? res;
}

// Exact 6-segment Apple CALayerCurveContinuous corner extracted from
// CoreSimulator iPhone 17 framebuffer mask (4E5532ED-1470-47D1-BDF4-7AA90C26957A.pdf).
const APPLE_SQUIRCLE_K = 1.365516;
const APPLE_SQUIRCLE_SEGS = [
  [0.936881, 0.0, 0.873781, 0.000189, 0.810665, 0.002526],
  [0.738388, 0.005201, 0.66692, 0.010687, 0.595575, 0.02398],
  [0.451581, 0.050826, 0.320611, 0.109075, 0.214842, 0.214847],
  [0.109075, 0.320611, 0.050826, 0.451581, 0.02398, 0.595575],
  [0.010687, 0.66692, 0.005201, 0.738388, 0.002526, 0.810665],
  [0.000189, 0.873781, 0.0, 0.936881, 0.0, 1.0],
];

let lastBezelRenderKey = "";

function fmtSvgN(v) {
  return Math.round(v * 100) / 100;
}

function buildSquirclePath(x, y, w, h, r) {
  const maxL = Math.min(w, h) / 2;
  const L = Math.min(Math.max(0, r) * APPLE_SQUIRCLE_K, maxL);
  if (L < 0.75) {
    return `M ${fmtSvgN(x)} ${fmtSvgN(y)} H ${fmtSvgN(x + w)} V ${fmtSvgN(y + h)} H ${fmtSvgN(x)} Z`;
  }
  const parts = [`M ${fmtSvgN(x + L)} ${fmtSvgN(y)}`, `L ${fmtSvgN(x + w - L)} ${fmtSvgN(y)}`];
  // Top-Right corner
  for (const s of APPLE_SQUIRCLE_SEGS) {
    parts.push(
      `C ${fmtSvgN(x + w - s[0] * L)} ${fmtSvgN(y + s[1] * L)} ${fmtSvgN(x + w - s[2] * L)} ${fmtSvgN(y + s[3] * L)} ${fmtSvgN(x + w - s[4] * L)} ${fmtSvgN(y + s[5] * L)}`
    );
  }
  parts.push(`L ${fmtSvgN(x + w)} ${fmtSvgN(y + h - L)}`);
  // Bottom-Right corner
  for (const s of APPLE_SQUIRCLE_SEGS) {
    parts.push(
      `C ${fmtSvgN(x + w - s[1] * L)} ${fmtSvgN(y + h - s[0] * L)} ${fmtSvgN(x + w - s[3] * L)} ${fmtSvgN(y + h - s[2] * L)} ${fmtSvgN(x + w - s[5] * L)} ${fmtSvgN(y + h - s[4] * L)}`
    );
  }
  parts.push(`L ${fmtSvgN(x + L)} ${fmtSvgN(y + h)}`);
  // Bottom-Left corner
  for (const s of APPLE_SQUIRCLE_SEGS) {
    parts.push(
      `C ${fmtSvgN(x + s[0] * L)} ${fmtSvgN(y + h - s[1] * L)} ${fmtSvgN(x + s[2] * L)} ${fmtSvgN(y + h - s[3] * L)} ${fmtSvgN(x + s[4] * L)} ${fmtSvgN(y + h - s[5] * L)}`
    );
  }
  parts.push(`L ${fmtSvgN(x)} ${fmtSvgN(y + L)}`);
  // Top-Left corner
  for (const s of APPLE_SQUIRCLE_SEGS) {
    parts.push(
      `C ${fmtSvgN(x + s[1] * L)} ${fmtSvgN(y + s[0] * L)} ${fmtSvgN(x + s[3] * L)} ${fmtSvgN(y + s[2] * L)} ${fmtSvgN(x + s[5] * L)} ${fmtSvgN(y + s[4] * L)}`
    );
  }
  parts.push("Z");
  return parts.join(" ");
}

function resolveDeviceChrome(device, display) {
  const c = device?.chrome || {};
  const name = String(device?.name || "");
  const isPad = c.idiom === "pad" || /iPad/i.test(name);
  const isSE = c.homeButtonType === 1 || /\bSE\b|iPhone\s*[678]\b/i.test(name);
  let cornerRadius = typeof c.cornerRadius === "number" ? c.cornerRadius : null;
  if (cornerRadius === null) {
    if (isPad) {
      cornerRadius = /Pro/i.test(name) ? 30 : /mini/i.test(name) ? 21.5 : 18;
    } else if (isSE) {
      cornerRadius = 0;
    } else if (/17|Air/i.test(name)) {
      cornerRadius = 62;
    } else if (/15|16\s*Pro/i.test(name)) {
      cornerRadius = 55;
    } else if (/16e|14|13|12/i.test(name)) {
      cornerRadius = 47.33;
    } else {
      cornerRadius = 55;
    }
  }
  const logicalW = display?.width || c.nativeWidth || 402;
  const logicalH = display?.height || c.nativeHeight || 874;
  const hasActionButton =
    typeof c.actionButton === "boolean"
      ? c.actionButton
      : !isPad && !isSE && /15\s*Pro|16|17|Air/i.test(name);
  const hasRingerSwitch =
    typeof c.ringerSwitch === "boolean" ? c.ringerSwitch : !isPad && !hasActionButton;
  return {
    isPad,
    hasHomeButton: isSE,
    hasActionButton,
    hasRingerSwitch,
    cornerRadiusPt: cornerRadius,
    nativeShortPt: Math.min(logicalW, logicalH),
  };
}

function computeBezelMetrics(screenW, screenH, chrome, isLandscape) {
  const shortEdge = Math.max(80, Math.min(screenW, screenH));
  const pxPerPt = shortEdge / Math.max(1, chrome.nativeShortPt);
  const rScreen = chrome.hasHomeButton
    ? 0
    : Math.min(chrome.cornerRadiusPt * pxPerPt, shortEdge * 0.48);

  let bezelX;
  let bezelY;
  let framePx;
  let btnDepth;

  if (chrome.isPad) {
    bezelX = Math.max(8, Math.min(16, Math.round(shortEdge * 0.036)));
    bezelY = bezelX;
    framePx = Math.max(2.5, Math.min(4.5, Math.round(shortEdge * 0.0085 * 2) / 2));
    btnDepth = Math.max(1.5, Math.min(2.5, Math.round(framePx * 0.65 * 2) / 2));
  } else if (chrome.hasHomeButton) {
    const side = Math.max(7, Math.min(15, Math.round(shortEdge * 0.042)));
    const chin = Math.max(28, Math.min(62, Math.round(shortEdge * 0.148)));
    bezelX = isLandscape ? chin : side;
    bezelY = isLandscape ? side : chin;
    framePx = Math.max(2.5, Math.min(4.5, Math.round(shortEdge * 0.012 * 2) / 2));
    btnDepth = Math.max(2, Math.min(3, Math.round(framePx * 0.7 * 2) / 2));
  } else {
    bezelX = Math.max(6, Math.min(14, Math.round(shortEdge * 0.0315)));
    bezelY = bezelX;
    framePx = Math.max(2.5, Math.min(4.5, Math.round(shortEdge * 0.0115 * 2) / 2));
    btnDepth = Math.max(2, Math.min(3, Math.round(framePx * 0.68 * 2) / 2));
  }

  const padX = bezelX + framePx;
  const padY = bezelY + framePx;
  const bodyW = screenW + padX * 2;
  const bodyH = screenH + padY * 2;

  const rGlass = chrome.hasHomeButton
    ? Math.max(22, Math.min(46, Math.round(shortEdge * 0.125)))
    : rScreen + Math.min(bezelX, bezelY);
  const rOuter = rGlass + framePx;

  // Extra margin around body for side hardware buttons
  const btnOutX = chrome.isPad ? btnDepth : isLandscape ? 0 : btnDepth;
  const btnOutY = chrome.isPad ? btnDepth : isLandscape ? btnDepth : 0;

  return {
    screenW,
    screenH,
    bezelX,
    bezelY,
    framePx,
    padX,
    padY,
    bodyW,
    bodyH,
    rScreen,
    rGlass,
    rOuter,
    btnDepth,
    btnOutX,
    btnOutY,
    shellW: bodyW + btnOutX * 2,
    shellH: bodyH + btnOutY * 2,
    screenLeft: btnOutX + padX,
    screenTop: btnOutY + padY,
    isLandscape,
  };
}

function buildHardwareButtons(m, chrome, rotation) {
  const bx = m.btnOutX;
  const by = m.btnOutY;
  const bw = m.bodyW;
  const bh = m.bodyH;
  const d = m.btnDepth;
  const overlap = 1.5;
  const rot = (((rotation || 0) % 360) + 360) % 360;
  const btns = [];

  if (chrome.isPad) {
    if (!m.isLandscape) {
      const flipped180 = rot === 180;
      const pW = Math.max(16, bw * 0.072);
      const vH = Math.max(12, bh * 0.048);
      if (!flipped180) {
        btns.push({
          id: "lock",
          title: "Lock / Wake",
          kbd: "⌘L",
          action: "lock",
          pressHold: true,
          x: bx + bw * 0.815,
          y: by - d,
          w: pW,
          h: d + overlap,
          rx: d * 0.65,
          horiz: true,
        });
        btns.push({
          id: "vol-up",
          title: "Volume Up",
          action: "volume-up",
          pressHold: true,
          x: bx + bw - overlap,
          y: by + bh * 0.075,
          w: d + overlap,
          h: vH,
          rx: d * 0.65,
          horiz: false,
        });
        btns.push({
          id: "vol-down",
          title: "Volume Down",
          action: "volume-down",
          pressHold: true,
          x: bx + bw - overlap,
          y: by + bh * 0.138,
          w: d + overlap,
          h: vH,
          rx: d * 0.65,
          horiz: false,
        });
      } else {
        btns.push({
          id: "lock",
          title: "Lock / Wake",
          kbd: "⌘L",
          action: "lock",
          pressHold: true,
          x: bx + bw * (1 - 0.815) - pW,
          y: by + bh - overlap,
          w: pW,
          h: d + overlap,
          rx: d * 0.65,
          horiz: true,
        });
        btns.push({
          id: "vol-up",
          title: "Volume Up",
          action: "volume-up",
          pressHold: true,
          x: bx - d,
          y: by + bh * (1 - 0.075) - vH,
          w: d + overlap,
          h: vH,
          rx: d * 0.65,
          horiz: false,
        });
        btns.push({
          id: "vol-down",
          title: "Volume Down",
          action: "volume-down",
          pressHold: true,
          x: bx - d,
          y: by + bh * (1 - 0.138) - vH,
          w: d + overlap,
          h: vH,
          rx: d * 0.65,
          horiz: false,
        });
      }
    } else {
      const pH = Math.max(16, bh * 0.072);
      const vW = Math.max(12, bw * 0.048);
      if (rot === 90) {
        // 90° CW: old top -> right, old right -> bottom
        btns.push({
          id: "lock",
          title: "Lock / Wake",
          kbd: "⌘L",
          action: "lock",
          pressHold: true,
          x: bx + bw - overlap,
          y: by + bh * 0.815,
          w: d + overlap,
          h: pH,
          rx: d * 0.65,
          horiz: false,
        });
        btns.push({
          id: "vol-up",
          title: "Volume Up",
          action: "volume-up",
          pressHold: true,
          x: bx + bw * (1 - 0.075) - vW,
          y: by + bh - overlap,
          w: vW,
          h: d + overlap,
          rx: d * 0.65,
          horiz: true,
        });
        btns.push({
          id: "vol-down",
          title: "Volume Down",
          action: "volume-down",
          pressHold: true,
          x: bx + bw * (1 - 0.138) - vW,
          y: by + bh - overlap,
          w: vW,
          h: d + overlap,
          rx: d * 0.65,
          horiz: true,
        });
      } else {
        // 270° CW (90° CCW): old top -> left, old right -> top
        btns.push({
          id: "lock",
          title: "Lock / Wake",
          kbd: "⌘L",
          action: "lock",
          pressHold: true,
          x: bx - d,
          y: by + bh * 0.115,
          w: d + overlap,
          h: pH,
          rx: d * 0.65,
          horiz: false,
        });
        btns.push({
          id: "vol-up",
          title: "Volume Up",
          action: "volume-up",
          pressHold: true,
          x: bx + bw * 0.075,
          y: by - d,
          w: vW,
          h: d + overlap,
          rx: d * 0.65,
          horiz: true,
        });
        btns.push({
          id: "vol-down",
          title: "Volume Down",
          action: "volume-down",
          pressHold: true,
          x: bx + bw * 0.138,
          y: by - d,
          w: vW,
          h: d + overlap,
          rx: d * 0.65,
          horiz: true,
        });
      }
    }
    return btns;
  }

  const ringerBtnSpec = chrome.hasActionButton
    ? {
        id: "action",
        title: "Ring / Silent (Action)",
        action: "action",
        holdMinMs: 700,
      }
    : {
        id: "mute",
        title: "Ring / Silent Switch",
        action: "mute",
        isSwitch: true,
      };

  // iPhone hardware side buttons matching Simulator.app exact orientation geometry
  if (!m.isLandscape) {
    const flipped180 = rot === 180;
    const actH = Math.max(11, bh * 0.034);
    const volH = Math.max(22, bh * 0.074);
    const lockH = Math.max(32, bh * 0.114);
    const volX = flipped180 ? bx + bw - overlap : bx - d;
    const lockX = flipped180 ? bx - d : bx + bw - overlap;

    btns.push({
      ...ringerBtnSpec,
      x: volX,
      y: flipped180 ? by + bh * (1 - 0.156) - actH : by + bh * 0.156,
      w: d + overlap,
      h: actH,
      rx: d * 0.65,
      horiz: false,
    });
    btns.push({
      id: "vol-up",
      title: "Volume Up",
      action: "volume-up",
      pressHold: true,
      x: volX,
      y: flipped180 ? by + bh * (1 - 0.222) - volH : by + bh * 0.222,
      w: d + overlap,
      h: volH,
      rx: d * 0.65,
      horiz: false,
    });
    btns.push({
      id: "vol-down",
      title: "Volume Down",
      action: "volume-down",
      pressHold: true,
      x: volX,
      y: flipped180 ? by + bh * (1 - 0.316) - volH : by + bh * 0.316,
      w: d + overlap,
      h: volH,
      rx: d * 0.65,
      horiz: false,
    });
    btns.push({
      id: "lock",
      title: "Lock / Wake",
      kbd: "⌘L",
      action: "lock",
      pressHold: true,
      x: lockX,
      y: flipped180 ? by + bh * (1 - 0.248) - lockH : by + bh * 0.248,
      w: d + overlap,
      h: lockH,
      rx: d * 0.65,
      horiz: false,
    });
  } else {
    // rotation = 90 (CW): Dynamic Island on RIGHT -> Power on BOTTOM, Action/Volume on TOP
    // rotation = 270 (CCW): Dynamic Island on LEFT -> Power on TOP, Action/Volume on BOTTOM
    const powerTop = rot === 270;
    const powerY = powerTop ? by - d : by + bh - overlap;
    const volY = powerTop ? by + bh - overlap : by - d;
    const lockW = Math.max(32, bw * 0.114);
    const actW = Math.max(11, bw * 0.034);
    const volW = Math.max(22, bw * 0.074);

    btns.push({
      id: "lock",
      title: "Lock / Wake",
      kbd: "⌘L",
      action: "lock",
      pressHold: true,
      x: powerTop ? bx + bw * 0.248 : bx + bw * (1 - 0.248) - lockW,
      y: powerY,
      w: lockW,
      h: d + overlap,
      rx: d * 0.65,
      horiz: true,
    });
    btns.push({
      ...ringerBtnSpec,
      x: powerTop ? bx + bw * 0.156 : bx + bw * (1 - 0.156) - actW,
      y: volY,
      w: actW,
      h: d + overlap,
      rx: d * 0.65,
      horiz: true,
    });
    btns.push({
      id: "vol-up",
      title: "Volume Up",
      action: "volume-up",
      pressHold: true,
      x: powerTop ? bx + bw * 0.222 : bx + bw * (1 - 0.222) - volW,
      y: volY,
      w: volW,
      h: d + overlap,
      rx: d * 0.65,
      horiz: true,
    });
    btns.push({
      id: "vol-down",
      title: "Volume Down",
      action: "volume-down",
      pressHold: true,
      x: powerTop ? bx + bw * 0.316 : bx + bw * (1 - 0.316) - volW,
      y: volY,
      w: volW,
      h: d + overlap,
      rx: d * 0.65,
      horiz: true,
    });
  }
  return btns;
}

function renderDeviceBezel(m, chrome, rotation) {
  const key = [
    m.screenW,
    m.screenH,
    fmtSvgN(m.rScreen),
    fmtSvgN(m.framePx),
    m.bezelX,
    m.bezelY,
    chrome.isPad ? 1 : 0,
    chrome.hasHomeButton ? 1 : 0,
    m.isLandscape ? 1 : 0,
    rotation || 0,
  ].join("|");

  // Always keep shell/screen positioning in sync
  els.deviceShell.style.width = `${m.shellW}px`;
  els.deviceShell.style.height = `${m.shellH}px`;
  els.screenFrame.style.left = `${m.screenLeft}px`;
  els.screenFrame.style.top = `${m.screenTop}px`;
  els.screenFrame.style.width = `${m.screenW}px`;
  els.screenFrame.style.height = `${m.screenH}px`;

  if (key === lastBezelRenderKey) return;
  lastBezelRenderKey = key;

  // Apply Apple continuous squircle mask directly to screenFrame
  const screenLocalPath = buildSquirclePath(0, 0, m.screenW, m.screenH, m.rScreen);
  els.screenFrame.style.borderRadius = `${Math.round(m.rScreen)}px`;
  els.screenFrame.style.clipPath = m.rScreen > 0.5 ? `path("${screenLocalPath}")` : "none";

  const bx = m.btnOutX;
  const by = m.btnOutY;
  const outerPath = buildSquirclePath(bx, by, m.bodyW, m.bodyH, m.rOuter);
  const chamferInset = Math.max(0.9, m.framePx * 0.34);
  const chamferPath = buildSquirclePath(
    bx + chamferInset,
    by + chamferInset,
    m.bodyW - chamferInset * 2,
    m.bodyH - chamferInset * 2,
    Math.max(0, m.rOuter - chamferInset)
  );
  const glassPath = buildSquirclePath(
    bx + m.framePx,
    by + m.framePx,
    m.bodyW - m.framePx * 2,
    m.bodyH - m.framePx * 2,
    m.rGlass
  );
  const screenSvgPath = buildSquirclePath(
    m.screenLeft,
    m.screenTop,
    m.screenW,
    m.screenH,
    m.rScreen
  );

  const buttons = buildHardwareButtons(m, chrome, rotation);
  const buttonsSvg = buttons
    .map(
      (b) =>
        `<rect x="${fmtSvgN(b.x)}" y="${fmtSvgN(b.y)}" width="${fmtSvgN(b.w)}" height="${fmtSvgN(b.h)}" rx="${fmtSvgN(b.rx)}" fill="url(#${b.horiz ? "simBtnGradH" : "simBtnGradV"})" stroke="rgba(12,13,16,0.9)" stroke-width="0.7" />`
    )
    .join("");

  // Subtle metallic antenna split bands on modern iPhones (purely within outer frame rim)
  let antennaSvg = "";
  if (!chrome.isPad) {
    const bandW = m.framePx + 0.5;
    if (!m.isLandscape) {
      const yTop = fmtSvgN(by + m.bodyH * 0.095);
      const yBot = fmtSvgN(by + m.bodyH * 0.905);
      antennaSvg = `
        <g clip-path="url(#simOuterClip)" opacity="0.48">
          <rect x="${fmtSvgN(bx)}" y="${yTop}" width="${fmtSvgN(bandW)}" height="2.2" fill="#0d0e11"/>
          <rect x="${fmtSvgN(bx + m.bodyW - bandW)}" y="${yTop}" width="${fmtSvgN(bandW)}" height="2.2" fill="#0d0e11"/>
          <rect x="${fmtSvgN(bx)}" y="${yBot}" width="${fmtSvgN(bandW)}" height="2.2" fill="#0d0e11"/>
          <rect x="${fmtSvgN(bx + m.bodyW - bandW)}" y="${yBot}" width="${fmtSvgN(bandW)}" height="2.2" fill="#0d0e11"/>
        </g>`;
    } else {
      const xLeft = fmtSvgN(bx + m.bodyW * 0.095);
      const xRight = fmtSvgN(bx + m.bodyW * 0.905);
      antennaSvg = `
        <g clip-path="url(#simOuterClip)" opacity="0.48">
          <rect x="${xLeft}" y="${fmtSvgN(by)}" width="2.2" height="${fmtSvgN(bandW)}" fill="#0d0e11"/>
          <rect x="${xLeft}" y="${fmtSvgN(by + m.bodyH - bandW)}" width="2.2" height="${fmtSvgN(bandW)}" fill="#0d0e11"/>
          <rect x="${xRight}" y="${fmtSvgN(by)}" width="2.2" height="${fmtSvgN(bandW)}" fill="#0d0e11"/>
          <rect x="${xRight}" y="${fmtSvgN(by + m.bodyH - bandW)}" width="2.2" height="${fmtSvgN(bandW)}" fill="#0d0e11"/>
        </g>`;
    }
  }

  // Classic Home-button iPhone (iPhone SE) chin speaker + Touch ID ring
  let classicDetailsSvg = "";
  let homeBtnSpec = null;
  if (chrome.hasHomeButton) {
    if (!m.isLandscape) {
      const cx = m.shellW / 2;
      const topChinCy = by + m.framePx + m.bezelY * 0.54;
      const spkW = Math.max(24, m.screenW * 0.14);
      const spkH = Math.max(3, m.bezelY * 0.085);
      const camR = Math.max(2.2, spkH * 0.85);
      const botChinCy = m.screenTop + m.screenH + m.bezelY * 0.5;
      const homeR = Math.max(11, Math.min(20, m.bezelY * 0.34));
      classicDetailsSvg = `
        <rect x="${fmtSvgN(cx - spkW / 2)}" y="${fmtSvgN(topChinCy - spkH / 2)}" width="${fmtSvgN(spkW)}" height="${fmtSvgN(spkH)}" rx="${fmtSvgN(spkH / 2)}" fill="#181a1f" stroke="rgba(255,255,255,0.06)" stroke-width="0.6"/>
        <circle cx="${fmtSvgN(cx - spkW / 2 - camR * 3.2)}" cy="${fmtSvgN(topChinCy)}" r="${fmtSvgN(camR)}" fill="#0e1320" stroke="rgba(255,255,255,0.09)" stroke-width="0.6"/>
        <circle cx="${fmtSvgN(cx)}" cy="${fmtSvgN(botChinCy)}" r="${fmtSvgN(homeR)}" fill="#08090c" stroke="url(#simRimHighlight)" stroke-width="1.35"/>`;
      homeBtnSpec = {
        x: cx - homeR - 2,
        y: botChinCy - homeR - 2,
        w: (homeR + 2) * 2,
        h: (homeR + 2) * 2,
      };
    } else {
      const cy = m.shellH / 2;
      const homeOnLeft = (((rotation || 0) % 360) + 360) % 360 === 90;
      const chinCx = homeOnLeft
        ? bx + m.framePx + m.bezelX * 0.5
        : m.screenLeft + m.screenW + m.bezelX * 0.5;
      const homeR = Math.max(11, Math.min(20, m.bezelX * 0.34));
      classicDetailsSvg = `
        <circle cx="${fmtSvgN(chinCx)}" cy="${fmtSvgN(cy)}" r="${fmtSvgN(homeR)}" fill="#08090c" stroke="url(#simRimHighlight)" stroke-width="1.35"/>`;
      homeBtnSpec = {
        x: chinCx - homeR - 2,
        y: cy - homeR - 2,
        w: (homeR + 2) * 2,
        h: (homeR + 2) * 2,
      };
    }
  }

  els.deviceBezelSvg.setAttribute("viewBox", `0 0 ${m.shellW} ${m.shellH}`);
  els.deviceBezelSvg.innerHTML = `
    <defs>
      <linearGradient id="simFrameGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#5d616a"/>
        <stop offset="16%" stop-color="#383b42"/>
        <stop offset="48%" stop-color="#222429"/>
        <stop offset="82%" stop-color="#3a3e46"/>
        <stop offset="100%" stop-color="#575b64"/>
      </linearGradient>
      <linearGradient id="simFrameVertical" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="rgba(255,255,255,0.22)"/>
        <stop offset="7%" stop-color="rgba(255,255,255,0.03)"/>
        <stop offset="50%" stop-color="rgba(0,0,0,0.08)"/>
        <stop offset="93%" stop-color="rgba(255,255,255,0.02)"/>
        <stop offset="100%" stop-color="rgba(255,255,255,0.16)"/>
      </linearGradient>
      <linearGradient id="simRimHighlight" x1="0" y1="0" x2="0.85" y2="1">
        <stop offset="0%" stop-color="rgba(255,255,255,0.34)"/>
        <stop offset="22%" stop-color="rgba(255,255,255,0.13)"/>
        <stop offset="50%" stop-color="rgba(255,255,255,0.07)"/>
        <stop offset="78%" stop-color="rgba(255,255,255,0.13)"/>
        <stop offset="100%" stop-color="rgba(255,255,255,0.28)"/>
      </linearGradient>
      <linearGradient id="simBtnGradV" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#666b74"/>
        <stop offset="25%" stop-color="#3e4249"/>
        <stop offset="75%" stop-color="#26282e"/>
        <stop offset="100%" stop-color="#4e525b"/>
      </linearGradient>
      <linearGradient id="simBtnGradH" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#666b74"/>
        <stop offset="25%" stop-color="#3e4249"/>
        <stop offset="75%" stop-color="#26282e"/>
        <stop offset="100%" stop-color="#4e525b"/>
      </linearGradient>
      <clipPath id="simOuterClip">
        <path d="${outerPath}"/>
      </clipPath>
    </defs>
    <g class="sim-hw-btns">${buttonsSvg}</g>
    <path d="${outerPath}" fill="url(#simFrameGrad)"/>
    <path d="${outerPath}" fill="url(#simFrameVertical)"/>
    ${antennaSvg}
    <path d="${outerPath}" fill="none" stroke="rgba(10,11,14,0.9)" stroke-width="1"/>
    <path d="${chamferPath}" fill="none" stroke="url(#simRimHighlight)" stroke-width="0.9"/>
    <path d="${glassPath}" fill="#000000" stroke="rgba(255,255,255,0.12)" stroke-width="0.75"/>
    <path d="${screenSvgPath}" fill="#000000" stroke="rgba(255,255,255,0.05)" stroke-width="0.6"/>
    ${classicDetailsSvg}
  `;

  // Populate interactive hit-targets for clickable hardware buttons (Power, Volume, Action/Mute & Home)
  els.hwButtonsLayer.innerHTML = "";
  for (const b of buttons) {
    if (!b.action) continue;
    const hit = document.createElement("button");
    hit.type = "button";
    hit.className = "hw-btn";
    if (b.title) hit.dataset.tip = b.title;
    if (b.kbd) hit.dataset.kbd = b.kbd;
    hit.setAttribute("aria-label", b.title || b.action);
    const padHit = 4;
    hit.style.left = `${Math.round(b.x - (b.horiz ? 0 : padHit))}px`;
    hit.style.top = `${Math.round(b.y - (b.horiz ? padHit : 0))}px`;
    hit.style.width = `${Math.round(b.w + (b.horiz ? 0 : padHit * 2))}px`;
    hit.style.height = `${Math.round(b.h + (b.horiz ? padHit * 2 : 0))}px`;

    if (b.isSwitch) {
      hit.addEventListener("click", (ev) => {
        ev.stopPropagation();
        toggleRingerMute();
      });
    } else if (b.holdMinMs || b.pressHold) {
      let downAt = 0;
      let releaseTimer = null;
      let activePointer = null;
      const finishRelease = () => {
        if (activePointer === null) return;
        const elapsed = performance.now() - downAt;
        const minHold = b.holdMinMs || 55;
        const remaining = Math.max(0, minHold - elapsed);
        activePointer = null;
        if (releaseTimer) clearTimeout(releaseTimer);
        const doUp = () => {
          releaseTimer = null;
          hit.classList.remove("pressed");
          sendInstantButtonState(b.action, "up");
          if (b.action === "action") {
            state.muted = !state.muted;
            syncMuteButton();
          }
        };
        if (remaining > 8) {
          releaseTimer = setTimeout(doUp, remaining);
        } else {
          doUp();
        }
      };
      hit.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        ev.preventDefault();
        if (releaseTimer) {
          clearTimeout(releaseTimer);
          releaseTimer = null;
        }
        activePointer = ev.pointerId;
        downAt = performance.now();
        hit.classList.add("pressed");
        try {
          hit.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        sendInstantButtonState(b.action, "down");
      });
      hit.addEventListener("pointerup", (ev) => {
        ev.stopPropagation();
        finishRelease();
      });
      hit.addEventListener("pointercancel", (ev) => {
        ev.stopPropagation();
        finishRelease();
      });
    } else {
      hit.addEventListener("click", (ev) => {
        ev.stopPropagation();
        sendInstantButton(b.action).catch((e) => showToast(e.message, 2500));
      });
    }
    els.hwButtonsLayer.appendChild(hit);
  }
  if (homeBtnSpec) {
    const hit = document.createElement("button");
    hit.type = "button";
    hit.className = "hw-btn hw-btn-home";
    hit.dataset.tip = "Home";
    hit.dataset.kbd = "⌘⇧H";
    hit.setAttribute("aria-label", "Home");
    hit.style.left = `${Math.round(homeBtnSpec.x)}px`;
    hit.style.top = `${Math.round(homeBtnSpec.y)}px`;
    hit.style.width = `${Math.round(homeBtnSpec.w)}px`;
    hit.style.height = `${Math.round(homeBtnSpec.h)}px`;
    hit.addEventListener("click", (ev) => {
      ev.stopPropagation();
      sendInstantButton("home").catch((e) => showToast(e.message, 2500));
    });
    els.hwButtonsLayer.appendChild(hit);
  }
}

function fitViewport() {
  if (!state.activeDevice || state.activeDevice.state !== "Booted") return;
  const hostEl = els.stageCanvasArea || els.stageWrap;
  const rect = hostEl.getBoundingClientRect();
  const stagePad = 24;
  const logicalW = state.display?.width || 402;
  const logicalH = state.display?.height || 874;
  const aspect = logicalW / logicalH;
  const isLandscape = logicalW > logicalH;
  const chrome = resolveDeviceChrome(state.activeDevice, state.display);

  // Two-pass fit so screen + proportional Simulator.app bezel + side buttons fit exactly inside stage
  let availW = Math.max(120, rect.width - stagePad - 24);
  let availH = Math.max(160, rect.height - stagePad - 24);
  let w = availW;
  let h = w / aspect;
  if (h > availH) {
    h = availH;
    w = h * aspect;
  }

  const est = computeBezelMetrics(Math.floor(w), Math.floor(h), chrome, isLandscape);
  const chromeW = est.shellW - est.screenW;
  const chromeH = est.shellH - est.screenH;

  availW = Math.max(110, rect.width - stagePad - chromeW);
  availH = Math.max(140, rect.height - stagePad - chromeH);
  w = availW;
  h = w / aspect;
  if (h > availH) {
    h = availH;
    w = h * aspect;
  }

  const finalMetrics = computeBezelMetrics(
    Math.max(100, Math.floor(w)),
    Math.max(100, Math.floor(h)),
    chrome,
    isLandscape
  );

  els.deviceShell.classList.toggle("ipad", chrome.isPad);
  els.deviceShell.classList.toggle("classic-home", chrome.hasHomeButton);
  renderDeviceBezel(finalMetrics, chrome, state.display?.rotation || 0);
  if (state.inspectorOpen) {
    visualReview?.repositionAll();
  }
}

const deviceMenuState = {
  open: false,
  focusedIdx: -1,
};

function positionDeviceMenu() {
  if (!els.devicePickerBtn || !els.deviceMenu) return;
  const r = els.devicePickerBtn.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - 310, Math.round(r.left)));
  const top = Math.round(r.bottom + 6);
  els.deviceMenu.style.left = `${left}px`;
  els.deviceMenu.style.top = `${top}px`;
}

function setDeviceMenuOpen(open) {
  deviceMenuState.open = Boolean(open);
  els.deviceMenu.classList.toggle("hidden", !deviceMenuState.open);
  els.devicePickerBtn.setAttribute("aria-expanded", deviceMenuState.open ? "true" : "false");
  if (deviceMenuState.open) {
    setAppsDrawerOpen(false);
    positionDeviceMenu();
    els.deviceSearchInput.value = "";
    deviceMenuState.focusedIdx = -1;
    renderDeviceMenuList();
    requestAnimationFrame(() => els.deviceSearchInput.focus({ preventScroll: true }));
  }
}

async function selectDeviceByUdid(udid) {
  setDeviceMenuOpen(false);
  if (!udid || udid === state.activeDevice?.udid) return;
  stopAllStreams();
  state.selectedElement = null;
  state.hoveredElement = null;
  state.muted = false;
  hideInspectorTooltip();
  await clearAttachedElements(true);
  await refreshState(udid);
}

function renderDeviceMenuList() {
  els.deviceMenuList.innerHTML = "";
  const query = (els.deviceSearchInput?.value || "").trim().toLowerCase();
  const list = query
    ? state.devices.filter(
        (d) =>
          (d.name || "").toLowerCase().includes(query) ||
          (d.runtime || "").toLowerCase().includes(query)
      )
    : state.devices;

  const booted = list.filter((d) => d.state === "Booted");
  const shutdown = list.filter((d) => d.state !== "Booted");

  const addGroup = (label, items) => {
    if (items.length === 0) return;
    const head = document.createElement("div");
    head.className = "device-menu-group";
    const title = document.createElement("span");
    title.textContent = label;
    const count = document.createElement("span");
    count.className = "device-menu-count";
    count.textContent = String(items.length);
    head.append(title, count);
    els.deviceMenuList.appendChild(head);

    for (const d of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "device-option";
      btn.setAttribute("role", "option");
      const selected = Boolean(state.activeDevice && d.udid === state.activeDevice.udid);
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.dataset.udid = d.udid;

      const dot = document.createElement("span");
      dot.className = `opt-dot${d.state === "Booted" ? " booted" : ""}`;

      const copy = document.createElement("span");
      copy.className = "opt-copy";
      const name = document.createElement("span");
      name.className = "opt-name";
      name.textContent = d.name;
      const runtime = document.createElement("span");
      runtime.className = "opt-runtime";
      runtime.textContent = d.runtime;
      copy.append(name, runtime);

      const check = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      check.setAttribute("class", "opt-check");
      check.setAttribute("viewBox", "0 0 16 16");
      check.setAttribute("fill", "none");
      check.setAttribute("stroke", "currentColor");
      check.setAttribute("stroke-width", "1.9");
      check.setAttribute("stroke-linecap", "round");
      check.setAttribute("stroke-linejoin", "round");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", "M3.5 8.4l2.8 2.9 6.2-6.4");
      check.appendChild(path);

      btn.append(dot, copy, check);
      btn.addEventListener("click", () => selectDeviceByUdid(d.udid));
      els.deviceMenuList.appendChild(btn);
    }
  };

  addGroup("Booted", booted);
  addGroup("Available", shutdown);

  if (list.length === 0) {
    const empty = document.createElement("div");
    empty.className = "device-menu-empty";
    empty.textContent =
      state.devices.length === 0
        ? "No iOS Simulators found"
        : `No simulators match "${els.deviceSearchInput.value.trim()}"`;
    els.deviceMenuList.appendChild(empty);
  }
}

function renderDeviceSelect() {
  const dev = state.activeDevice;
  if (dev) {
    els.devicePickerName.textContent = dev.name;
    const shortRt = String(dev.runtime || "").replace(/^iOS\s+/i, "iOS ");
    els.devicePickerRuntime.textContent = shortRt;
    els.devicePickerRuntime.classList.toggle("hidden", !shortRt);
    els.devicePickerBtn.dataset.tip = `${dev.name} · ${dev.runtime} (${dev.state})`;
  } else {
    els.devicePickerName.textContent = state.devices.length ? "Select Simulator" : "No Simulators";
    els.devicePickerRuntime.classList.add("hidden");
    els.devicePickerBtn.dataset.tip = "Switch iOS Simulator";
  }
  if (deviceMenuState.open) {
    renderDeviceMenuList();
  }
}

function renderAppsList() {
  els.appsList.innerHTML = "";
  if (!state.apps || state.apps.length === 0) {
    const empty = document.createElement("div");
    empty.className = "apps-empty";
    empty.textContent = "No apps found for this simulator.";
    els.appsList.appendChild(empty);
    return;
  }

  const query = (els.appsFilterInput?.value || "").trim().toLowerCase();
  const filtered = query
    ? state.apps.filter(
        (item) =>
          (item.name || "").toLowerCase().includes(query) ||
          (item.bundleId || "").toLowerCase().includes(query)
      )
    : state.apps;

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "apps-empty";
    empty.textContent = `No apps match "${els.appsFilterInput.value.trim()}".`;
    els.appsList.appendChild(empty);
    return;
  }

  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "app-row";
    const meta = document.createElement("div");
    meta.className = "app-meta";
    const name = document.createElement("div");
    name.className = "app-name";
    name.textContent = item.name;
    const bundle = document.createElement("div");
    bundle.className = "app-bundle";
    bundle.textContent = item.bundleId;
    meta.append(name, bundle);

    const btns = document.createElement("div");
    btns.className = "app-btns";

    const launchBtn = document.createElement("button");
    launchBtn.type = "button";
    launchBtn.className = "app-action-btn open";
    launchBtn.textContent = "Open";
    launchBtn.onclick = async () => {
      try {
        await interact("launch_app", { bundleId: item.bundleId });
        showToast(`Launched ${item.name}`);
      } catch (e) {
        showToast(e.message, 3200);
      }
    };

    const killBtn = document.createElement("button");
    killBtn.type = "button";
    killBtn.className = "app-action-btn kill";
    killBtn.textContent = "Kill";
    killBtn.onclick = async () => {
      try {
        await interact("terminate_app", { bundleId: item.bundleId });
        showToast(`Terminated ${item.name}`);
      } catch (e) {
        showToast(e.message, 3200);
      }
    };

    btns.append(launchBtn, killBtn);
    row.append(meta, btns);
    els.appsList.appendChild(row);
  }
}

function syncFpsSegment() {
  if (!els.fpsSegment) return;
  const target = String(state.targetFps || 60);
  for (const btn of els.fpsSegment.querySelectorAll(".seg-btn[data-fps]")) {
    const active = btn.dataset.fps === target;
    btn.setAttribute("aria-checked", active ? "true" : "false");
  }
}

function syncThemeButton() {
  const isDark = state.appearance === "dark";
  if (els.themeDarkIcon) els.themeDarkIcon.classList.toggle("hidden", !isDark);
  if (els.themeLightIcon) els.themeLightIcon.classList.toggle("hidden", isDark);
  if (els.themeLabel) els.themeLabel.textContent = isDark ? "Dark Mode" : "Light Mode";
  if (els.btnTheme) {
    els.btnTheme.dataset.tip = isDark
      ? "iOS Appearance: Dark"
      : "iOS Appearance: Light";
  }
}

function syncMuteButton() {
  if (els.muteRingIcon) els.muteRingIcon.classList.toggle("hidden", state.muted);
  if (els.muteSilentIcon) els.muteSilentIcon.classList.toggle("hidden", !state.muted);
  if (els.muteLabel) els.muteLabel.textContent = state.muted ? "Silent Mode" : "Ring / Silent";
  if (els.btnMute) {
    els.btnMute.classList.toggle("active", state.muted);
    els.btnMute.dataset.tip = state.muted ? "Silent Mode ON (click to unmute)" : "Ring / Silent";
  }
}

function renderState() {
  renderDeviceSelect();
  renderAppsList();
  syncFpsSegment();
  syncThemeButton();
  syncMuteButton();

  const dev = state.activeDevice;
  const isBooted = dev && dev.state === "Booted";

  els.statusDot.className = "status-dot";
  if (state.booting) {
    els.statusDot.classList.add("booting");
  } else if (isBooted && state.streaming) {
    els.statusDot.classList.add("live");
  } else if (isBooted) {
    els.statusDot.classList.add("paused");
  }

  const powerTip = isBooted ? "Shutdown simulator" : "Boot simulator";
  els.powerBtn.dataset.tip = powerTip;
  els.powerBtn.setAttribute("aria-label", powerTip);
  els.powerBtn.classList.toggle("danger", Boolean(isBooted));

  const streamTip = state.streaming ? "Pause live stream" : "Resume live stream";
  els.streamToggleBtn.dataset.tip = streamTip;
  els.streamToggleBtn.setAttribute("aria-label", streamTip);
  els.pauseIcon.classList.toggle("hidden", !state.streaming);
  els.playIcon.classList.toggle("hidden", state.streaming);

  if (isBooted) {
    els.emptyState.classList.add("hidden");
    els.deviceShell.classList.remove("hidden");
    fitViewport();
    if (state.streaming) {
      startActiveStream();
    }
  } else {
    stopAllStreams();
    els.deviceShell.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    els.streamMeta.textContent = dev ? dev.state : "Offline";
    els.emptyTitle.textContent = dev ? `${dev.name} is Shutdown` : "No iOS Simulators Found";
    els.emptySubtitle.textContent = dev
      ? `${dev.runtime} · Click Boot to launch and stream at 60/120 FPS inside Antigravity.`
      : "Install an iOS Simulator runtime in Xcode Settings → Components.";
    els.bootPrimaryBtn.disabled = !dev || state.booting;
    els.bootPrimaryBtn.textContent = state.booting ? "Booting..." : dev ? `Boot ${dev.name}` : "Boot Simulator";
  }

  const canCtx = Boolean(state.capabilities?.updateModelContext);
  els.btnAttachCtx.classList.toggle("hidden", !canCtx);
  updateDockVisibility();
  updateInspectorBar(state.hoveredElement || state.selectedElement);
}

function applyServerState(data) {
  if (!data) return;
  const prevUdid = state.activeDevice?.udid;
  if (Array.isArray(data.devices)) state.devices = data.devices;
  if (data.activeDevice !== undefined) state.activeDevice = data.activeDevice;
  if (data.display) state.display = data.display;
  if (Array.isArray(data.apps)) state.apps = data.apps;
  if (data.axeReady !== undefined) state.axeReady = data.axeReady;
  if (data.stream !== undefined) state.streamInfo = data.stream;
  if (data.settings) applySettingsState(data.settings);
  if (data.network) applyIosNetworkStatus(data.network);
  renderState();
  if (prevUdid !== state.activeDevice?.udid) {
    profilerCtrl?.onDeviceChanged();
    dataCtrl?.onDeviceChanged();
  }
}

async function refreshState(udid) {
  try {
    const data = await callServer("app_get_state", udid ? { udid } : {});
    applyServerState(data);
  } catch (err) {
    showToast(err.message, 3200);
  }
}

// =============================================================================
// High-FPS Hardware H.264 WebCodecs Stream (60 FPS & 120 FPS) + Direct WS Input
// =============================================================================
const wsState = {
  socket: null,
  udid: null,
  decoder: null,
  configuredCodec: null,
  awaitingKeyframe: true,
  lastFrameMs: 0,
  motionDeltas: [],
  burstCount: 0,
  burstStartMs: 0,
  isActiveMotion: false,
  displayedFps: null,
  lastRenderedMeta: "",
  lastMetaUpdate: 0,
  idleMetaTimer: null,
  pendingAcks: new Map(),
  nextReqId: 1,
  connectTimeout: null,
  reconnectTimer: null,
  gotFirstFrame: false,
};

function updateStreamMetaLabel(fpsValue) {
  const dim = state.display ? `${state.display.width}×${state.display.height}` : "";
  const rateLabel = fpsValue ? `${fpsValue} FPS` : "Idle";
  const key = `${rateLabel}|${dim}`;
  if (wsState.lastRenderedMeta === key) return;
  wsState.lastRenderedMeta = key;
  els.streamMeta.innerHTML = `<span class="meta-rate">${rateLabel}</span><span class="meta-codec"> · H.264</span>${dim ? `<span class="meta-dim"> · ${dim}</span>` : ""}`;
  els.streamMeta.dataset.tip = `${rateLabel} · H.264${dim ? ` · ${dim}pt` : ""}`;
}

function resetMotionMetrics() {
  if (wsState.idleMetaTimer) {
    clearTimeout(wsState.idleMetaTimer);
    wsState.idleMetaTimer = null;
  }
  wsState.lastFrameMs = 0;
  wsState.motionDeltas = [];
  wsState.burstCount = 0;
  wsState.burstStartMs = 0;
  wsState.isActiveMotion = false;
  wsState.displayedFps = null;
  wsState.lastRenderedMeta = "";
}

function computeActiveFps(now) {
  while (wsState.motionDeltas.length > 0 && now - wsState.motionDeltas[0].t > 700) {
    wsState.motionDeltas.shift();
  }
  if (wsState.motionDeltas.length < 4) return null;
  const recent = wsState.motionDeltas.slice(-15).map((s) => s.dt).sort((a, b) => a - b);
  const mid = Math.floor(recent.length / 2);
  const medianDt =
    recent.length % 2 === 1 ? recent[mid] : (recent[mid - 1] + recent[mid]) / 2;
  if (medianDt <= 0) return null;
  return clamp(Math.round(1000 / medianDt), 1, state.targetFps);
}

function hex2(n) {
  return (n & 0xff).toString(16).padStart(2, "0");
}

function teardownDecoder() {
  if (wsState.decoder) {
    try {
      if (wsState.decoder.state !== "closed") wsState.decoder.close();
    } catch {
      // ignore
    }
    wsState.decoder = null;
  }
  wsState.configuredCodec = null;
  wsState.awaitingKeyframe = true;
}

function drawVideoFrameToCanvas(videoFrame) {
  const fw = videoFrame.displayWidth || videoFrame.codedWidth;
  const fh = videoFrame.displayHeight || videoFrame.codedHeight;
  if (fw <= 0 || fh <= 0) return;

  const rot = (((state.display?.rotation || 0) % 360) + 360) % 360;
  const chrome = state.activeDevice?.chrome;
  const nativeLandscape =
    chrome?.nativeWidth && chrome?.nativeHeight
      ? chrome.nativeWidth > chrome.nativeHeight
      : false;
  const frameLandscape = fw > fh;
  // CoreSimulator IOSurface streams in native physical orientation (portrait on iPhone/iPad);
  // rotate on GPU canvas by `display.rotation` clockwise so landscape & upside-down fill upright!
  const applyRot = frameLandscape === nativeLandscape ? rot : 0;
  const swap = applyRot === 90 || applyRot === 270;
  const cw = swap ? fh : fw;
  const ch = swap ? fw : fh;

  if (els.liveCanvas.width !== cw || els.liveCanvas.height !== ch) {
    els.liveCanvas.width = cw;
    els.liveCanvas.height = ch;
  }

  canvasCtx.save();
  if (applyRot === 90) {
    canvasCtx.translate(cw, 0);
    canvasCtx.rotate(Math.PI / 2);
  } else if (applyRot === 180) {
    canvasCtx.translate(cw, ch);
    canvasCtx.rotate(Math.PI);
  } else if (applyRot === 270) {
    canvasCtx.translate(0, ch);
    canvasCtx.rotate(-Math.PI / 2);
  }
  canvasCtx.drawImage(videoFrame, 0, 0, fw, fh);
  canvasCtx.restore();
}

function applyDisplayUpdate(nextDisplay) {
  if (!nextDisplay) return;
  const prevRot = (((state.display?.rotation || 0) % 360) + 360) % 360;
  const nextRot = (((nextDisplay.rotation || 0) % 360) + 360) % 360;
  state.display = nextDisplay;
  wsState.lastRenderedMeta = "";
  if (wsState.gotFirstFrame) {
    updateStreamMetaLabel(wsState.isActiveMotion ? wsState.displayedFps : null);
  }
  fitViewport();
  if (prevRot !== nextRot && wsState.socket && wsState.socket.readyState === WebSocket.OPEN) {
    wsState.socket.send(JSON.stringify({ type: "keyframe" }));
  }
  if (state.inspectorOpen && prevRot !== nextRot) {
    setTimeout(loadInspector, 280);
  }
}

function createVideoDecoder() {
  teardownDecoder();
  wsState.decoder = new VideoDecoder({
    output: (videoFrame) => {
      try {
        // Shed canvas blit only under genuine decoder backlog (>4) so paced 120fps catch-ups
        // never drop paints or starve the active-motion idle timer below.
        const skipDraw = wsState.gotFirstFrame && wsState.decoder && wsState.decoder.decodeQueueSize > 4;
        if (!skipDraw) {
          drawVideoFrameToCanvas(videoFrame);
        }
      } finally {
        videoFrame.close();
      }

      const wasFirstFrame = !wsState.gotFirstFrame;
      wsState.gotFirstFrame = true;
      const now = performance.now();
      const dt = wsState.lastFrameMs > 0 ? now - wsState.lastFrameMs : 0;
      wsState.lastFrameMs = now;

      if (wasFirstFrame) {
        wsState.lastMetaUpdate = now;
        updateStreamMetaLabel(null);
      }

      const refreshIdleTimer = () => {
        if (wsState.idleMetaTimer) clearTimeout(wsState.idleMetaTimer);
        wsState.idleMetaTimer = setTimeout(() => {
          wsState.idleMetaTimer = null;
          wsState.isActiveMotion = false;
          wsState.burstCount = 0;
          wsState.burstStartMs = 0;
          wsState.motionDeltas = [];
          wsState.displayedFps = null;
          if (state.transportMode === "h264-ws" && wsState.gotFirstFrame) {
            updateStreamMetaLabel(null);
          }
        }, 1200);
      };

      if (wsState.isActiveMotion) {
        refreshIdleTimer();
      }

      // Hysteresis: require sustained continuous motion (>= 8 consecutive frames over >= 220ms)
      // so short micro-bursts like a blinking text cursor caret never flicker the badge to FPS.
      if (dt >= 3 && dt <= 140) {
        if (wsState.burstCount === 0) wsState.burstStartMs = now;
        wsState.burstCount += 1;
        wsState.motionDeltas.push({ t: now, dt });

        const justActivated =
          !wsState.isActiveMotion &&
          wsState.burstCount >= 8 &&
          now - wsState.burstStartMs >= 220;
        if (justActivated) {
          wsState.isActiveMotion = true;
        }

        if (wsState.isActiveMotion) {
          refreshIdleTimer();
          if (justActivated || now - wsState.lastMetaUpdate > 220) {
            wsState.lastMetaUpdate = now;
            const rawFps = computeActiveFps(now);
            if (rawFps) {
              wsState.displayedFps =
                wsState.displayedFps == null
                  ? rawFps
                  : clamp(Math.round(rawFps * 0.65 + wsState.displayedFps * 0.35), 1, state.targetFps);
              updateStreamMetaLabel(wsState.displayedFps);
            }
          }
        }
      } else if (dt > 140) {
        wsState.burstCount = 0;
        wsState.burstStartMs = 0;
        if (!wsState.isActiveMotion) {
          wsState.motionDeltas = [];
        }
      }
    },
    error: () => {
      // Recover automatically on decoder hiccup
      wsState.awaitingKeyframe = true;
      if (wsState.socket && wsState.socket.readyState === WebSocket.OPEN) {
        wsState.socket.send(JSON.stringify({ type: "keyframe" }));
      }
    },
  });
}

function handleBinaryPacket(arrayBuf) {
  if (arrayBuf.byteLength < 17) return;
  const view = new DataView(arrayBuf);
  const payloadLen = view.getUint32(0, false);
  if (17 + payloadLen > arrayBuf.byteLength) return;
  const flags = view.getUint8(4);
  const encW = view.getUint16(5, false);
  const encH = view.getUint16(7, false);
  const tsUs = Number(view.getBigUint64(9, false));
  const payload = new Uint8Array(arrayBuf, 17, payloadLen);

  if (!wsState.decoder || wsState.decoder.state === "closed") {
    createVideoDecoder();
  }

  if (flags & FLAG_CONFIG) {
    if (payload.length < 4) return;
    const codec = `avc1.${hex2(payload[1])}${hex2(payload[2])}${hex2(payload[3])}`;
    const configKey = `${codec}:${encW}x${encH}:${payload.length}`;
    if (wsState.configuredCodec !== configKey || wsState.decoder.state !== "configured") {
      try {
        wsState.decoder.configure({
          codec,
          codedWidth: encW,
          codedHeight: encH,
          description: payload,
          hardwareAcceleration: "prefer-hardware",
          optimizeForLatency: true,
        });
        wsState.configuredCodec = configKey;
        wsState.awaitingKeyframe = true;
      } catch {
        // Retry with default software/auto hardware acceleration
        try {
          wsState.decoder.configure({
            codec,
            codedWidth: encW,
            codedHeight: encH,
            description: payload,
            optimizeForLatency: true,
          });
          wsState.configuredCodec = configKey;
          wsState.awaitingKeyframe = true;
        } catch (err) {
          console.error("[ios-sim] VideoDecoder configure failed:", err);
          fallbackToJpeg("WebCodecs H.264 unavailable");
        }
      }
    }
    return;
  }

  if (wsState.decoder.state !== "configured") return;

  const isKey = Boolean(flags & FLAG_KEYFRAME);
  if (wsState.awaitingKeyframe && !isKey) return;

  // Keep glass-to-glass latency locked if browser tab genuinely stalls (>8 queued frames)
  if (wsState.decoder.decodeQueueSize > 8 && !isKey) {
    wsState.awaitingKeyframe = true;
    if (wsState.socket && wsState.socket.readyState === WebSocket.OPEN) {
      wsState.socket.send(JSON.stringify({ type: "keyframe" }));
    }
    return;
  }

  try {
    wsState.awaitingKeyframe = false;
    wsState.decoder.decode(
      new EncodedVideoChunk({
        type: isKey ? "key" : "delta",
        timestamp: tsUs,
        data: payload,
      })
    );
  } catch {
    wsState.awaitingKeyframe = true;
    if (wsState.socket && wsState.socket.readyState === WebSocket.OPEN) {
      wsState.socket.send(JSON.stringify({ type: "keyframe" }));
    }
  }
}

function stopNativeStream() {
  releaseAllLiveKeys();
  if (wsState.connectTimeout) {
    clearTimeout(wsState.connectTimeout);
    wsState.connectTimeout = null;
  }
  if (wsState.reconnectTimer) {
    clearTimeout(wsState.reconnectTimer);
    wsState.reconnectTimer = null;
  }
  if (wsState.idleMetaTimer) {
    clearTimeout(wsState.idleMetaTimer);
    wsState.idleMetaTimer = null;
  }
  for (const [, p] of wsState.pendingAcks) {
    p.reject(new Error("WebSocket closed"));
  }
  wsState.pendingAcks.clear();

  if (wsState.socket) {
    try {
      wsState.socket.onopen = null;
      wsState.socket.onmessage = null;
      wsState.socket.onerror = null;
      wsState.socket.onclose = null;
      wsState.socket.close();
    } catch {
      // ignore
    }
    wsState.socket = null;
  }
  wsState.udid = null;
  resetMotionMetrics();
  wsState.gotFirstFrame = false;
  teardownDecoder();
}

function stopAllStreams() {
  if (typeof endWheelTouch === "function") endWheelTouch();
  if (typeof endTrackpadPinch === "function") endTrackpadPinch();
  state.streamLoopId += 1;
  stopNativeStream();
  state.transportMode = "idle";
  if (typeof renderTouchIndicators === "function") renderTouchIndicators();
}

function startActiveStream() {
  if (!state.activeDevice || state.activeDevice.state !== "Booted" || !state.streaming) return;
  const udid = state.activeDevice.udid;

  // If already connected to same UDID over native WS, just ensure FPS is synced
  if (
    state.transportMode === "h264-ws" &&
    wsState.socket &&
    wsState.socket.readyState === WebSocket.OPEN &&
    wsState.udid === udid
  ) {
    wsState.socket.send(JSON.stringify({ type: "setFps", fps: state.targetFps }));
    return;
  }

  const canWebCodecs = typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined";
  const canWs = Boolean(state.streamInfo?.wsUrl && state.streamInfo?.wsToken);

  if (canWebCodecs && canWs) {
    startNativeWsStream(udid);
  } else {
    fallbackToJpeg(!canWebCodecs ? "WebCodecs unavailable" : "Native stream unavailable");
  }
}

function startNativeWsStream(udid) {
  stopAllStreams();
  state.transportMode = "h264-ws";
  els.liveCanvas.classList.remove("hidden");
  els.liveImg.classList.add("hidden");
  els.streamMeta.textContent = `Connecting ${state.targetFps} FPS…`;

  const { wsUrl, wsToken } = state.streamInfo;
  const url = `${wsUrl}/?token=${encodeURIComponent(wsToken)}&udid=${encodeURIComponent(udid)}&fps=${state.targetFps}&scale=${state.streamScale}`;

  let ws;
  try {
    ws = createHostWebSocket(url);
  } catch (err) {
    fallbackToJpeg(`WebSocket blocked (${err.message})`);
    return;
  }

  ws.binaryType = "arraybuffer";
  wsState.socket = ws;
  wsState.udid = udid;
  wsState.gotFirstFrame = false;
  wsState.frameTimes = [];
  createVideoDecoder();

  // If WS is blocked by CSP or fails to deliver a frame within 2.8s, fall back seamlessly
  wsState.connectTimeout = setTimeout(() => {
    if (wsState.socket === ws && !wsState.gotFirstFrame) {
      fallbackToJpeg("Switching to compatibility stream");
    }
  }, 2800);

  ws.onopen = () => {
    if (wsState.socket !== ws) return;
    wsState.lastRenderedMeta = "";
    updateStreamMetaLabel(null);
  };

  ws.onmessage = (evt) => {
    if (wsState.socket !== ws) return;
    if (evt.data instanceof ArrayBuffer) {
      handleBinaryPacket(evt.data);
      return;
    }
    if (typeof evt.data === "string") {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === "meta" && msg.display) {
          applyDisplayUpdate(msg.display);
        } else if (msg.type === "ack" && msg.reqId && wsState.pendingAcks.has(msg.reqId)) {
          const pending = wsState.pendingAcks.get(msg.reqId);
          wsState.pendingAcks.delete(msg.reqId);
          if (msg.ok) pending.resolve({ ok: true, result: msg.result });
          else pending.reject(new Error(msg.error || "Action failed"));
        } else if (msg.type === "error") {
          showToast(msg.message, 3000);
        }
      } catch {
        // ignore
      }
    }
  };

  ws.onerror = () => {
    if (wsState.socket !== ws) return;
    if (!wsState.gotFirstFrame) {
      fallbackToJpeg("Direct stream blocked — using fallback");
    }
  };

  ws.onclose = () => {
    if (wsState.socket !== ws) return;
    const hadFrames = wsState.gotFirstFrame;
    stopNativeStream();
    if (!state.streaming || !state.activeDevice || state.activeDevice.state !== "Booted") return;
    if (hadFrames) {
      els.streamMeta.textContent = "Reconnecting…";
      wsState.reconnectTimer = setTimeout(() => {
        if (state.streaming && state.activeDevice?.state === "Booted") {
          startNativeWsStream(state.activeDevice.udid);
        }
      }, 600);
    } else {
      fallbackToJpeg("Fallback JPEG stream");
    }
  };
}

function fallbackToJpeg(reason) {
  stopNativeStream();
  if (state.transportMode === "jpeg-fallback") return;
  state.transportMode = "jpeg-fallback";
  els.liveCanvas.classList.add("hidden");
  els.liveImg.classList.remove("hidden");
  if (reason) showToast(reason, 2200);
  startFallbackJpegLoop();
}

async function startFallbackJpegLoop() {
  if (!state.activeDevice || state.activeDevice.state !== "Booted" || !state.streaming) return;
  const udid = state.activeDevice.udid;
  const myLoopId = ++state.streamLoopId;
  state.lastSeq = 0;

  while (myLoopId === state.streamLoopId && state.streaming && state.activeDevice?.udid === udid) {
    try {
      const frame = await callServer("app_get_frame", {
        udid,
        sinceSeq: state.lastSeq,
        fps: Math.min(24, state.targetFps),
        quality: 74,
        scale: 0.48,
      });
      if (myLoopId !== state.streamLoopId) break;
      if (frame?.display) {
        const changed =
          frame.display.width !== state.display?.width ||
          frame.display.height !== state.display?.height;
        state.display = frame.display;
        if (changed) fitViewport();
      }
      if (frame?.dataUrl) els.liveImg.src = frame.dataUrl;
      if (frame?.seq) state.lastSeq = frame.seq;
      if (state.display) {
        const fpsLabel = frame?.fps ? `${frame.fps} FPS` : "LIVE";
        els.streamMeta.textContent = `${fpsLabel} · JPEG · ${state.display.width}×${state.display.height}`;
      }
      await new Promise((r) => setTimeout(r, 8));
    } catch {
      if (myLoopId !== state.streamLoopId) break;
      els.streamMeta.textContent = "Reconnecting…";
      await new Promise((r) => setTimeout(r, 900));
    }
  }
}

// Fast WS input helper (sub-10ms touch/swipe/key) with seamless MCP fallback
const WS_FAST_ACTIONS = new Set([
  "tap",
  "swipe",
  "type",
  "key",
  "button",
  "rotate",
  "appearance",
  "clipboard",
]);

function canLiveTouch() {
  return Boolean(
    state.activeDevice &&
      state.activeDevice.state === "Booted" &&
      wsState.socket &&
      wsState.socket.readyState === WebSocket.OPEN &&
      wsState.udid === state.activeDevice.udid
  );
}

// Pre-allocated zero-GC binary buffers for sub-millisecond WebSocket touch & keyboard frames
const t1Buf = new ArrayBuffer(12);
const t1U8 = new Uint8Array(t1Buf);
const t1View = new DataView(t1Buf);
const t2Buf = new ArrayBuffer(20);
const t2U8 = new Uint8Array(t2Buf);
const t2View = new DataView(t2Buf);
const kBuf = new ArrayBuffer(4);
const kU8 = new Uint8Array(kBuf);

// Physical Mac keyboard KeyboardEvent.code -> USB HID Page 0x07 usage code (matches Simulator.app)
const DOM_CODE_TO_HID = {
  KeyA: 4, KeyB: 5, KeyC: 6, KeyD: 7, KeyE: 8, KeyF: 9, KeyG: 10, KeyH: 11,
  KeyI: 12, KeyJ: 13, KeyK: 14, KeyL: 15, KeyM: 16, KeyN: 17, KeyO: 18, KeyP: 19,
  KeyQ: 20, KeyR: 21, KeyS: 22, KeyT: 23, KeyU: 24, KeyV: 25, KeyW: 26, KeyX: 27,
  KeyY: 28, KeyZ: 29,
  Digit1: 30, Digit2: 31, Digit3: 32, Digit4: 33, Digit5: 34,
  Digit6: 35, Digit7: 36, Digit8: 37, Digit9: 38, Digit0: 39,
  Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44,
  Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48, Backslash: 49,
  Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56,
  CapsLock: 57,
  Home: 74, PageUp: 75, Delete: 76, End: 77, PageDown: 78,
  ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82,
  NumpadDivide: 84, NumpadMultiply: 85, NumpadSubtract: 86, NumpadAdd: 87, NumpadEnter: 88,
  Numpad1: 89, Numpad2: 90, Numpad3: 91, Numpad4: 92, Numpad5: 93,
  Numpad6: 94, Numpad7: 95, Numpad8: 96, Numpad9: 97, Numpad0: 98, NumpadDecimal: 99,
  ControlLeft: 224, ShiftLeft: 225, AltLeft: 226,
  ControlRight: 228, ShiftRight: 229, AltRight: 230,
};

const pressedHidKeys = new Set();

function sendLiveKey(op, keycode) {
  if (!canLiveTouch()) return false;
  kU8[0] = 0x03;
  kU8[1] = op & 0xff; // 1=down, 0=up, 2=tap
  kU8[2] = keycode & 0xff;
  kU8[3] = 0;
  wsState.socket.send(kBuf);
  return true;
}

function sendLiveKeyCombo(keycode, modifiers = []) {
  if (!canLiveTouch()) return false;
  for (const m of modifiers) sendLiveKey(1, m);
  sendLiveKey(1, keycode);
  sendLiveKey(0, keycode);
  for (let i = modifiers.length - 1; i >= 0; i--) sendLiveKey(0, modifiers[i]);
  return true;
}

function releaseAllLiveKeys() {
  if (pressedHidKeys.size === 0) return;
  for (const code of pressedHidKeys) {
    sendLiveKey(0, code);
  }
  pressedHidKeys.clear();
}

function sendLiveTouch1(phase, rx, ry, edge = 0) {
  if (!canLiveTouch()) return false;
  t1U8[0] = 0x01;
  t1U8[1] = phase === "d" ? 0 : phase === "u" ? 2 : 1;
  t1U8[2] = edge & 0xff;
  t1U8[3] = (Math.round((state.display?.rotation || 0) / 90) & 0x03);
  t1View.setFloat32(4, rx, true);
  t1View.setFloat32(8, ry, true);
  wsState.socket.send(t1Buf);
  return true;
}

function sendLiveTouch2(phase, rx1, ry1, rx2, ry2) {
  if (!canLiveTouch()) return false;
  t2U8[0] = 0x02;
  t2U8[1] = phase === "d" ? 0 : phase === "u" ? 2 : 1;
  t2U8[2] = 0;
  t2U8[3] = (Math.round((state.display?.rotation || 0) / 90) & 0x03);
  t2View.setFloat32(4, rx1, true);
  t2View.setFloat32(8, ry1, true);
  t2View.setFloat32(12, rx2, true);
  t2View.setFloat32(16, ry2, true);
  wsState.socket.send(t2Buf);
  return true;
}

function sendInstantButton(button, holdMs) {
  if (canLiveTouch()) {
    const payload = { type: "hidButton", button };
    if (holdMs) payload.holdMs = holdMs;
    wsState.socket.send(JSON.stringify(payload));
    return Promise.resolve();
  }
  return interact("button", { button, ...(holdMs ? { duration: holdMs / 1000 } : {}) });
}

function sendInstantButtonState(button, btnState) {
  if (canLiveTouch()) {
    wsState.socket.send(JSON.stringify({ type: "hidButton", button, state: btnState }));
    return true;
  }
  if (btnState === "down" || btnState === "on" || btnState === "off") {
    interact("button", { button, state: btnState }).catch(() => {});
    return true;
  }
  return false;
}

function toggleRingerMute() {
  if (!state.activeDevice || state.activeDevice.state !== "Booted") return;
  const chrome = resolveDeviceChrome(state.activeDevice, state.display);
  state.muted = !state.muted;
  syncMuteButton();
  if (chrome.hasRingerSwitch && !chrome.hasActionButton) {
    sendInstantButtonState("mute", state.muted ? "on" : "off");
  } else {
    // Modern iPhone Action Button toggles Silent/Ring when held ~700ms
    sendInstantButton("action", 700).catch((e) => showToast(e.message, 2500));
  }
  showToast(state.muted ? "Silent mode toggled" : "Ring mode toggled", 1400);
}

async function performRotate(direction = "left") {
  if (state.rotating || !state.activeDevice || state.activeDevice.state !== "Booted") return;
  state.rotating = true;
  els.btnRotate.classList.add("active");
  try {
    const res = await interact("rotate", { direction });
    const nextDisplay = res?.result?.display || res?.display;
    if (nextDisplay) {
      applyDisplayUpdate(nextDisplay);
    }
  } catch (e) {
    showToast(e.message, 3200);
  } finally {
    state.rotating = false;
    els.btnRotate.classList.remove("active");
  }
}

async function interact(action, extra = {}) {
  if (!state.activeDevice) throw new Error("No simulator selected");

  if (
    WS_FAST_ACTIONS.has(action) &&
    wsState.socket &&
    wsState.socket.readyState === WebSocket.OPEN &&
    wsState.udid === state.activeDevice.udid
  ) {
    const reqId = wsState.nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        wsState.pendingAcks.delete(reqId);
        reject(new Error("Input timed out"));
      }, 10_000);
      wsState.pendingAcks.set(reqId, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      wsState.socket.send(JSON.stringify({ type: "interact", reqId, action, ...extra }));
    });
  }

  return callServer("app_interact", {
    udid: state.activeDevice.udid,
    action,
    ...extra,
  });
}

// =============================================================================
// Simulator.app-Native Real-Time Mouse, Trackpad, Edge Swipe & Pinch Engine
// =============================================================================
function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function toScreenPoint(clientX, clientY) {
  const rect = els.screenFrame.getBoundingClientRect();
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const rawRx = (clientX - rect.left) / w;
  const rawRy = (clientY - rect.top) / h;
  const rx = clamp(rawRx, 0, 1);
  const ry = clamp(rawRy, 0, 1);
  const x = Math.round(rx * (state.display?.width || 402));
  const y = Math.round(ry * (state.display?.height || 874));
  return { x, y, rx, ry, rawRx, rawRy, px: rx * w, py: ry * h, rect };
}

function detectEdge(rawRx, rawRy) {
  // Bottom Home Indicator / App Switcher (generous hit zone + bezel grab)
  if (rawRy >= 0.955) return 3;
  // Top Control Center / Notification Center
  if (rawRy <= 0.048) return 1;
  // Left iOS Back Swipe
  if (rawRx <= 0.036) return 2;
  // Right Edge Swipe
  if (rawRx >= 0.964) return 4;
  return 0;
}

function showRipple(px, py) {
  const dot = document.createElement("div");
  dot.className = "touch-ripple";
  dot.style.left = `${px}px`;
  dot.style.top = `${py}px`;
  els.fxLayer.appendChild(dot);
  setTimeout(() => dot.remove(), 420);
}

function positionDot(el, px, py, pressed) {
  el.style.transform = `translate3d(${px}px, ${py}px, 0)`;
  el.classList.toggle("pressed", Boolean(pressed));
  el.classList.remove("hidden");
}

// Two-finger Option pinch/zoom + Option+Shift pan state (matching Simulator.app)
const pinchState = {
  optionHeld: false,
  shiftHeld: false,
  pointerOver: false,
  anchor: { rx: 0.5, ry: 0.5 },
  lastPtr: { rx: 0.62, ry: 0.5 },
};

function isAltKeyEvent(e) {
  return Boolean(e && (e.key === "Alt" || e.key === "AltGraph" || e.code === "AltLeft" || e.code === "AltRight"));
}

function isShiftKeyEvent(e) {
  return Boolean(e && (e.key === "Shift" || e.code === "ShiftLeft" || e.code === "ShiftRight"));
}

function isTextInputElement(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = (el.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}

function isTextInputFocused(e) {
  return isTextInputElement(document.activeElement) || isTextInputElement(e?.target);
}

let pointerState = null;

const trackpadPinch = {
  active: false,
  anchorRx: 0.5,
  anchorRy: 0.5,
  radius: 0.14,
  endTimer: null,
  lastSendMs: 0,
  moveTimer: 0,
};

function getPinchFingers() {
  const f1 = {
    rx: clamp(pinchState.lastPtr.rx, 0.005, 0.995),
    ry: clamp(pinchState.lastPtr.ry, 0.005, 0.995),
  };
  const f2 = {
    rx: clamp(2 * pinchState.anchor.rx - f1.rx, 0.005, 0.995),
    ry: clamp(2 * pinchState.anchor.ry - f1.ry, 0.005, 0.995),
  };
  return { f1, f2 };
}

function renderTouchIndicators() {
  const rect = els.screenFrame.getBoundingClientRect();
  const w = rect.width;
  const h = rect.height;

  if (state.inspectorOpen || state.activeDevice?.state !== "Booted" || w < 10 || h < 10) {
    els.touchDot1.classList.add("hidden");
    els.touchDot2.classList.add("hidden");
    els.pinchCenter.classList.add("hidden");
    els.deviceShell.classList.remove("pinch-mode");
    return;
  }

  // Trackpad two-finger pinch visualization
  if (trackpadPinch.active) {
    const x1 = clamp(trackpadPinch.anchorRx - trackpadPinch.radius, 0.01, 0.99);
    const x2 = clamp(trackpadPinch.anchorRx + trackpadPinch.radius, 0.01, 0.99);
    const y = trackpadPinch.anchorRy;
    positionDot(els.touchDot1, x1 * w, y * h, true);
    positionDot(els.touchDot2, x2 * w, y * h, true);
    els.pinchCenter.style.transform = `translate3d(${trackpadPinch.anchorRx * w}px, ${y * h}px, 0)`;
    els.pinchCenter.classList.remove("hidden");
    els.deviceShell.classList.remove("pinch-mode");
    return;
  }

  // Option-key Simulator.app two-finger pinch/zoom visualization
  const showOptionPinch =
    (pointerState && pointerState.mode === "touch2") ||
    (pinchState.optionHeld && pinchState.pointerOver && (!pointerState || pointerState.mode === "touch2"));

  if (showOptionPinch) {
    const { f1, f2 } = getPinchFingers();
    const pressed = Boolean(pointerState && pointerState.mode === "touch2");
    positionDot(els.touchDot1, f1.rx * w, f1.ry * h, pressed);
    positionDot(els.touchDot2, f2.rx * w, f2.ry * h, pressed);
    els.pinchCenter.style.transform = `translate3d(${pinchState.anchor.rx * w}px, ${pinchState.anchor.ry * h}px, 0)`;
    els.pinchCenter.classList.remove("hidden");
    els.deviceShell.classList.add("pinch-mode");
    return;
  }

  els.deviceShell.classList.remove("pinch-mode");
  els.touchDot2.classList.add("hidden");
  els.pinchCenter.classList.add("hidden");

  // Active single-finger live touch ring (subtle tactile feedback while pressed)
  if (pointerState && pointerState.mode === "touch1") {
    positionDot(els.touchDot1, pointerState.curPx, pointerState.curPy, true);
  } else {
    els.touchDot1.classList.add("hidden");
  }
}

function flushPointerMove() {
  if (!pointerState) return;
  if (pointerState.moveTimer) {
    clearTimeout(pointerState.moveTimer);
    pointerState.moveTimer = 0;
  }
  pointerState.lastSendMs = performance.now();
  if (pointerState.mode === "touch1") {
    if (
      Math.abs(pointerState.lastRx - pointerState.sentRx) > 0.0002 ||
      Math.abs(pointerState.lastRy - pointerState.sentRy) > 0.0002
    ) {
      sendLiveTouch1("m", pointerState.lastRx, pointerState.lastRy, pointerState.edge);
      pointerState.sentRx = pointerState.lastRx;
      pointerState.sentRy = pointerState.lastRy;
    }
  } else if (pointerState.mode === "touch2") {
    const { f1, f2 } = getPinchFingers();
    sendLiveTouch2("m", f1.rx, f1.ry, f2.rx, f2.ry);
    pointerState.sentF1 = f1;
    pointerState.sentF2 = f2;
  }
}

function scheduleImmediatePointerMove() {
  if (!pointerState) return;
  // Send immediately with 0ms delay (capped at 250Hz / 4ms) instead of waiting for next rAF!
  const elapsed = performance.now() - (pointerState.lastSendMs || 0);
  if (elapsed >= 4) {
    flushPointerMove();
  } else if (!pointerState.moveTimer) {
    pointerState.moveTimer = setTimeout(flushPointerMove, Math.max(1, Math.ceil(4 - elapsed)));
  }
}

function endPointerTouch(clientX, clientY) {
  if (!pointerState) return;
  const ps = pointerState;
  pointerState = null;

  if (ps.moveTimer) {
    clearTimeout(ps.moveTimer);
    ps.moveTimer = 0;
  }

  try {
    els.deviceShell.releasePointerCapture(ps.pointerId);
  } catch {
    // ignore
  }

  const end =
    typeof clientX === "number" && typeof clientY === "number"
      ? toScreenPoint(clientX, clientY)
      : {
          rx: ps.lastRx,
          ry: ps.lastRy,
          px: ps.curPx,
          py: ps.curPy,
          x: Math.round(ps.lastRx * (state.display?.width || 402)),
          y: Math.round(ps.lastRy * (state.display?.height || 874)),
        };

  if (ps.mode === "touch1") {
    if (
      Math.abs(end.rx - ps.sentRx) > 0.0005 ||
      Math.abs(end.ry - ps.sentRy) > 0.0005
    ) {
      sendLiveTouch1("m", end.rx, end.ry, ps.edge);
    }
    sendLiveTouch1("u", end.rx, end.ry, ps.edge);
  } else if (ps.mode === "touch2") {
    pinchState.lastPtr = { rx: end.rx, ry: end.ry };
    const { f1, f2 } = getPinchFingers();
    sendLiveTouch2("u", f1.rx, f1.ry, f2.rx, f2.ry);
  } else if (ps.mode === "fallback") {
    const elapsed = (Date.now() - ps.startTime) / 1000;
    (async () => {
      try {
        if (ps.moved) {
          const duration = clamp(elapsed, 0.12, 1.2);
          await interact("swipe", {
            startX: ps.startX,
            startY: ps.startY,
            endX: end.x,
            endY: end.y,
            duration,
          });
        } else if (elapsed >= 0.55) {
          showRipple(end.px, end.py);
          await interact("tap", { x: end.x, y: end.y, hold: Math.min(2.5, elapsed) });
        } else {
          showRipple(end.px, end.py);
          await interact("tap", { x: end.x, y: end.y });
        }
      } catch (err) {
        showToast(err.message, 2800);
      }
    })();
  }

  renderTouchIndicators();
}

// Live continuous trackpad / mouse-wheel touch state
const wheelTouch = {
  active: false,
  anchorX: 0.5,
  anchorY: 0.5,
  curX: 0.5,
  curY: 0.5,
  lastSendMs: 0,
  moveTimer: 0,
  endTimer: null,
};

function flushWheelMove() {
  if (wheelTouch.moveTimer) {
    clearTimeout(wheelTouch.moveTimer);
    wheelTouch.moveTimer = 0;
  }
  if (wheelTouch.active) {
    wheelTouch.lastSendMs = performance.now();
    sendLiveTouch1("m", wheelTouch.curX, wheelTouch.curY, 0);
  }
}

function endWheelTouch() {
  if (wheelTouch.endTimer) {
    clearTimeout(wheelTouch.endTimer);
    wheelTouch.endTimer = null;
  }
  if (wheelTouch.moveTimer) {
    clearTimeout(wheelTouch.moveTimer);
    wheelTouch.moveTimer = 0;
  }
  if (wheelTouch.active) {
    wheelTouch.active = false;
    sendLiveTouch1("u", wheelTouch.curX, wheelTouch.curY, 0);
  }
}

function flushTrackpadPinchMove() {
  if (trackpadPinch.moveTimer) {
    clearTimeout(trackpadPinch.moveTimer);
    trackpadPinch.moveTimer = 0;
  }
  if (trackpadPinch.active) {
    trackpadPinch.lastSendMs = performance.now();
    const x1 = clamp(trackpadPinch.anchorRx - trackpadPinch.radius, 0.01, 0.99);
    const x2 = clamp(trackpadPinch.anchorRx + trackpadPinch.radius, 0.01, 0.99);
    sendLiveTouch2("m", x1, trackpadPinch.anchorRy, x2, trackpadPinch.anchorRy);
  }
}

function endTrackpadPinch() {
  if (trackpadPinch.endTimer) {
    clearTimeout(trackpadPinch.endTimer);
    trackpadPinch.endTimer = null;
  }
  if (trackpadPinch.moveTimer) {
    clearTimeout(trackpadPinch.moveTimer);
    trackpadPinch.moveTimer = 0;
  }
  if (trackpadPinch.active) {
    const x1 = clamp(trackpadPinch.anchorRx - trackpadPinch.radius, 0.01, 0.99);
    const x2 = clamp(trackpadPinch.anchorRx + trackpadPinch.radius, 0.01, 0.99);
    const y = trackpadPinch.anchorRy;
    trackpadPinch.active = false;
    sendLiveTouch2("u", x1, y, x2, y);
    renderTouchIndicators();
  }
}

els.deviceShell.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

els.deviceShell.addEventListener("pointerenter", (e) => {
  pinchState.pointerOver = true;
  pinchState.optionHeld = Boolean(e.altKey) && !isTextInputFocused();
  pinchState.shiftHeld = Boolean(e.shiftKey);
  const pt = toScreenPoint(e.clientX, e.clientY);
  pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };
  renderTouchIndicators();
});

els.deviceShell.addEventListener("pointerleave", (e) => {
  pinchState.pointerOver = false;
  els.coordBadge.classList.add("hidden");
  if (state.hoveredElement) {
    inspectorHit.hits = [];
    inspectorHit.stackIdx = 0;
    inspectorHit.hitsSig = "";
    setHoveredElement(null);
  }
  if (!pointerState) {
    pinchState.optionHeld = Boolean(e?.altKey) && !isTextInputFocused();
    pinchState.shiftHeld = Boolean(e?.shiftKey);
    renderTouchIndicators();
  }
});

els.deviceShell.addEventListener("pointerdown", (e) => {
  if (e.target.closest?.(".hw-btn")) return;
  if (state.inspectorOpen || e.button !== 0) return;
  if (!state.activeDevice || state.activeDevice.state !== "Booted") return;

  endWheelTouch();
  endTrackpadPinch();

  els.deviceShell.focus({ preventScroll: true });
  try {
    els.deviceShell.setPointerCapture(e.pointerId);
  } catch {
    // ignore
  }

  const pt = toScreenPoint(e.clientX, e.clientY);
  pinchState.pointerOver = true;
  pinchState.optionHeld = e.altKey;
  pinchState.shiftHeld = e.shiftKey;
  pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };

  if (canLiveTouch()) {
    if (e.altKey) {
      const { f1, f2 } = getPinchFingers();
      sendLiveTouch2("d", f1.rx, f1.ry, f2.rx, f2.ry);
      pointerState = {
        mode: "touch2",
        pointerId: e.pointerId,
        curPx: pt.px,
        curPy: pt.py,
        lastRx: pt.rx,
        lastRy: pt.ry,
        sentF1: f1,
        sentF2: f2,
        lastSendMs: 0,
        moveTimer: 0,
      };
    } else {
      const edge = detectEdge(pt.rawRx, pt.rawRy);
      sendLiveTouch1("d", pt.rx, pt.ry, edge);
      pointerState = {
        mode: "touch1",
        pointerId: e.pointerId,
        edge,
        curPx: pt.px,
        curPy: pt.py,
        lastRx: pt.rx,
        lastRy: pt.ry,
        sentRx: pt.rx,
        sentRy: pt.ry,
        lastSendMs: 0,
        moveTimer: 0,
      };
    }
    renderTouchIndicators();
  } else {
    pointerState = {
      mode: "fallback",
      pointerId: e.pointerId,
      startX: pt.x,
      startY: pt.y,
      startPx: pt.px,
      startPy: pt.py,
      curPx: pt.px,
      curPy: pt.py,
      lastRx: pt.rx,
      lastRy: pt.ry,
      startTime: Date.now(),
      moved: false,
      lastSendMs: 0,
      moveTimer: 0,
    };
  }
});

els.deviceShell.addEventListener("pointermove", (e) => {
  const pt = toScreenPoint(e.clientX, e.clientY);

  if (state.inspectorOpen) {
    els.coordBadge.textContent = `${pt.x}, ${pt.y}`;
    els.coordBadge.classList.remove("hidden");
    return;
  }
  els.coordBadge.classList.add("hidden");

  // Self-heal modifier & pointer button state (e.g. if keyup or pointerup was missed on blur/iframe exit)
  const altNow = Boolean(e.altKey) && (!isTextInputFocused() || pointerState?.mode === "touch2");
  const altChanged = pinchState.optionHeld !== altNow;
  pinchState.optionHeld = altNow;
  pinchState.shiftHeld = Boolean(e.shiftKey);

  if (pointerState && pointerState.pointerId === e.pointerId && e.buttons === 0) {
    endPointerTouch(e.clientX, e.clientY);
    return;
  }
  if (pointerState?.mode === "touch2" && !altNow) {
    endPointerTouch(e.clientX, e.clientY);
    return;
  }

  // Option+Shift shifts the two-finger pinch center together with the cursor (just like Simulator.app)
  const shiftingPinch =
    (e.shiftKey || pinchState.shiftHeld) &&
    (pinchState.optionHeld || pointerState?.mode === "touch2");
  if (shiftingPinch) {
    const drx = pt.rx - pinchState.lastPtr.rx;
    const dry = pt.ry - pinchState.lastPtr.ry;
    pinchState.anchor.rx = clamp(pinchState.anchor.rx + drx, 0.06, 0.94);
    pinchState.anchor.ry = clamp(pinchState.anchor.ry + dry, 0.06, 0.94);
  }
  pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };

  if (pointerState && pointerState.pointerId === e.pointerId) {
    pointerState.curPx = pt.px;
    pointerState.curPy = pt.py;
    pointerState.lastRx = pt.rx;
    pointerState.lastRy = pt.ry;

    if (pointerState.mode === "touch1" || pointerState.mode === "touch2") {
      scheduleImmediatePointerMove();
      renderTouchIndicators();
    } else if (pointerState.mode === "fallback") {
      const dist = Math.hypot(pt.px - pointerState.startPx, pt.py - pointerState.startPy);
      if (dist > 10) pointerState.moved = true;
    }
  } else if ((pinchState.optionHeld && pinchState.pointerOver) || altChanged) {
    renderTouchIndicators();
  }
});

els.deviceShell.addEventListener("pointerup", (e) => {
  pinchState.optionHeld = Boolean(e.altKey) && !isTextInputFocused();
  pinchState.shiftHeld = Boolean(e.shiftKey);
  if (!pointerState || pointerState.pointerId !== e.pointerId) return;
  endPointerTouch(e.clientX, e.clientY);
});

els.deviceShell.addEventListener("pointercancel", (e) => {
  pinchState.optionHeld = Boolean(e.altKey) && !isTextInputFocused();
  pinchState.shiftHeld = Boolean(e.shiftKey);
  if (!pointerState || pointerState.pointerId !== e.pointerId) return;
  endPointerTouch(e.clientX, e.clientY);
});

els.deviceShell.addEventListener("lostpointercapture", (e) => {
  if (pointerState && pointerState.pointerId === e.pointerId) {
    endPointerTouch();
  }
});

// Fallback wheel accumulator (only used when WS live touch is unavailable)
let wheelAccumY = 0;
let wheelAccumX = 0;
let wheelPoint = null;
let wheelTimer = null;

els.deviceShell.addEventListener(
  "wheel",
  (e) => {
    if (!state.activeDevice || state.activeDevice.state !== "Booted" || state.inspectorOpen) return;
    e.preventDefault();

    const pt = toScreenPoint(e.clientX, e.clientY);

    // 1) Native MacBook trackpad pinch-to-zoom (ctrlKey + wheel) -> live two-finger touch2!
    if (e.ctrlKey && canLiveTouch()) {
      endWheelTouch();
      if (!trackpadPinch.active) {
        trackpadPinch.active = true;
        trackpadPinch.anchorRx = clamp(pt.rx, 0.18, 0.82);
        trackpadPinch.anchorRy = clamp(pt.ry, 0.18, 0.82);
        trackpadPinch.radius = 0.14;
        const x1 = clamp(trackpadPinch.anchorRx - trackpadPinch.radius, 0.01, 0.99);
        const x2 = clamp(trackpadPinch.anchorRx + trackpadPinch.radius, 0.01, 0.99);
        sendLiveTouch2("d", x1, trackpadPinch.anchorRy, x2, trackpadPinch.anchorRy);
      }
      const zoomFactor = Math.exp(-clamp(e.deltaY, -40, 40) * 0.012);
      trackpadPinch.radius = clamp(trackpadPinch.radius * zoomFactor, 0.035, 0.45);

      const elapsed = performance.now() - (trackpadPinch.lastSendMs || 0);
      if (elapsed >= 4) {
        flushTrackpadPinchMove();
      } else if (!trackpadPinch.moveTimer) {
        trackpadPinch.moveTimer = setTimeout(flushTrackpadPinchMove, Math.max(1, Math.ceil(4 - elapsed)));
      }
      renderTouchIndicators();

      if (trackpadPinch.endTimer) clearTimeout(trackpadPinch.endTimer);
      trackpadPinch.endTimer = setTimeout(endTrackpadPinch, 130);
      return;
    }

    // 2) Native live continuous trackpad & mouse-wheel scrolling via IndigoHID touch stream
    if (canLiveTouch()) {
      endTrackpadPinch();
      if (pointerState) return; // Don't interfere with active click-drag

      let rawDx = e.deltaX;
      let rawDy = e.deltaY;
      if (e.deltaMode === 1) {
        rawDx *= 28;
        rawDy *= 28;
      } else if (e.deltaMode === 2) {
        rawDx *= pt.rect.width * 0.8;
        rawDy *= pt.rect.height * 0.8;
      }
      if (Math.abs(rawDx) < 0.2 && Math.abs(rawDy) < 0.2) return;

      if (!wheelTouch.active) {
        wheelTouch.anchorX = clamp(pt.rx, 0.18, 0.82);
        wheelTouch.anchorY = clamp(pt.ry, 0.2, 0.8);
        wheelTouch.curX = wheelTouch.anchorX;
        wheelTouch.curY = wheelTouch.anchorY;
        wheelTouch.lastSendMs = 0;
        wheelTouch.active = true;
        sendLiveTouch1("d", wheelTouch.curX, wheelTouch.curY, 0);
      }

      const gain = 1.15;
      const dx = clamp((-rawDx / Math.max(120, pt.rect.width)) * gain, -0.15, 0.15);
      const dy = clamp((-rawDy / Math.max(200, pt.rect.height)) * gain, -0.15, 0.15);

      let nextX = wheelTouch.curX + dx;
      let nextY = wheelTouch.curY + dy;

      // Seamlessly lift & re-anchor when approaching screen edges for endless scrolling
      if (nextY < 0.1 || nextY > 0.9 || nextX < 0.08 || nextX > 0.92) {
        sendLiveTouch1("u", wheelTouch.curX, wheelTouch.curY, 0);
        wheelTouch.curX = wheelTouch.anchorX;
        wheelTouch.curY = wheelTouch.anchorY;
        sendLiveTouch1("d", wheelTouch.curX, wheelTouch.curY, 0);
        nextX = clamp(wheelTouch.curX + dx, 0.1, 0.9);
        nextY = clamp(wheelTouch.curY + dy, 0.1, 0.9);
      }

      wheelTouch.curX = nextX;
      wheelTouch.curY = nextY;

      const elapsed = performance.now() - (wheelTouch.lastSendMs || 0);
      if (elapsed >= 4) {
        flushWheelMove();
      } else if (!wheelTouch.moveTimer) {
        wheelTouch.moveTimer = setTimeout(flushWheelMove, Math.max(1, Math.ceil(4 - elapsed)));
      }

      if (wheelTouch.endTimer) clearTimeout(wheelTouch.endTimer);
      wheelTouch.endTimer = setTimeout(endWheelTouch, 115);
      return;
    }

    // 3) Fallback JPEG mode scroll
    wheelAccumY += e.deltaY;
    wheelAccumX += e.deltaX;
    wheelPoint = pt;

    if (!wheelTimer) {
      wheelTimer = setTimeout(async () => {
        const dy = wheelAccumY;
        const dx = wheelAccumX;
        const p = wheelPoint;
        wheelAccumY = 0;
        wheelAccumX = 0;
        wheelTimer = null;
        if (!p || (Math.abs(dy) < 6 && Math.abs(dx) < 6)) return;

        const w = state.display?.width || 402;
        const h = state.display?.height || 874;
        const clampedDy = clamp(dy * 1.4, -280, 280);
        const clampedDx = clamp(dx * 1.4, -200, 200);
        const endX = clamp(Math.round(p.x - clampedDx), 12, w - 12);
        const endY = clamp(Math.round(p.y - clampedDy), 40, h - 40);
        try {
          await interact("swipe", {
            startX: p.x,
            startY: p.y,
            endX,
            endY,
            duration: 0.2,
          });
        } catch {
          // ignore rapid wheel overlaps
        }
      }, 90);
    }
  },
  { passive: false }
);

function matchKey(e, ch) {
  const k = (e.key || "").toLowerCase();
  if (k === ch) return true;
  if (ch.length === 1 && ch >= "a" && ch <= "z") return e.code === `Key${ch.toUpperCase()}`;
  if (ch === "[") return e.code === "BracketLeft";
  if (ch === "\\") return e.code === "Backslash";
  if (ch === ",") return e.code === "Comma";
  return false;
}

// Track Option & Shift keys globally for Simulator.app pinch-zoom & pan indicators
window.addEventListener("keydown", (e) => {
  if (isAltKeyEvent(e)) {
    if (!isTextInputFocused(e) && !state.inspectorOpen && state.activeDevice?.state === "Booted") {
      pinchState.optionHeld = true;
      // Reset pinch center to screen middle on fresh Option press (matches Simulator.app)
      if (!pointerState) {
        pinchState.anchor = { rx: 0.5, ry: 0.5 };
      }
      renderTouchIndicators();
    }
  } else if (isShiftKeyEvent(e)) {
    pinchState.shiftHeld = true;
  } else if (!e.altKey && pinchState.optionHeld) {
    pinchState.optionHeld = false;
    renderTouchIndicators();
  }

  // Native Simulator.app & panel shortcuts (active unless typing inside an <input> / <select>)
  const inTextField = isTextInputFocused(e);
  if (!inTextField && state.inspectorOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      setActiveDrawer(null);
      return;
    }
    if (
      !e.defaultPrevented &&
      !e.target?.closest?.("#inspTreeList") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      if (e.key === "ArrowUp" && state.selectedElement?.parentIndex != null) {
        e.preventDefault();
        els.inspParentBtn.click();
        return;
      }
      if (e.key === "ArrowDown" && state.selectedElement && getDirectChildren(state.selectedElement).length > 0) {
        e.preventDefault();
        els.inspChildBtn.click();
        return;
      }
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && state.selectedElement) {
        const siblings = state.inspectorElements.filter(
          (cand) => cand.parentIndex === state.selectedElement.parentIndex
        );
        if (siblings.length > 1) {
          e.preventDefault();
          const curIdx = siblings.indexOf(state.selectedElement);
          const nextIdx =
            e.key === "ArrowRight"
              ? (curIdx + 1) % siblings.length
              : (curIdx - 1 + siblings.length) % siblings.length;
          selectInspectorElement(siblings[nextIdx]);
          return;
        }
      }
    }
  }

  const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
  if (!inTextField && mod) {
    // Workspace / drawer actions (always available even while simulator is shutdown)
    if (!e.shiftKey) {
      if (matchKey(e, ",")) { e.preventDefault(); setActiveDrawer("settings"); return; }
      if (matchKey(e, "\\")) { e.preventDefault(); toggleRailExpanded(); return; }
    } else {
      if (matchKey(e, "p")) { e.preventDefault(); setActiveDrawer("apps"); return; }
      if (matchKey(e, "l")) { e.preventDefault(); setActiveDrawer("logs"); return; }
      if (matchKey(e, "n")) { e.preventDefault(); setActiveDrawer("network"); return; }
      if (matchKey(e, "o")) { e.preventDefault(); setActiveDrawer("profiler"); return; }
      if (matchKey(e, "y")) { e.preventDefault(); setActiveDrawer("data"); return; }
    }

    // Booted simulator device & tool actions
    if (state.activeDevice?.state === "Booted") {
      if (!e.shiftKey) {
        if (matchKey(e, "l")) {
          e.preventDefault();
          sendInstantButton("lock").catch((err) => showToast(err.message));
          return;
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          performRotate(e.key === "ArrowLeft" ? "left" : "right");
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          sendInstantButton("volume-up", 70).catch((err) => showToast(err.message, 2500));
          return;
        }
        if (e.key === "ArrowDown") {
          e.preventDefault();
          sendInstantButton("volume-down", 70).catch((err) => showToast(err.message, 2500));
          return;
        }
        if (matchKey(e, "i")) {
          e.preventDefault();
          els.btnInspector.click();
          return;
        }
        if (matchKey(e, "s")) {
          e.preventDefault();
          els.btnShot.click();
          return;
        }
      } else {
        if (matchKey(e, "c")) {
          e.preventDefault();
          els.btnInspector.click();
          return;
        }
        if (matchKey(e, "h")) {
          e.preventDefault();
          sendInstantButton("home").catch((err) => showToast(err.message));
          return;
        }
        if (matchKey(e, "a")) {
          e.preventDefault();
          els.btnTheme.click();
          return;
        }
        if (matchKey(e, "m")) {
          e.preventDefault();
          els.btnMute.click();
          return;
        }
        if (matchKey(e, "b")) {
          e.preventDefault();
          els.btnStatusBar.click();
          return;
        }
        if (matchKey(e, "k") && !els.btnAttachCtx.classList.contains("hidden")) {
          e.preventDefault();
          els.btnAttachCtx.click();
          return;
        }
      }
    }
  }
});

window.addEventListener("keyup", (e) => {
  const hidCode = DOM_CODE_TO_HID[e.code];
  if (hidCode !== undefined && pressedHidKeys.has(hidCode)) {
    pressedHidKeys.delete(hidCode);
    sendLiveKey(0, hidCode);
  }
  if (isAltKeyEvent(e) || (!e.altKey && pinchState.optionHeld)) {
    pinchState.optionHeld = false;
    if (pointerState?.mode === "touch2") {
      endPointerTouch();
    } else {
      renderTouchIndicators();
    }
  } else if (isShiftKeyEvent(e) || (!e.shiftKey && pinchState.shiftHeld)) {
    pinchState.shiftHeld = false;
  }
});

function resetAllInputAndTouchState() {
  pinchState.optionHeld = false;
  pinchState.shiftHeld = false;
  pinchState.pointerOver = false;
  releaseAllLiveKeys();
  if (pointerState) endPointerTouch();
  endWheelTouch();
  endTrackpadPinch();
  renderTouchIndicators();
}

window.addEventListener("blur", resetAllInputAndTouchState);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) resetAllInputAndTouchState();
});
window.addEventListener("mouseout", (e) => {
  if (!e.relatedTarget && !pointerState) {
    pinchState.pointerOver = false;
    pinchState.optionHeld = false;
    pinchState.shiftHeld = false;
    renderTouchIndicators();
  }
});

els.deviceShell.addEventListener("focus", () => els.deviceShell.classList.add("kbd-active"));
els.deviceShell.addEventListener("blur", () => {
  els.deviceShell.classList.remove("kbd-active");
  releaseAllLiveKeys();
});

// Direct Cmd+V paste onto simulator screen (great for URLs & Vietnamese Unicode text!)
els.deviceShell.addEventListener("paste", async (e) => {
  if (!state.activeDevice || state.activeDevice.state !== "Booted") return;
  const text = e.clipboardData?.getData("text/plain");
  if (!text) return;
  e.preventDefault();
  try {
    await interact("clipboard", { text });
    if (!sendLiveKeyCombo(25, [227])) {
      await interact("key", { keycode: 25, modifiers: [227] });
    }
    showToast("Pasted into simulator", 1500);
  } catch (err) {
    showToast(err.message, 2600);
  }
});

els.deviceShell.addEventListener("keydown", (e) => {
  if (!state.activeDevice || state.activeDevice.state !== "Booted" || state.inspectorOpen) return;
  if (e.isComposing || e.key === "Process" || e.key === "Dead") return;

  // Native iOS text-editing shortcuts on focused simulator screen (⌘A / ⌘C / ⌘X / ⌘Z)
  if (e.metaKey && !e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase();
    const cmdCodes = { a: 4, c: 6, x: 27, z: 29 };
    if (cmdCodes[k] !== undefined) {
      e.preventDefault();
      const mods = e.shiftKey ? [227, 225] : [227];
      if (!sendLiveKeyCombo(cmdCodes[k], mods)) {
        interact("key", { keycode: cmdCodes[k], modifiers: mods }).catch((err) => showToast(err.message));
      }
    }
    return;
  }

  // Non-ASCII Unicode characters (e.g. Vietnamese IME like EVKey/OpenKey) -> clipboard paste
  if (e.key.length === 1 && /[^\x00-\x7f]/.test(e.key) && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    interact("type", { text: e.key }).catch((err) => showToast(err.message));
    return;
  }

  // Zero-latency Simulator.app-native raw USB HID keyDown/keyUp over 4-byte binary WS frame
  const hidCode = DOM_CODE_TO_HID[e.code];
  if (hidCode !== undefined && canLiveTouch()) {
    e.preventDefault();
    const isModifier = hidCode >= 224 && hidCode <= 231;

    // Keep iOS Shift state aligned even if Shift was pressed before focusing the simulator screen
    if (!isModifier) {
      const shiftDown = pressedHidKeys.has(225) || pressedHidKeys.has(229);
      if (e.shiftKey && !shiftDown) {
        pressedHidKeys.add(225);
        sendLiveKey(1, 225);
      } else if (!e.shiftKey && shiftDown) {
        if (pressedHidKeys.delete(225)) sendLiveKey(0, 225);
        if (pressedHidKeys.delete(229)) sendLiveKey(0, 229);
      }
    }

    // Deduplicate OS repeat (matches Apple SimKeyStateTracking): iOS repeats held keys natively with zero queue buildup!
    if (e.repeat && pressedHidKeys.has(hidCode)) {
      return;
    }

    if (!pressedHidKeys.has(hidCode)) {
      pressedHidKeys.add(hidCode);
      sendLiveKey(1, hidCode);
    }
    return;
  }

  // Fallback path when native WS stream is unavailable (JPEG mode)
  const specialMap = {
    Enter: "return",
    Backspace: "backspace",
    Delete: "forwarddelete",
    Escape: "escape",
    Tab: "tab",
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
  };

  if (specialMap[e.key]) {
    e.preventDefault();
    interact("key", { key: specialMap[e.key] }).catch((err) => showToast(err.message));
    return;
  }

  if (e.key.length === 1 && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    interact("type", { text: e.key }).catch((err) => showToast(err.message));
  }
});

// =============================================================================
// Accessibility UI Inspector & 1-Click Attach-to-Chat
// =============================================================================
function shortRole(role) {
  return String(role || "Element").replace(/^AX/, "");
}

function truncateText(str, max = 34) {
  const clean = String(str || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function elementDisplayName(el) {
  if (!el) return "Element";
  if (el.label) return truncateText(el.label, 42);
  if (el.id) return `#${truncateText(el.id, 38)}`;
  if (el.value) return truncateText(el.value, 42);
  if (Array.isArray(el.childTexts) && el.childTexts.length > 0) {
    return truncateText(el.childTexts.slice(0, 2).join(" · "), 42);
  }
  return el.roleDescription || shortRole(el.role);
}

function elementKey(el) {
  if (!el || !el.frame) return "";
  return `${el.role || ""}|${el.id || ""}|${el.label || ""}|${el.value || ""}|${el.frame.x},${el.frame.y},${el.frame.width},${el.frame.height}`;
}

function findAttachedIndex(el) {
  const key = elementKey(el);
  if (!key) return -1;
  return state.attachedElements.findIndex((item) => item.key === key);
}

function cropRectFromCanvas(rect) {
  if (!rect) return null;
  const w = state.display?.width || 402;
  const h = state.display?.height || 874;
  let srcEl = null;
  let srcW = 0;
  let srcH = 0;

  if (state.transportMode === "h264-ws" && els.liveCanvas.width > 0 && els.liveCanvas.height > 0) {
    srcEl = els.liveCanvas;
    srcW = els.liveCanvas.width;
    srcH = els.liveCanvas.height;
  } else if (!els.liveImg.classList.contains("hidden") && els.liveImg.naturalWidth > 0) {
    srcEl = els.liveImg;
    srcW = els.liveImg.naturalWidth;
    srcH = els.liveImg.naturalHeight;
  }
  if (!srcEl || !srcW || !srcH) return null;

  const padPt = 10;
  const x0 = clamp(rect.x - padPt, 0, w);
  const y0 = clamp(rect.y - padPt, 0, h);
  const x1 = clamp(rect.x + rect.width + padPt, 0, w);
  const y1 = clamp(rect.y + rect.height + padPt, 0, h);
  const cwPt = Math.max(4, x1 - x0);
  const chPt = Math.max(4, y1 - y0);

  const sx = Math.floor((x0 / w) * srcW);
  const sy = Math.floor((y0 / h) * srcH);
  const sw = Math.max(2, Math.min(srcW - sx, Math.ceil((cwPt / w) * srcW)));
  const sh = Math.max(2, Math.min(srcH - sy, Math.ceil((chPt / h) * srcH)));

  const maxDim = 720;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const outW = Math.max(2, Math.round(sw * scale));
  const outH = Math.max(2, Math.round(sh * scale));

  try {
    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    const ctx = c.getContext("2d");
    ctx.drawImage(srcEl, sx, sy, sw, sh, 0, 0, outW, outH);
    const dataUrl = c.toDataURL("image/png");
    return {
      dataUrl,
      base64: dataUrl.replace(/^data:image\/png;base64,/, ""),
      width: outW,
      height: outH,
    };
  } catch {
    return null;
  }
}

function captureComponentCrop(el) {
  return el?.frame ? cropRectFromCanvas(el.frame) : null;
}

function buildComponentMarkdown(item, ordinal) {
  const el = item.el;
  const dev = state.activeDevice;
  const lines = [`### Attached iOS UI Component (#${ordinal})`];
  if (dev) {
    lines.push(
      `- **Device**: ${dev.name} (${dev.runtime}, UDID: \`${dev.udid}\`, screen ${state.display?.width}×${state.display?.height}pt)`
    );
  }
  const appBits = [item.appName, item.screenTitle].filter(Boolean);
  if (appBits.length > 0) {
    lines.push(`- **App / Screen**: ${appBits.join(" · ")}`);
  }
  const roleParts = [`\`${el.role || "Element"}\``];
  if (el.subrole) roleParts.push(`subrole: \`${el.subrole}\``);
  if (el.roleDescription) roleParts.push(`"${el.roleDescription}"`);
  lines.push(`- **Element**: ${roleParts.join(" · ")}`);
  if (el.label) lines.push(`- **Label**: \`${el.label}\``);
  if (el.id) lines.push(`- **Accessibility ID**: \`${el.id}\``);
  if (el.value !== undefined && el.value !== null && el.value !== el.label) {
    lines.push(`- **Value**: \`${el.value}\``);
  }
  if (el.help) lines.push(`- **Help / Hint**: ${el.help}`);
  if (Array.isArray(el.traits) && el.traits.length > 0) {
    lines.push(`- **Traits**: ${el.traits.map((t) => `\`${t}\``).join(", ")}`);
  }
  if (Array.isArray(el.customActions) && el.customActions.length > 0) {
    lines.push(`- **Custom Actions**: ${el.customActions.join(", ")}`);
  }
  lines.push(`- **Enabled**: ${el.enabled !== false ? "true" : "false"}`);
  lines.push(
    `- **Frame (logical pt)**: \`x=${el.frame.x}, y=${el.frame.y}, width=${el.frame.width}, height=${el.frame.height}\` (center: \`${el.cx}, ${el.cy}\`)`
  );
  const pathParts = getElementBreadcrumbPath(el);
  if (pathParts.length > 0) {
    lines.push(`- **Hierarchy**: \`${pathParts.join(" › ")}\``);
  }
  if (Array.isArray(el.childTexts) && el.childTexts.length > 0) {
    lines.push(`- **Visible Child Texts**: ${el.childTexts.map((t) => `"${t}"`).join(", ")}`);
  }
  if (item.snapshotUri) {
    lines.push(
      `- **Cropped Screenshot Resource**: \`${item.snapshotUri}\` (read via MCP resource to visually inspect this component)`
    );
  }
  const tapHint = el.id
    ? `tap(id="${el.id}")`
    : el.label
    ? `tap(label="${el.label}")`
    : `tap(x=${el.cx}, y=${el.cy})`;
  lines.push(`- **Simulator Action Hint**: \`${tapHint}\` or \`tap(x=${el.cx}, y=${el.cy})\``);
  return lines.join("\n");
}

async function copyTextToClipboard(text) {
  const str = typeof text === "string" ? text : String(text ?? "");
  // 1. Host-side native clipboard via MCP server (pbcopy on macOS).
  //    Immune to Antigravity's sandboxed MCP App iframe Permissions-Policy restrictions.
  try {
    const res = await callServer("app_network", { action: "copy_clipboard", text: str });
    if (res?.ok) return true;
  } catch {
    // Fall through to browser clipboard APIs (e.g. standalone browser / test preview)
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = str;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    ta.style.top = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return Boolean(ok);
  } catch {
    return false;
  }
}

let visualReview = null;

function getRecentIosErrors() {
  const logs = [];
  const rawLogs = typeof iosLogState !== "undefined" && Array.isArray(iosLogState.entries) ? iosLogState.entries : [];
  for (let i = rawLogs.length - 1; i >= 0 && logs.length < 6; i--) {
    const entry = rawLogs[i];
    if (!entry) continue;
    if (iosLogState.hideNoise && entry.isNoise) continue;
    if (entry.level === "E" || entry.level === "F") {
      const msg = String(entry.msg || entry.raw || "").replace(/\s+/g, " ").trim().slice(0, 180);
      if (!msg) continue;
      logs.unshift(`[${entry.level}] ${entry.proc ? `${entry.proc}: ` : ""}${msg}`);
    }
  }
  const network = [];
  const rawNet = typeof iosNetState !== "undefined" && Array.isArray(iosNetState.entries) ? iosNetState.entries : [];
  for (let i = rawNet.length - 1; i >= 0 && network.length < 5; i--) {
    const req = rawNet[i];
    if (!req) continue;
    const isErr = Boolean(req.error) || (typeof req.status === "number" && req.status >= 400);
    if (!isErr) continue;
    network.unshift({
      method: req.method || "GET",
      status: req.status || "ERR",
      url: req.url || req.path || "",
      error: req.error || "",
    });
  }
  return { logs, network };
}

async function syncAttachedToChat() {
  const canCtx = Boolean(state.capabilities?.updateModelContext);
  if (!canCtx) return { supported: false };

  const reviewBlocks = visualReview ? visualReview.buildChatBlocks() : [];
  const pinCount = visualReview?.getPins().length || 0;

  if (state.attachedElements.length === 0 && reviewBlocks.length === 0) {
    await app.updateModelContext({ content: [] });
    return { supported: true, count: 0 };
  }

  const totalBlocks = state.attachedElements.reduce(
    (sum, item) => sum + 1 + (item.snapshotUri ? 1 : 0),
    0
  );
  const groupLabel =
    state.attachedElements.length === 1
      ? state.attachedElements[0].pillLabel
      : `iOS UI (${state.attachedElements.length} components)`;

  const content = [];
  state.attachedElements.forEach((item, idx) => {
    const markdown = buildComponentMarkdown(item, idx + 1);
    const uiMeta = {
      label: item.pillLabel,
      description: item.pillDesc,
      ...(totalBlocks >= 2 ? { group: { label: groupLabel } } : {}),
    };
    content.push({
      type: "text",
      text: markdown,
      _meta: { "com.google.antigravity/ui": uiMeta },
    });

    if (item.snapshotUri) {
      content.push({
        type: "resource_link",
        uri: item.snapshotUri,
        name: `ios-component-${item.snapshotId || idx + 1}.png`,
        title: `Preview: ${item.pillLabel}`,
        description: `Cropped PNG screenshot of ${item.pillLabel}`,
        mimeType: "image/png",
        _meta: {
          "com.google.antigravity/ui": {
            label: `Preview: ${item.pillLabel}`,
            ...(totalBlocks >= 2 ? { group: { label: groupLabel } } : {}),
          },
        },
      });
    }
  });

  content.push(...reviewBlocks);
  await app.updateModelContext({ content });
  return { supported: true, count: state.attachedElements.length + pinCount };
}

function updateDockVisibility() {
  const pinCount = visualReview?.getPins().length || 0;
  const count = state.attachedElements.length + pinCount;
  const showBar = state.inspectorOpen && state.activeDrawer !== "inspector";
  const showTray = state.attachedElements.length > 0;
  els.inspectorBar.classList.toggle("hidden", !showBar);
  els.attachedTray.classList.toggle("hidden", !showTray);
  els.inspectorDock.classList.toggle("hidden", !showBar && !showTray);
  els.inspectCountBadge.textContent = String(count);
  els.inspectCountBadge.classList.toggle("hidden", count === 0);
}

function renderAttachedTray() {
  els.attachedList.innerHTML = "";
  const canCtx = Boolean(state.capabilities?.updateModelContext);
  const trayLabel = els.attachedTray.querySelector(".attached-tray-label");
  if (trayLabel) {
    trayLabel.textContent = canCtx ? "Chat" : "Picked";
  }

  state.attachedElements.forEach((item, idx) => {
    const chip = document.createElement("div");
    chip.className = "attached-chip";
    chip.dataset.tip = `${item.pillLabel} — ${item.pillDesc}`;

    const num = document.createElement("span");
    num.className = "attached-chip-num";
    num.textContent = String(idx + 1);
    chip.appendChild(num);

    if (item.thumbDataUrl) {
      const img = document.createElement("img");
      img.className = "attached-chip-thumb";
      img.src = item.thumbDataUrl;
      img.alt = "";
      chip.appendChild(img);
    }

    const txt = document.createElement("span");
    txt.className = "attached-chip-text";
    txt.textContent = `${shortRole(item.el.role)} · ${elementDisplayName(item.el)}`;
    chip.appendChild(txt);

    const removeBtn = document.createElement("button");
    removeBtn.className = "attached-chip-x";
    removeBtn.type = "button";
    removeBtn.dataset.tip = "Remove from chat";
    removeBtn.setAttribute("aria-label", "Remove component");
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      detachElementAt(idx);
    });
    chip.appendChild(removeBtn);

    chip.addEventListener("click", () => {
      const match = state.inspectorElements.find((candidate) => elementKey(candidate) === item.key);
      if (match) {
        selectInspectorElement(match);
      } else if (!canCtx) {
        copyTextToClipboard(buildComponentMarkdown(item, idx + 1)).then((ok) => {
          if (ok) showToast("Copied component context to clipboard", 1800);
        });
      }
    });

    els.attachedList.appendChild(chip);
  });

  updateDockVisibility();
  fitViewport();
}

async function attachElement(el) {
  if (!el) return;
  const existingIdx = findAttachedIndex(el);
  if (existingIdx !== -1) return;

  const roleName = shortRole(el.role);
  const displayName = elementDisplayName(el);
  const pillLabel =
    displayName === roleName
      ? `iOS ${roleName}`
      : `iOS ${roleName}: ${el.label ? `"${truncateText(el.label, 28)}"` : truncateText(displayName, 28)}`;
  const appPrefix = state.inspectorMeta.appName ? `${state.inspectorMeta.appName} · ` : "";
  const pillDesc = `${appPrefix}${el.frame.width}×${el.frame.height}pt @ (${el.cx}, ${el.cy})`;

  // Capture crisp component crop from live canvas/img & register as MCP resource (best-effort)
  const crop = captureComponentCrop(el);
  let snapshotId = null;
  let snapshotUri = null;
  if (crop && crop.base64) {
    try {
      const saved = await callServer("app_save_component_snapshot", {
        base64: crop.base64,
        mimeType: "image/png",
        label: pillLabel,
      });
      if (saved?.uri) {
        snapshotId = saved.id;
        snapshotUri = saved.uri;
      }
    } catch {
      // Non-fatal: still attach rich structured metadata text
    }
  }

  const item = {
    key: elementKey(el),
    el,
    appName: state.inspectorMeta.appName,
    screenTitle: state.inspectorMeta.screenTitle,
    snapshotId,
    snapshotUri,
    thumbDataUrl: crop?.dataUrl || null,
    pillLabel,
    pillDesc,
  };

  state.attachedElements.push(item);
  renderAttachedTray();
  renderInspectorBoxes();
  updateInspectorBar(state.hoveredElement || state.selectedElement);
  inspectorTree.syncAttached();
  visualReview?.renderFloatingPill();

  const canCtx = Boolean(state.capabilities?.updateModelContext);
  if (canCtx) {
    try {
      await syncAttachedToChat();
      showToast(`Attached #${state.attachedElements.length} · ${pillLabel} to chat`, 2000);
    } catch (err) {
      showToast(`Attach failed: ${err.message}`, 3000);
    }
  } else {
    const md = state.attachedElements.map((it, i) => buildComponentMarkdown(it, i + 1)).join("\n\n");
    const copied = await copyTextToClipboard(md);
    showToast(
      copied
        ? "Copied component — open iOS Simulator in the chat side pane to attach pills directly"
        : "Open iOS Simulator in the chat side pane to attach directly to chat",
      3200
    );
  }
}

async function detachElementAt(idx) {
  if (idx < 0 || idx >= state.attachedElements.length) return;
  const [removed] = state.attachedElements.splice(idx, 1);
  renderAttachedTray();
  renderInspectorBoxes();
  updateInspectorBar(state.hoveredElement || state.selectedElement);
  inspectorTree.syncAttached();
  visualReview?.renderFloatingPill();

  if (state.capabilities?.updateModelContext) {
    try {
      await syncAttachedToChat();
      showToast(`Removed ${removed.pillLabel} from chat`, 1600);
    } catch (err) {
      showToast(err.message, 2500);
    }
  }
}

async function clearAttachedElements(silent = false) {
  if (state.attachedElements.length === 0) return;
  state.attachedElements = [];
  renderAttachedTray();
  if (state.inspectorOpen) {
    renderInspectorBoxes();
    updateInspectorBar(state.hoveredElement || state.selectedElement);
  }
  inspectorTree.syncAttached();
  visualReview?.renderFloatingPill();
  if (state.capabilities?.updateModelContext) {
    try {
      await syncAttachedToChat();
      if (!silent) showToast("Cleared attached components from chat", 1600);
    } catch (err) {
      if (!silent) showToast(err.message, 2500);
    }
  }
}

const inspectorHit = {
  sortedIndex: [], // pre-sorted spatial hit-test records (area ASC, depth DESC)
  byIndex: new Map(), // el.index -> el
  childrenByParent: new Map(), // parentIndex -> el[]
  hoverBox: null,
  selectedBox: null,
  attachedWrap: null,
  hits: [],
  stackIdx: 0,
  hitsSig: "",
  lastWheelMs: 0,
  moveRaf: 0,
  pendingMoveEv: null,
  frameRect: null,
};

function getCachedScreenFrameRect() {
  if (!inspectorHit.frameRect && els.screenFrame) {
    inspectorHit.frameRect = els.screenFrame.getBoundingClientRect();
  }
  return inspectorHit.frameRect || { left: 0, top: 0, width: 0, height: 0 };
}

function invalidateScreenFrameRect() {
  inspectorHit.frameRect = null;
}

if (els.screenFrame && typeof ResizeObserver !== "undefined") {
  const inspFrameRO = new ResizeObserver(() => invalidateScreenFrameRect());
  inspFrameRO.observe(els.screenFrame);
}
window.addEventListener("resize", invalidateScreenFrameRect, { passive: true });

function rebuildInspectorSpatialIndex(elements) {
  const list = Array.isArray(elements) ? elements : [];
  inspectorHit.byIndex.clear();
  inspectorHit.childrenByParent.clear();
  const records = [];

  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (!el) continue;
    inspectorHit.byIndex.set(el.index, el);
    if (el.parentIndex !== null && el.parentIndex !== undefined) {
      let kids = inspectorHit.childrenByParent.get(el.parentIndex);
      if (!kids) {
        kids = [];
        inspectorHit.childrenByParent.set(el.parentIndex, kids);
      }
      kids.push(el);
    }
    const f = el.frame;
    if (!f || f.width <= 0 || f.height <= 0) continue;
    records.push({
      el,
      x1: f.x,
      y1: f.y,
      x2: f.x + f.width,
      y2: f.y + f.height,
      area: f.width * f.height,
      depth: el.depth || 0,
      hasInfo: Boolean(el.label || el.id || el.value),
      isGroup: /^AX?Group$/i.test(el.role || ""),
    });
  }

  // Pre-sort once on data load so pointermove never allocates or sorts!
  records.sort((a, b) => {
    const areaDiff = a.area - b.area;
    if (Math.abs(areaDiff) > 16) return areaDiff;
    const depthDiff = b.depth - a.depth;
    if (depthDiff !== 0) return depthDiff;
    if (a.hasInfo !== b.hasInfo) return a.hasInfo ? -1 : 1;
    if (a.isGroup !== b.isGroup) return a.isGroup ? 1 : -1;
    return a.area - b.area;
  });

  inspectorHit.sortedIndex = records;
}

function getElementBreadcrumbPath(el) {
  if (!el) return [];
  if (Array.isArray(el.path) && el.path.length > 0) return el.path;
  const crumbs = [];
  let cur = el;
  let guard = 0;
  while (cur && guard++ < 32) {
    const role = shortRole(cur.role);
    const idStr = cur.id ? String(cur.id).split("?")[0] : "";
    let crumb = role;
    if (idStr) {
      crumb = `${role}#${idStr.length > 26 ? `${idStr.slice(0, 23)}…` : idStr}`;
    } else if (cur.label) {
      const clean = String(cur.label).replace(/\s+/g, " ").trim();
      crumb = `${role} "${clean.length > 24 ? `${clean.slice(0, 21)}…` : clean}"`;
    }
    crumbs.unshift(crumb);
    if (cur.parentIndex === null || cur.parentIndex === undefined) break;
    cur = inspectorHit.byIndex.get(cur.parentIndex) || null;
  }
  return crumbs.length > 5 ? crumbs.slice(crumbs.length - 5) : crumbs;
}

function getDirectChildren(el) {
  if (!el) return [];
  return inspectorHit.childrenByParent.get(el.index) || [];
}

function hitTestElements(lx, ly) {
  const tol = 1.5;
  const strictHits = [];
  const looseHits = [];
  const records = inspectorHit.sortedIndex;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (lx >= r.x1 && lx <= r.x2 && ly >= r.y1 && ly <= r.y2) {
      strictHits.push(r.el);
    } else if (lx >= r.x1 - tol && lx <= r.x2 + tol && ly >= r.y1 - tol && ly <= r.y2 + tol) {
      looseHits.push(r.el);
    }
  }
  if (looseHits.length === 0) return strictHits;
  if (strictHits.length === 0) return looseHits;
  return strictHits.concat(looseHits);
}

function ensureOverlayPools() {
  if (!inspectorHit.attachedWrap || inspectorHit.attachedWrap.parentElement !== els.inspectorLayer) {
    const attachedWrap = document.createElement("div");
    attachedWrap.className = "ax-attached-wrap";
    const selectedBox = document.createElement("div");
    selectedBox.className = "ax-box selected hidden";
    const hoverBox = document.createElement("div");
    hoverBox.className = "ax-box hovered hidden";
    const anchor = els.inspectorLayer.firstChild;
    els.inspectorLayer.insertBefore(attachedWrap, anchor);
    els.inspectorLayer.insertBefore(selectedBox, anchor);
    els.inspectorLayer.insertBefore(hoverBox, anchor);
    inspectorHit.attachedWrap = attachedWrap;
    inspectorHit.selectedBox = selectedBox;
    inspectorHit.hoverBox = hoverBox;
  }
}

function positionPooledBox(boxEl, el) {
  if (!boxEl) return;
  if (!el || !el.frame || !state.inspectorOpen) {
    boxEl.classList.add("hidden");
    return;
  }
  const w = state.display?.width || 402;
  const h = state.display?.height || 874;
  boxEl.style.left = `${(el.frame.x / w) * 100}%`;
  boxEl.style.top = `${(el.frame.y / h) * 100}%`;
  boxEl.style.width = `${(el.frame.width / w) * 100}%`;
  boxEl.style.height = `${(el.frame.height / h) * 100}%`;
  boxEl.classList.remove("hidden");
}

let inspectorLoadSeq = 0;

const inspectorTree = createInspectorTreeController({
  platform: "ios",
  els: {
    countBadge: els.inspCountBadge,
    modeSeg: els.inspModeSeg,
    treeMeta: els.inspTreeMeta,
    searchInput: els.inspSearchInput,
    searchClear: els.btnInspSearchClear,
    btnExpandToggle: els.btnInspExpandToggle,
    btnRefresh: els.btnInspRefresh,
    treeList: els.inspTreeList,
    splitContainer: els.inspSplit,
    splitResizer: els.inspSplitResizer,
    propsPane: els.inspPropsPane,
  },
  onHoverNode: (el) => setHoveredElement(el, null, { fromTree: true }),
  onSelectNode: (el) => selectInspectorElement(el, { fromTree: true }),
  onTapNode: async (el) => {
    if (!el || state.activeDevice?.state !== "Booted") return;
    const b = getNodeBounds(el);
    try {
      await interact("tap", { x: b.cx, y: b.cy });
      showToast(`Tapped ${elementDisplayName(el)}`, 1400);
      setTimeout(() => {
        if (state.activeDrawer === "inspector" && state.activeDevice?.state === "Booted") {
          loadInspector({ silent: true });
        }
      }, 480);
    } catch (e) {
      showToast(e.message, 2800);
    }
  },
  onAttachNode: async (el) => {
    if (!el) return;
    const idx = findAttachedIndex(el);
    if (idx !== -1) {
      await detachElementAt(idx);
    } else {
      await attachElement(el);
    }
  },
  onCopyJson: async (el) => {
    if (!el) return;
    const ok = await copyTextToClipboard(JSON.stringify(el, null, 2));
    showToast(ok ? "Copied element JSON" : "Failed to copy element JSON", ok ? 1800 : 2600);
  },
  onCopyText: async (text, label) => {
    const ok = await copyTextToClipboard(String(text ?? ""));
    showToast(ok ? `Copied ${label || "value"}` : "Copy failed", ok ? 1500 : 2400);
  },
  onRefresh: () => loadInspector(),
  onModeChange: (mode, activeElements) => {
    state.inspectorElements = activeElements;
    rebuildInspectorSpatialIndex(activeElements);
    inspectorHit.hits = [];
    inspectorHit.stackIdx = 0;
    inspectorHit.hitsSig = "";
    renderInspectorBoxes();
    showToast(`Inspector tree: ${mode === "full" ? "Full AXe" : "Smart"} (${activeElements.length} elements)`, 1500);
  },
  getAttachedIndex: (el) => findAttachedIndex(el),
});

function setHoveredElement(el, stackInfo = null, { fromTree = false } = {}) {
  state.hoveredElement = el || null;
  ensureOverlayPools();
  positionPooledBox(inspectorHit.hoverBox, state.hoveredElement);
  if (el) {
    updateInspectorBar(el);
    showInspectorTooltip(el, stackInfo);
  } else {
    updateInspectorBar(state.selectedElement);
    hideInspectorTooltip();
  }
  if (!fromTree) {
    inspectorTree.hoverExternalNode(el || null);
  }
  visualReview?.setHoveredNode(state.hoveredElement);
}

function selectInspectorElement(el, { fromTree = false } = {}) {
  state.selectedElement = el || null;
  state.hoveredElement = null;
  ensureOverlayPools();
  positionPooledBox(inspectorHit.hoverBox, null);
  positionPooledBox(inspectorHit.selectedBox, state.selectedElement);
  updateInspectorBar(state.selectedElement);
  if (state.selectedElement) {
    showInspectorTooltip(state.selectedElement);
  } else {
    hideInspectorTooltip();
  }
  if (!fromTree) {
    inspectorTree.selectExternalNode(state.selectedElement, { scrollTree: true });
  }
  visualReview?.setSelectedNode(state.selectedElement);
}

visualReview = createVisualReviewController({
  platform: "ios",
  overlayEl: els.inspectorLayer,
  screenFrameEl: els.screenFrame,
  trayMountEl: els.inspReviewTray,
  btnMeasureToggle: els.btnInspMeasure,
  btnRegionToggle: els.btnInspRegion,
  getDisplay: () => state.display,
  getDeviceContext: () => ({
    name: state.activeDevice?.name || "iOS Simulator",
    runtime: state.activeDevice?.runtime || "",
    theme: state.appearance === "light" ? "Light" : "Dark",
    appName: state.inspectorMeta?.appName || "",
    screenTitle: state.inspectorMeta?.screenTitle || "",
  }),
  getElements: () => state.inspectorElements,
  getSelectedNode: () => state.selectedElement,
  isInspectorOpen: () => state.inspectorOpen,
  isNodeAttached: (el) => findAttachedIndex(el) !== -1,
  getRecentErrors: () => getRecentIosErrors(),
  cropRectFromCanvas: (rect) => cropRectFromCanvas(rect),
  uploadSnapshot: async ({ base64, label }) =>
    callServer("app_save_component_snapshot", {
      base64,
      mimeType: "image/png",
      label,
    }),
  onAttachNode: async (el) => {
    const idx = findAttachedIndex(el);
    if (idx !== -1) await detachElementAt(idx);
    else await attachElement(el);
  },
  onTapNode: async (el) => {
    if (!el || state.activeDevice?.state !== "Booted") return;
    const b = getNodeBounds(el);
    try {
      await interact("tap", { x: b.cx, y: b.cy });
      showToast(`Tapped ${elementDisplayName(el)}`, 1400);
      setTimeout(() => {
        if (state.activeDrawer === "inspector" && state.activeDevice?.state === "Booted") {
          loadInspector({ silent: true });
        }
      }, 480);
    } catch (e) {
      showToast(e.message, 2800);
    }
  },
  onSelectNode: (el) => {
    state.selectedElement = el || null;
    ensureOverlayPools();
    positionPooledBox(inspectorHit.selectedBox, state.selectedElement);
    updateInspectorBar(state.selectedElement);
    inspectorTree.selectExternalNode(state.selectedElement, { scrollTree: true });
  },
  onClearSelection: () => {
    selectInspectorElement(null);
  },
  onPinsChanged: () => {
    updateDockVisibility();
    void syncAttachedToChat();
  },
  onSyncAllToChat: async (pins) => {
    if (!pins || pins.length === 0) return;
    if (state.capabilities?.updateModelContext) {
      await syncAttachedToChat();
      showToast(`Synced ${pins.length} review ${pins.length === 1 ? "pin" : "pins"} to chat`, 2000);
    } else {
      const md = buildReviewBatchMarkdown(pins, {
        platform: "ios",
        display: state.display,
        deviceContext: {
          name: state.activeDevice?.name || "iOS Simulator",
          runtime: state.activeDevice?.runtime || "",
          theme: state.appearance === "light" ? "Light" : "Dark",
          appName: state.inspectorMeta?.appName || "",
          screenTitle: state.inspectorMeta?.screenTitle || "",
        },
      });
      const ok = await copyTextToClipboard(md);
      showToast(ok ? `Copied ${pins.length} review pins to clipboard` : "Copy failed", 2400);
    }
  },
  onCopyText: async (text, label) => {
    const ok = await copyTextToClipboard(String(text ?? ""));
    showToast(ok ? `Copied ${label || "review"}` : "Copy failed", ok ? 1600 : 2400);
  },
  showToast,
  supportsLiveCss: false,
});

function hideInspectorTooltip() {
  els.inspTooltip.classList.add("hidden");
}

function showInspectorTooltip(el, stackInfo = null) {
  if (!el || !state.inspectorOpen) {
    hideInspectorTooltip();
    return;
  }
  const w = state.display?.width || 402;
  const h = state.display?.height || 874;
  const frameRect = getCachedScreenFrameRect();
  if (!frameRect.width || !frameRect.height) return;

  const attachedIdx = findAttachedIndex(el);
  const roleStr = shortRole(el.role);
  const nameStr = elementDisplayName(el);
  const hintText = attachedIdx !== -1 ? `✓ #${attachedIdx + 1}` : "+ Chat";

  els.inspTooltip.innerHTML = "";
  const rSpan = document.createElement("span");
  rSpan.className = "tt-role";
  rSpan.textContent = roleStr;
  els.inspTooltip.appendChild(rSpan);

  if (nameStr && nameStr !== roleStr) {
    const lSpan = document.createElement("span");
    lSpan.className = "tt-label";
    lSpan.textContent = el.label ? `"${truncateText(el.label, 22)}"` : truncateText(nameStr, 22);
    els.inspTooltip.appendChild(lSpan);
  }

  const sSpan = document.createElement("span");
  sSpan.className = "tt-size";
  sSpan.textContent =
    stackInfo && stackInfo.total > 1
      ? `${el.frame.width}×${el.frame.height} · ↕${stackInfo.pos}/${stackInfo.total}`
      : `${el.frame.width}×${el.frame.height}`;
  els.inspTooltip.appendChild(sSpan);

  const hSpan = document.createElement("span");
  hSpan.className = "tt-hint";
  hSpan.textContent = hintText;
  els.inspTooltip.appendChild(hSpan);

  els.inspTooltip.classList.remove("hidden");

  const tipW = els.inspTooltip.offsetWidth || 160;
  const tipH = els.inspTooltip.offsetHeight || 22;
  const boxLeft = (el.frame.x / w) * frameRect.width;
  const boxTop = (el.frame.y / h) * frameRect.height;
  const boxBottom = ((el.frame.y + el.frame.height) / h) * frameRect.height;

  let top = boxTop - tipH - 5;
  if (top < 6) {
    top = boxBottom + 5;
  }
  if (top + tipH > frameRect.height - 6) {
    top = Math.max(6, boxTop + 5);
  }
  const left = clamp(boxLeft, 6, Math.max(6, frameRect.width - tipW - 6));

  els.inspTooltip.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

async function loadInspector({ silent = false } = {}) {
  if (!state.activeDevice || state.activeDevice.state !== "Booted") return;
  const seq = ++inspectorLoadSeq;
  inspectorTree.setLoading(true);
  els.inspRole.textContent = "Inspect";
  els.inspLabel.textContent = "Scanning UI components…";
  els.inspMeta.textContent = "";
  els.inspPath.classList.add("hidden");
  hideInspectorTooltip();
  try {
    const res = await interact("describe_ui");
    if (seq !== inspectorLoadSeq) return;
    const payload = res.result || res;
    if (payload.display?.width && payload.display?.height) {
      const changed =
        state.display?.width !== payload.display.width ||
        state.display?.height !== payload.display.height;
      state.display = { ...state.display, ...payload.display };
      if (changed) fitViewport();
    }
    state.inspectorMeta = {
      appName: payload.appName || null,
      screenTitle: payload.screenTitle || null,
    };
    const smartList = payload.elements || [];
    const fullList = payload.fullElements || smartList;
    const activeElements = inspectorTree.setData({
      smartNodes: smartList,
      rawNodes: fullList,
      display: payload.display || state.display,
      appLabel: payload.appName || "",
      screenTitle: payload.screenTitle || "",
      inspectMeta: payload.inspectMeta || null,
    });
    state.inspectorElements = activeElements;
    rebuildInspectorSpatialIndex(activeElements);
    state.hoveredElement = null;
    inspectorHit.hits = [];
    inspectorHit.stackIdx = 0;
    inspectorHit.hitsSig = "";
    if (state.selectedElement) {
      const prevKey = elementKey(state.selectedElement);
      state.selectedElement =
        state.inspectorElements.find((candidate) => elementKey(candidate) === prevKey) || null;
      if (state.selectedElement) {
        inspectorTree.selectExternalNode(state.selectedElement, { scrollTree: false });
      }
      visualReview?.setSelectedNode(state.selectedElement);
    }
    renderInspectorBoxes();
    updateInspectorBar(state.selectedElement);
    if (!silent) {
      const modeLbl = inspectorTree.getMode() === "smart" ? "smart" : "total";
      const msTxt = typeof payload.inspectMeta?.elapsedMs === "number" ? ` · ${payload.inspectMeta.elapsedMs}ms` : "";
      showToast(`Inspected ${activeElements.length} ${modeLbl} elements (${fullList.length} raw${msTxt})`, 1600);
    }
  } catch (err) {
    if (seq !== inspectorLoadSeq) return;
    inspectorTree.setError(err.message || "Failed to inspect iOS UI hierarchy");
    showToast(err.message, 3200);
  }
}

function renderInspectorBoxes() {
  ensureOverlayPools();
  const w = state.display?.width || 402;
  const h = state.display?.height || 874;

  // Render ONLY attached component boxes (0-N small count) + 2 pooled hover/selected boxes,
  // instead of mounting 1,000-3,000 .ax-box DOM nodes over the live video canvas!
  const frag = document.createDocumentFragment();
  for (let i = 0; i < state.attachedElements.length; i++) {
    const item = state.attachedElements[i];
    const el = item?.el || item?.element;
    if (!el?.frame) continue;
    const box = document.createElement("div");
    box.className = "ax-box attached";
    const badge = document.createElement("span");
    badge.className = "ax-num";
    badge.textContent = String(i + 1);
    box.appendChild(badge);
    box.style.left = `${(el.frame.x / w) * 100}%`;
    box.style.top = `${(el.frame.y / h) * 100}%`;
    box.style.width = `${(el.frame.width / w) * 100}%`;
    box.style.height = `${(el.frame.height / h) * 100}%`;
    frag.appendChild(box);
  }
  inspectorHit.attachedWrap.innerHTML = "";
  inspectorHit.attachedWrap.appendChild(frag);

  positionPooledBox(inspectorHit.selectedBox, state.selectedElement);
  positionPooledBox(inspectorHit.hoverBox, state.hoveredElement);
}

function updateInspectorBar(el) {
  if (!el) {
    els.inspRole.textContent = state.inspectorMeta.appName
      ? truncateText(state.inspectorMeta.appName, 16)
      : "Inspect";
    const count = state.inspectorElements.length;
    els.inspLabel.textContent =
      count > 0
        ? `${count} components · click to attach · scroll to switch layer`
        : "Click any component to attach to chat";
    els.inspMeta.textContent = "";
    els.inspPath.classList.add("hidden");
    els.inspParentBtn.classList.add("hidden");
    els.inspChildBtn.classList.add("hidden");
    els.inspTapBtn.classList.add("hidden");
    els.inspAttachBtn.classList.add("hidden");
    return;
  }

  els.inspRole.textContent = shortRole(el.role);
  const parts = [];
  if (el.label) parts.push(`"${el.label}"`);
  if (el.id) parts.push(`#${el.id}`);
  if (el.value && el.value !== el.label) parts.push(`=${el.value}`);
  if (parts.length === 0 && Array.isArray(el.childTexts) && el.childTexts.length > 0) {
    parts.push(el.childTexts.slice(0, 3).join(" · "));
  }
  els.inspLabel.textContent = parts.join(" ") || el.roleDescription || "Unnamed component";
  els.inspMeta.textContent = `${el.frame.width}×${el.frame.height} (${el.cx}, ${el.cy})`;

  const crumbs = getElementBreadcrumbPath(el);
  if (crumbs.length > 1) {
    els.inspPath.textContent = crumbs.join(" › ");
    els.inspPath.classList.remove("hidden");
  } else {
    els.inspPath.classList.add("hidden");
  }

  const hasParent =
    el.parentIndex !== null &&
    el.parentIndex !== undefined &&
    inspectorHit.byIndex.has(el.parentIndex);
  const hasChild = getDirectChildren(el).length > 0;
  els.inspParentBtn.classList.toggle("hidden", !hasParent);
  els.inspChildBtn.classList.toggle("hidden", !hasChild);
  els.inspTapBtn.classList.remove("hidden");

  const canCtx = Boolean(state.capabilities?.updateModelContext);
  const attachedIdx = findAttachedIndex(el);
  els.inspAttachBtn.classList.remove("hidden");
  if (canCtx) {
    if (attachedIdx !== -1) {
      els.inspAttachBtn.textContent = `✓ #${attachedIdx + 1}`;
      els.inspAttachBtn.dataset.tip = "Click to remove this component from chat";
      els.inspAttachBtn.classList.remove("accent");
      els.inspAttachBtn.classList.add("attached-btn");
    } else {
      els.inspAttachBtn.textContent = "+ Chat";
      els.inspAttachBtn.dataset.tip = "Attach this component to chat";
      els.inspAttachBtn.classList.add("accent");
      els.inspAttachBtn.classList.remove("attached-btn");
    }
  } else {
    els.inspAttachBtn.textContent = "Copy";
    els.inspAttachBtn.dataset.tip = "Copy component context for chat (side pane supports direct pills)";
    els.inspAttachBtn.classList.add("accent");
    els.inspAttachBtn.classList.remove("attached-btn");
  }
}

// =============================================================================
// Button & Control Event Handlers
// =============================================================================
els.devicePickerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setDeviceMenuOpen(!deviceMenuState.open);
});

els.deviceSearchInput.addEventListener("input", () => {
  deviceMenuState.focusedIdx = -1;
  renderDeviceMenuList();
});

els.deviceSearchInput.addEventListener("keydown", (e) => {
  const opts = [...els.deviceMenuList.querySelectorAll(".device-option")];
  if (e.key === "Escape") {
    e.preventDefault();
    setDeviceMenuOpen(false);
    els.devicePickerBtn.focus();
    return;
  }
  if (opts.length === 0) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    deviceMenuState.focusedIdx =
      deviceMenuState.focusedIdx < 0
        ? step > 0
          ? 0
          : opts.length - 1
        : (deviceMenuState.focusedIdx + step + opts.length) % opts.length;
    opts.forEach((o, i) => o.classList.toggle("focused", i === deviceMenuState.focusedIdx));
    opts[deviceMenuState.focusedIdx]?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    e.preventDefault();
    const target = opts[Math.max(0, deviceMenuState.focusedIdx)];
    if (target?.dataset.udid) selectDeviceByUdid(target.dataset.udid);
  }
});

document.addEventListener("pointerdown", (e) => {
  if (!deviceMenuState.open) return;
  if (els.devicePicker.contains(e.target)) return;
  setDeviceMenuOpen(false);
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && deviceMenuState.open) {
    setDeviceMenuOpen(false);
    els.devicePickerBtn.focus();
  }
});

window.addEventListener("resize", () => {
  if (deviceMenuState.open) positionDeviceMenu();
});

els.refreshBtn.addEventListener("click", () => refreshState(state.activeDevice?.udid));

function setTargetFps(nextFps) {
  const fps = Number(nextFps) || 60;
  if (fps === state.targetFps) return;
  state.targetFps = fps;
  syncFpsSegment();
  if (wsState.socket && wsState.socket.readyState === WebSocket.OPEN) {
    resetMotionMetrics();
    updateStreamMetaLabel(null);
    wsState.socket.send(JSON.stringify({ type: "setFps", fps: state.targetFps }));
    showToast(`Max FPS: ${state.targetFps} FPS`, 1400);
  } else if (state.streaming && state.activeDevice?.state === "Booted") {
    startActiveStream();
  }
}

els.fpsSegment.addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn[data-fps]");
  if (!btn) return;
  setTargetFps(btn.dataset.fps);
});

els.fpsSegment.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const btns = [...els.fpsSegment.querySelectorAll(".seg-btn[data-fps]")];
  const idx = btns.findIndex((b) => b.dataset.fps === String(state.targetFps));
  if (idx === -1) return;
  e.preventDefault();
  const next = btns[(idx + (e.key === "ArrowRight" ? 1 : -1) + btns.length) % btns.length];
  next.focus();
  setTargetFps(next.dataset.fps);
});

els.streamToggleBtn.addEventListener("click", async () => {
  state.streaming = !state.streaming;
  if (!state.streaming) {
    stopAllStreams();
    await callServer("app_stop_stream", { udid: state.activeDevice?.udid }).catch(() => {});
  }
  renderState();
});

async function handleBoot() {
  if (!state.activeDevice || state.booting) return;
  state.booting = true;
  renderState();
  showToast(`Booting ${state.activeDevice.name}...`, 5000);
  try {
    await interact("boot");
    state.booting = false;
    state.streaming = true;
    await refreshState(state.activeDevice.udid);
    showToast(`${state.activeDevice.name} booted`);
  } catch (err) {
    state.booting = false;
    renderState();
    showToast(err.message, 3500);
  }
}

els.bootPrimaryBtn.addEventListener("click", handleBoot);

els.powerBtn.addEventListener("click", async () => {
  if (!state.activeDevice) return;
  if (state.activeDevice.state === "Booted") {
    stopAllStreams();
    showToast(`Shutting down ${state.activeDevice.name}...`);
    try {
      await interact("shutdown");
      await refreshState(state.activeDevice.udid);
      showToast("Simulator shut down");
    } catch (err) {
      showToast(err.message, 3200);
    }
  } else {
    await handleBoot();
  }
});

els.btnHome.addEventListener("click", () =>
  sendInstantButton("home").catch((e) => showToast(e.message))
);

els.btnLock.addEventListener("click", () =>
  sendInstantButton("lock").catch((e) => showToast(e.message))
);

els.btnRotate.addEventListener("click", (e) => {
  performRotate(e.shiftKey ? "right" : "left");
});

els.btnVolUp.addEventListener("click", () => {
  sendInstantButton("volume-up", 70).catch((e) => showToast(e.message, 2500));
});

els.btnVolDown.addEventListener("click", () => {
  sendInstantButton("volume-down", 70).catch((e) => showToast(e.message, 2500));
});

els.btnMute.addEventListener("click", () => {
  toggleRingerMute();
});

// =============================================================================
// Resizable Action Toolbar (Drag Left Border or Toggle Compact <-> Expanded)
// =============================================================================
const KBD_SYM_RE = /^[⌘⇧⌥⌃↑↓←→⌫↵]$/;
function renderKeycaps(container, kbdStr) {
  if (!container) return;
  const raw = String(kbdStr || "").trim();
  container.textContent = "";
  if (!raw) return;
  for (const ch of Array.from(raw)) {
    const cap = document.createElement("span");
    cap.className = KBD_SYM_RE.test(ch) ? "kbd-cap kbd-sym" : "kbd-cap kbd-char";
    cap.textContent = ch;
    container.appendChild(cap);
  }
}

function hydrateRailKeycaps() {
  for (const el of document.querySelectorAll(".rail-kbd")) {
    const raw = (el.dataset.kbdRaw || el.textContent || "").trim();
    if (!raw) continue;
    el.dataset.kbdRaw = raw;
    renderKeycaps(el, raw);
  }
}
hydrateRailKeycaps();

const RAIL_COMPACT_W = 44;
const RAIL_SNAP_THRESHOLD = 88;
const RAIL_MIN_EXPANDED_W = 124;
const RAIL_MAX_W = 252;

function applyRailWidth(widthPx, expanded, { fromAutoDock = false } = {}) {
  const isExpanded = Boolean(expanded);
  const finalW = isExpanded
    ? clamp(Math.round(widthPx), RAIL_MIN_EXPANDED_W, RAIL_MAX_W)
    : RAIL_COMPACT_W;
  state.railExpanded = isExpanded;
  state.railWidth = finalW;
  if (isExpanded) {
    state.lastExpandedRailWidth = finalW;
  }
  if (!fromAutoDock) {
    state.railExpandedBeforeDock = null;
  }
  els.root.style.setProperty("--rail-w", `${finalW}px`);
  els.actionRail.classList.toggle("expanded", isExpanded);
  els.actionRail.classList.toggle("show-kbd", isExpanded && finalW >= 168);
  if (els.btnToggleRail) {
    els.btnToggleRail.dataset.tip = isExpanded ? "Collapse toolbar" : "Expand toolbar";
    els.btnToggleRail.setAttribute("aria-label", els.btnToggleRail.dataset.tip);
  }
  syncDockLayout();
}

function toggleRailExpanded() {
  if (state.railExpanded) {
    applyRailWidth(RAIL_COMPACT_W, false);
  } else {
    applyRailWidth(state.lastExpandedRailWidth || 214, true);
  }
}

(() => {
  if (!els.railResizer) return;
  let dragging = false;
  let startX = 0;
  let startW = RAIL_COMPACT_W;

  els.railResizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    startX = e.clientX;
    startW = state.railWidth;
    els.root.classList.add("resizing");
    els.railResizer.classList.add("dragging");
    try {
      els.railResizer.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  });

  els.railResizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rawW = startW + (startX - e.clientX);
    if (rawW < RAIL_SNAP_THRESHOLD) {
      applyRailWidth(RAIL_COMPACT_W, false);
    } else {
      applyRailWidth(rawW, true);
    }
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    els.root.classList.remove("resizing");
    els.railResizer.classList.remove("dragging");
    fitViewport();
  };

  els.railResizer.addEventListener("pointerup", endDrag);
  els.railResizer.addEventListener("pointercancel", endDrag);
  els.railResizer.addEventListener("dblclick", toggleRailExpanded);
})();

els.btnToggleRail?.addEventListener("click", toggleRailExpanded);

els.btnTheme.addEventListener("click", async () => {
  state.appearance = state.appearance === "dark" ? "light" : "dark";
  syncThemeButton();
  try {
    await interact("appearance", { appearance: state.appearance });
    showToast(`iOS appearance: ${state.appearance}`);
  } catch (e) {
    showToast(e.message);
  }
});

function activateInspectorOverlay() {
  if (state.activeDevice?.state !== "Booted") {
    deactivateInspectorOverlay();
    return;
  }
  state.inspectorOpen = true;
  state.hoveredElement = null;
  hideInspectorTooltip();
  endWheelTouch();
  endTrackpadPinch();
  if (pointerState) endPointerTouch();
  renderTouchIndicators();
  els.btnInspector.classList.add("active");
  els.inspectorLayer.classList.remove("hidden");
  updateDockVisibility();
  visualReview?.onOverlayOpen();
}

function deactivateInspectorOverlay() {
  state.inspectorOpen = false;
  state.hoveredElement = null;
  state.selectedElement = null;
  hideInspectorTooltip();
  visualReview?.onOverlayClose();
  els.btnInspector.classList.remove("active");
  els.inspectorLayer.classList.add("hidden");
  els.coordBadge.classList.add("hidden");
  inspectorTree.hoverExternalNode(null);
  updateDockVisibility();
}

function toggleInspector() {
  if (!state.activeDevice || state.activeDevice.state !== "Booted") {
    showToast("Boot an iOS Simulator first", 2200);
    return;
  }
  if (state.activeDrawer === "inspector" && state.inspectorOpen) {
    setActiveDrawer(null);
  } else {
    setActiveDrawer("inspector", { forceOpen: true });
  }
}

els.btnInspector.addEventListener("click", toggleInspector);

els.inspectorLayer.addEventListener("pointermove", (e) => {
  if (!state.inspectorOpen) return;
  inspectorHit.pendingMoveEv = { clientX: e.clientX, clientY: e.clientY };
  if (inspectorHit.moveRaf) return;
  inspectorHit.moveRaf = requestAnimationFrame(() => {
    inspectorHit.moveRaf = 0;
    const ev = inspectorHit.pendingMoveEv;
    inspectorHit.pendingMoveEv = null;
    if (!ev || !state.inspectorOpen) return;
    const pt = toScreenPoint(ev.clientX, ev.clientY);
    const w = state.display?.width || 402;
    const h = state.display?.height || 874;
    const hits = hitTestElements(pt.rx * w, pt.ry * h);
    let sig = "";
    for (let i = 0; i < hits.length; i++) sig += (i ? "," : "") + hits[i].index;

    if (sig !== inspectorHit.hitsSig) {
      inspectorHit.hitsSig = sig;
      inspectorHit.hits = hits;
      inspectorHit.stackIdx = 0;
    }

    const target = inspectorHit.hits[inspectorHit.stackIdx] || null;
    const stackInfo =
      inspectorHit.hits.length > 1
        ? { pos: inspectorHit.stackIdx + 1, total: inspectorHit.hits.length }
        : null;

    if (target !== state.hoveredElement) {
      setHoveredElement(target, stackInfo);
    } else if (target && stackInfo) {
      showInspectorTooltip(target, stackInfo);
    }
  });
});

els.inspectorLayer.addEventListener("pointerleave", () => {
  inspectorHit.pendingMoveEv = null;
  if (inspectorHit.moveRaf) {
    cancelAnimationFrame(inspectorHit.moveRaf);
    inspectorHit.moveRaf = 0;
  }
  inspectorHit.hits = [];
  inspectorHit.stackIdx = 0;
  inspectorHit.hitsSig = "";
  setHoveredElement(null);
});

els.inspectorLayer.addEventListener(
  "wheel",
  (e) => {
    if (!state.inspectorOpen || inspectorHit.hits.length <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    const now = performance.now();
    if (now - inspectorHit.lastWheelMs < 110) return;
    if (Math.abs(e.deltaY) < 4 && Math.abs(e.deltaX) < 4) return;
    inspectorHit.lastWheelMs = now;
    const dir = e.deltaY >= 0 ? 1 : -1;
    const n = inspectorHit.hits.length;
    inspectorHit.stackIdx = (inspectorHit.stackIdx + dir + n) % n;
    const target = inspectorHit.hits[inspectorHit.stackIdx];
    setHoveredElement(target, { pos: inspectorHit.stackIdx + 1, total: n });
  },
  { passive: false }
);

els.inspectorLayer.addEventListener("click", (e) => {
  if (!state.inspectorOpen) return;
  if (visualReview?.shouldSuppressClick()) return;
  e.stopPropagation();
  const pt = toScreenPoint(e.clientX, e.clientY);
  const w = state.display?.width || 402;
  const h = state.display?.height || 874;
  const target = state.hoveredElement || hitTestElements(pt.rx * w, pt.ry * h)[0] || null;
  selectInspectorElement(target);
});

els.inspectorLayer.addEventListener("dblclick", async (e) => {
  if (!state.inspectorOpen) return;
  if (visualReview?.shouldSuppressClick()) return;
  e.stopPropagation();
  const pt = toScreenPoint(e.clientX, e.clientY);
  const w = state.display?.width || 402;
  const h = state.display?.height || 874;
  const target = state.selectedElement || state.hoveredElement || hitTestElements(pt.rx * w, pt.ry * h)[0] || null;
  if (!target) return;
  selectInspectorElement(target);
  const idx = findAttachedIndex(target);
  if (idx !== -1) {
    await detachElementAt(idx);
  } else {
    await attachElement(target);
  }
});

els.inspRefreshBtn.addEventListener("click", loadInspector);

els.inspParentBtn.addEventListener("click", () => {
  const cur = state.selectedElement;
  if (!cur || cur.parentIndex === null || cur.parentIndex === undefined) return;
  const parent = inspectorHit.byIndex.get(cur.parentIndex);
  if (!parent) return;
  selectInspectorElement(parent);
});

els.inspChildBtn.addEventListener("click", () => {
  const cur = state.selectedElement;
  if (!cur) return;
  const children = getDirectChildren(cur);
  if (children.length === 0) return;
  selectInspectorElement(children[0]);
});

els.inspTapBtn.addEventListener("click", async () => {
  if (!state.selectedElement) return;
  const el = state.selectedElement;
  try {
    await interact("tap", { x: el.cx, y: el.cy });
    showToast(`Tapped ${elementDisplayName(el)}`);
    setTimeout(loadInspector, 450);
  } catch (e) {
    showToast(e.message);
  }
});

els.inspAttachBtn.addEventListener("click", async () => {
  const el = state.selectedElement;
  if (!el) return;
  const canCtx = Boolean(state.capabilities?.updateModelContext);
  if (!canCtx) {
    const md = buildComponentMarkdown(
      {
        el,
        appName: state.inspectorMeta.appName,
        screenTitle: state.inspectorMeta.screenTitle,
      },
      1
    );
    const ok = await copyTextToClipboard(md);
    showToast(
      ok
        ? "Copied component — open iOS Simulator in chat side pane to attach pills directly"
        : "Copy failed",
      2800
    );
    return;
  }

  const idx = findAttachedIndex(el);
  if (idx !== -1) {
    await detachElementAt(idx);
  } else {
    await attachElement(el);
  }
});

els.inspClearBtn.addEventListener("click", () => clearAttachedElements(false));

// =============================================================================
// Unified Docked DevTools Split Panel (Side Split ↔ Bottom Split)
// =============================================================================
function syncDockLayout() {
  if (!els.stageSplit || !els.dockPanel) return;
  const rect = els.stageSplit.getBoundingClientRect();
  const autoBottom = rect.width > 0 && rect.width < DOCK_AUTO_BOTTOM_THRESHOLD;
  const effective = state.dockMode === "bottom" || autoBottom ? "bottom" : "side";
  state.effectiveDockMode = effective;

  els.stageSplit.classList.toggle("dock-bottom", effective === "bottom");

  if (effective === "side") {
    const maxW = rect.width > 0 ? Math.max(320, Math.round(rect.width - 240)) : 720;
    const effW = clamp(Math.round(state.dockWidth), 320, maxW);
    els.root.style.setProperty("--dock-w", `${effW}px`);
    els.dockResizer?.setAttribute("aria-orientation", "vertical");
  } else {
    const maxH = rect.height > 0 ? Math.max(190, Math.round(rect.height - 220)) : 520;
    const effH = clamp(Math.round(state.dockHeight), 190, maxH);
    els.root.style.setProperty("--dock-h", `${effH}px`);
    els.dockResizer?.setAttribute("aria-orientation", "horizontal");
  }

  if (els.btnDockPosition) {
    const isBottom = effective === "bottom";
    els.dockIconBottom?.classList.toggle("hidden", isBottom);
    els.dockIconSide?.classList.toggle("hidden", !isBottom);
    els.btnDockPosition.dataset.tip =
      isBottom && autoBottom && state.dockMode === "side"
        ? "Auto-docked bottom (widen pane >740px for Side Split)"
        : isBottom
        ? "Dock panel to side (Side Split)"
        : "Dock panel to bottom (Bottom Split)";
  }
}

function toggleDockMode() {
  const rect = els.stageSplit?.getBoundingClientRect();
  const autoBottom = rect && rect.width > 0 && rect.width < DOCK_AUTO_BOTTOM_THRESHOLD;
  if (autoBottom && state.dockMode === "side") {
    showToast("Pane is narrow (<740px) — widen pane to switch to Side Split", 2400);
    return;
  }
  state.dockMode = state.dockMode === "side" ? "bottom" : "side";
  writePref("agy_ios_dock_mode", state.dockMode);
  syncDockLayout();
  requestAnimationFrame(() => fitViewport());
  showToast(state.dockMode === "bottom" ? "Docked to Bottom Split" : "Docked to Side Split", 1400);
}

(() => {
  if (!els.dockResizer || !els.stageSplit) return;
  let dragging = false;
  let mode = "side";
  let startX = 0;
  let startY = 0;
  let startSize = DOCK_DEFAULT_W;

  els.dockResizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !state.activeDrawer) return;
    e.preventDefault();
    dragging = true;
    mode = state.effectiveDockMode;
    startX = e.clientX;
    startY = e.clientY;
    const panelRect = els.dockPanel.getBoundingClientRect();
    startSize = mode === "side" ? panelRect.width : panelRect.height;
    els.dockResizer.classList.add("active");
    els.root.classList.add(mode === "side" ? "resizing" : "resizing-dock-y");
    try {
      els.dockResizer.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  });

  els.dockResizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rect = els.stageSplit.getBoundingClientRect();
    if (mode === "side") {
      const maxW = Math.max(320, Math.round(rect.width - 240));
      const nextW = clamp(Math.round(startSize + (startX - e.clientX)), 320, maxW);
      state.dockWidth = nextW;
      els.root.style.setProperty("--dock-w", `${nextW}px`);
    } else {
      const maxH = Math.max(190, Math.round(rect.height - 220));
      const nextH = clamp(Math.round(startSize + (startY - e.clientY)), 190, maxH);
      state.dockHeight = nextH;
      els.root.style.setProperty("--dock-h", `${nextH}px`);
    }
    fitViewport();
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    els.dockResizer.classList.remove("active");
    els.root.classList.remove("resizing", "resizing-dock-y");
    if (mode === "side") writePref("agy_ios_dock_w", state.dockWidth);
    else writePref("agy_ios_dock_h", state.dockHeight);
    fitViewport();
  };
  els.dockResizer.addEventListener("pointerup", endDrag);
  els.dockResizer.addEventListener("pointercancel", endDrag);

  els.dockResizer.addEventListener("dblclick", () => {
    if (state.effectiveDockMode === "side") {
      state.dockWidth = DOCK_DEFAULT_W;
      writePref("agy_ios_dock_w", DOCK_DEFAULT_W);
    } else {
      state.dockHeight = DOCK_DEFAULT_H;
      writePref("agy_ios_dock_h", DOCK_DEFAULT_H);
    }
    syncDockLayout();
    fitViewport();
  });

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      syncDockLayout();
    }).observe(els.stageSplit);
  }
})();

els.dockTabs?.querySelectorAll(".dock-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    setActiveDrawer(tab.dataset.dockTab, { forceOpen: true });
  });
});
els.btnDockPosition?.addEventListener("click", toggleDockMode);
els.btnDockClose?.addEventListener("click", () => setActiveDrawer(null));

function setActiveDrawer(name, { forceOpen = false } = {}) {
  const prevDrawer = state.activeDrawer;
  const nextDrawer = !name ? null : !forceOpen && prevDrawer === name ? null : name;
  state.activeDrawer = nextDrawer;

  // Auto-compact expanded Action Rail when opening DevTools, restore on close
  if (!prevDrawer && nextDrawer) {
    if (state.railExpanded) {
      state.railExpandedBeforeDock = state.railWidth;
      applyRailWidth(RAIL_COMPACT_W, false, { fromAutoDock: true });
    }
  } else if (prevDrawer && !nextDrawer) {
    if (state.railExpandedBeforeDock && state.railExpandedBeforeDock > RAIL_COMPACT_W) {
      const restoreW = state.railExpandedBeforeDock;
      state.railExpandedBeforeDock = null;
      applyRailWidth(restoreW, true, { fromAutoDock: true });
    }
  }

  const isOpen = Boolean(nextDrawer);
  els.dockPanel?.classList.toggle("hidden", !isOpen);
  els.dockResizer?.classList.toggle("hidden", !isOpen);

  els.inspectorDrawer?.classList.toggle("hidden", nextDrawer !== "inspector");
  els.appsDrawer.classList.toggle("hidden", nextDrawer !== "apps");
  els.logsDrawer.classList.toggle("hidden", nextDrawer !== "logs");
  els.networkDrawer.classList.toggle("hidden", nextDrawer !== "network");
  els.profilerDrawer?.classList.toggle("hidden", nextDrawer !== "profiler");
  els.dataDrawer?.classList.toggle("hidden", nextDrawer !== "data");
  els.settingsDrawer?.classList.toggle("hidden", nextDrawer !== "settings");

  els.btnInspector.classList.toggle("active", nextDrawer === "inspector" && state.inspectorOpen);
  els.btnApps.classList.toggle("active", nextDrawer === "apps");
  els.btnLogs.classList.toggle("active", nextDrawer === "logs");
  els.btnNetwork.classList.toggle("active", nextDrawer === "network");
  els.btnProfiler?.classList.toggle("active", nextDrawer === "profiler");
  els.btnData?.classList.toggle("active", nextDrawer === "data");
  els.btnSettings?.classList.toggle("active", nextDrawer === "settings");

  els.dockTabs?.querySelectorAll(".dock-tab").forEach((tab) => {
    const active = tab.dataset.dockTab === nextDrawer;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });

  if (nextDrawer === "inspector") {
    activateInspectorOverlay();
  } else if (prevDrawer === "inspector" || state.inspectorOpen) {
    deactivateInspectorOverlay();
  }

  syncDockLayout();
  requestAnimationFrame(() => fitViewport());

  closeAgySelect();
  if (nextDrawer && deviceMenuState.open) setDeviceMenuOpen(false);

  if (nextDrawer === "inspector") {
    if (state.activeDevice?.state === "Booted") {
      loadInspector();
    } else {
      inspectorTree.setError("Boot an iOS Simulator to inspect its UI hierarchy.");
    }
  }
  if (nextDrawer === "apps") {
    renderAppsList();
  }
  if (nextDrawer === "settings") {
    renderShortcutsGrid();
    if (!state.settings) loadCaptureSettings();
  }
  if (nextDrawer === "logs") {
    refreshIosLogApps({ silent: true });
    pullIosLogs();
  } else if (typeof iosLogState !== "undefined" && iosLogState.autoLive) {
    setIosLogAutoLive(false);
  }
  if (nextDrawer === "network") {
    pullIosNetworkList({ silent: true });
    syncIosNetworkPoller();
  } else if (typeof stopIosNetworkPoller === "function") {
    stopIosNetworkPoller();
  }
  profilerCtrl?.setOpen(nextDrawer === "profiler");
  dataCtrl?.setOpen(nextDrawer === "data");
}

function setAppsDrawerOpen(open) {
  if (open) setActiveDrawer("apps", { forceOpen: true });
  else if (state.activeDrawer === "apps") setActiveDrawer(null);
}

els.btnApps.addEventListener("click", () => {
  setActiveDrawer("apps");
});

els.appsFilterInput?.addEventListener("input", renderAppsList);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (activeSelectCtrl) {
      e.preventDefault();
      const b = activeSelectCtrl.btn;
      closeAgySelect();
      b.focus();
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (state.activeDrawer && document.activeElement !== els.deviceShell) {
      setActiveDrawer(null);
    }
  }
});

syncDockLayout();

// =============================================================================
// AGY Minimal Custom Select + iOS Simulator Live Logs Drawer
// =============================================================================
let activeSelectCtrl = null;
let selectFocusedIdx = -1;

function closeAgySelect() {
  if (!activeSelectCtrl) return;
  activeSelectCtrl.btn.classList.remove("open");
  activeSelectCtrl.btn.setAttribute("aria-expanded", "false");
  els.agySelectMenu.classList.add("hidden");
  els.agySelectMenu.innerHTML = "";
  activeSelectCtrl = null;
  selectFocusedIdx = -1;
}

function positionAgySelectMenu(triggerEl, customMaxW) {
  const rect = triggerEl.getBoundingClientRect();
  const menu = els.agySelectMenu;
  const maxAllowed = Math.min(customMaxW || 280, window.innerWidth - 16);
  const minW = Math.min(maxAllowed, Math.max(rect.width, 136));
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - minW - 8));
  menu.style.minWidth = `${Math.round(minW)}px`;
  menu.style.maxWidth = `${Math.round(maxAllowed)}px`;
  menu.style.left = `${Math.round(left)}px`;

  const mRect = menu.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom - 10;
  const spaceAbove = rect.top - 10;
  let top = rect.bottom + 5;
  if (spaceBelow < mRect.height && spaceAbove > spaceBelow) {
    top = Math.max(8, rect.top - mRect.height - 5);
  }
  menu.style.top = `${Math.round(top)}px`;
}

function createAgySelect({ mountEl, options, value, onChange, searchable = false, searchPlaceholder = "Search…", menuMaxWidth = 280 }) {
  const ctrl = {
    mountEl,
    options,
    value: value ?? options.find((o) => !o.group)?.value ?? "",
    onChange,
    searchable,
    searchPlaceholder,
    menuMaxWidth,
    btn: null,
    valEl: null,
  };

  mountEl.innerHTML = "";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "agy-select-btn";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-expanded", "false");
  btn.innerHTML = `
    <span class="agy-select-val"></span>
    <svg class="agy-select-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M4.5 6.5L8 10l3.5-3.5"/>
    </svg>
  `;
  ctrl.btn = btn;
  ctrl.valEl = btn.querySelector(".agy-select-val");
  mountEl.appendChild(btn);

  const renderTrigger = () => {
    const selectable = ctrl.options.filter((o) => !o.group);
    const opt = selectable.find((o) => String(o.value) === String(ctrl.value)) || selectable[0];
    if (!opt) return;
    ctrl.valEl.innerHTML = "";
    if (opt.dot) {
      const dot = document.createElement("span");
      dot.className = "agy-select-dot";
      dot.style.background = opt.dot;
      ctrl.valEl.appendChild(dot);
    }
    const lbl = document.createElement("span");
    lbl.textContent = opt.shortLabel || opt.label;
    ctrl.valEl.appendChild(lbl);
    mountEl.dataset.value = String(opt.value);
  };

  const openMenu = () => {
    if (activeSelectCtrl === ctrl) {
      closeAgySelect();
      return;
    }
    closeAgySelect();
    activeSelectCtrl = ctrl;
    btn.classList.add("open");
    btn.setAttribute("aria-expanded", "true");

    const menu = els.agySelectMenu;
    menu.innerHTML = "";

    let searchInput = null;
    if (ctrl.searchable) {
      const wrap = document.createElement("div");
      wrap.className = "agy-select-search-wrap";
      searchInput = document.createElement("input");
      searchInput.type = "text";
      searchInput.className = "agy-select-search";
      searchInput.placeholder = ctrl.searchPlaceholder;
      searchInput.autocomplete = "off";
      searchInput.spellcheck = false;
      wrap.appendChild(searchInput);
      menu.appendChild(wrap);
    }

    const listContainer = document.createElement("div");
    listContainer.style.display = "flex";
    listContainer.style.flexDirection = "column";
    listContainer.style.gap = "2px";
    menu.appendChild(listContainer);

    const renderOptions = (filterText = "") => {
      listContainer.innerHTML = "";
      const q = filterText.trim().toLowerCase();
      let renderedSelectable = 0;
      let pendingGroup = null;

      ctrl.options.forEach((opt) => {
        if (opt.group) {
          pendingGroup = opt.group;
          return;
        }
        if (q) {
          const hay = `${opt.label || ""} ${opt.hint || ""} ${opt.value || ""}`.toLowerCase();
          if (!hay.includes(q)) return;
        }
        if (pendingGroup) {
          const grp = document.createElement("div");
          grp.className = "agy-select-group";
          grp.textContent = pendingGroup;
          listContainer.appendChild(grp);
          pendingGroup = null;
        }

        const itemIdx = renderedSelectable++;
        const item = document.createElement("button");
        item.type = "button";
        item.className = "agy-select-opt";
        item.setAttribute("role", "option");
        const isSelected = String(opt.value) === String(ctrl.value);
        item.classList.toggle("selected", isSelected);
        item.setAttribute("aria-selected", String(isSelected));

        const left = document.createElement("span");
        left.className = "agy-opt-left";
        if (opt.dot) {
          const dot = document.createElement("span");
          dot.className = "agy-select-dot";
          dot.style.background = opt.dot;
          left.appendChild(dot);
        }
        const txt = document.createElement("span");
        txt.textContent = opt.label;
        left.appendChild(txt);
        item.appendChild(left);

        const right = document.createElement("span");
        right.className = "agy-opt-right";
        if (opt.hint) {
          const hint = document.createElement("span");
          hint.className = "agy-opt-hint";
          hint.textContent = opt.hint;
          right.appendChild(hint);
        }
        if (isSelected) {
          right.insertAdjacentHTML(
            "beforeend",
            `<svg class="agy-opt-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8.5l3 3 6-6.5"/></svg>`
          );
        }
        item.appendChild(right);

        item.addEventListener("pointerenter", () => {
          selectFocusedIdx = itemIdx;
          listContainer.querySelectorAll(".agy-select-opt").forEach((el, i) => el.classList.toggle("focused", i === itemIdx));
        });
        item.addEventListener("click", (e) => {
          e.stopPropagation();
          const prev = ctrl.value;
          ctrl.value = opt.value;
          renderTrigger();
          closeAgySelect();
          if (String(prev) !== String(opt.value) && ctrl.onChange) {
            ctrl.onChange(opt.value, opt);
          }
        });
        listContainer.appendChild(item);
      });

      if (renderedSelectable === 0) {
        const empty = document.createElement("div");
        empty.className = "agy-select-empty";
        empty.textContent = "No matches";
        listContainer.appendChild(empty);
        selectFocusedIdx = -1;
      } else {
        const selIdx = Array.from(listContainer.querySelectorAll(".agy-select-opt")).findIndex((el) => el.classList.contains("selected"));
        selectFocusedIdx = selIdx >= 0 ? selIdx : 0;
      }
    };

    renderOptions("");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        renderOptions(searchInput.value);
        positionAgySelectMenu(btn, ctrl.menuMaxWidth);
      });
      searchInput.addEventListener("click", (e) => e.stopPropagation());
    }

    menu.classList.remove("hidden");
    positionAgySelectMenu(btn, ctrl.menuMaxWidth);
    if (searchInput) setTimeout(() => searchInput.focus(), 10);
  };

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    openMenu();
  });

  renderTrigger();

  return {
    getValue: () => ctrl.value,
    setValue: (v) => {
      const match = ctrl.options.find((o) => !o.group && String(o.value) === String(v));
      if (!match) return;
      ctrl.value = match.value;
      renderTrigger();
    },
    setOptions: (nextOptions, nextValue) => {
      ctrl.options = nextOptions;
      if (nextValue !== undefined) {
        ctrl.value = nextValue;
      } else if (!ctrl.options.some((o) => !o.group && String(o.value) === String(ctrl.value))) {
        ctrl.value = ctrl.options.find((o) => !o.group)?.value ?? "";
      }
      renderTrigger();
    },
  };
}

document.addEventListener("pointerdown", (e) => {
  if (!activeSelectCtrl) return;
  if (e.target.closest("#agySelectMenu") || e.target.closest(".agy-select")) return;
  closeAgySelect();
});

document.addEventListener("keydown", (e) => {
  if (!activeSelectCtrl) return;
  const opts = els.agySelectMenu.querySelectorAll(".agy-select-opt");
  if (e.key === "ArrowDown") {
    e.preventDefault();
    selectFocusedIdx = (selectFocusedIdx + 1) % Math.max(1, opts.length);
    opts.forEach((el, i) => el.classList.toggle("focused", i === selectFocusedIdx));
    opts[selectFocusedIdx]?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    selectFocusedIdx = (selectFocusedIdx - 1 + opts.length) % Math.max(1, opts.length);
    opts.forEach((el, i) => el.classList.toggle("focused", i === selectFocusedIdx));
    opts[selectFocusedIdx]?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter" && selectFocusedIdx >= 0) {
    e.preventDefault();
    opts[selectFocusedIdx]?.click();
  }
});

window.addEventListener("resize", closeAgySelect);

const IOS_NOISE_PROC_RE = /^(runningboardd|backboardd|mDNSResponder|trustd|cloudd|nsurlsessiond|symptomsd|dasd|duetexpertd|apsd|biometrickitd|calaccessd|homed|searchpartyd|mobileassetd|containermanagerd|lsd|cfprefsd|UserEventAgent|CommCenter|mediaremoted|locationd|routined|suggestd|knowledge-agent|chronod|widgetkitd|Carousel|audiomxd|assistantd|siriactionsd|sharingd|identityservicesd|imagent|accountsd|akd|timed|logd|notifyd|launchd_sim)$/i;
const IOS_LOG_LINE_RE = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}\.\d{3})\s+([A-Za-z]{1,2})\s+(.+?)\[(\d+):([0-9a-fA-F]+)\]\s*(.*)$/;

const iosLogState = {
  entries: [],
  visibleEntries: [],
  levelMode: "Df+", // "Df+" | "I+" | "ALL" | "F" | "E" | "Df" | "I" | "D"
  quickLevel: "ALL", // "ALL" | "E" | "Df" | "I" | "D"
  fetchedExact: false,
  fetchedMinLevel: "default",
  serverLevelCounts: null,
  selectedApp: "", // "" (all) | bundleId
  logApps: [],
  lastSeconds: 30,
  clearedStartTime: null,
  hideNoise: true,
  wrap: true,
  expanded: false,
  autoLive: false,
  autoTimer: null,
  loading: false,
};

function formatLocalLogTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function resolveIosLogLevelQuery(mode) {
  switch (mode) {
    case "ALL": return { level: "debug", exactLevel: false };
    case "I+":  return { level: "info", exactLevel: false };
    case "Df+": return { level: "default", exactLevel: false };
    case "F":   return { level: "fault", exactLevel: true };
    case "E":   return { level: "error", exactLevel: true };
    case "Df":  return { level: "default", exactLevel: true };
    case "I":   return { level: "info", exactLevel: true };
    case "D":   return { level: "debug", exactLevel: true };
    default:    return { level: "default", exactLevel: false };
  }
}

const iosLogSelects = {
  app: createAgySelect({
    mountEl: els.logAppSelect,
    value: "",
    searchable: true,
    searchPlaceholder: "Filter app, process, or bundle ID…",
    menuMaxWidth: 340,
    options: [{ value: "", label: "All processes", shortLabel: "All apps", dot: "#9a9da6" }],
    onChange: (val) => {
      iosLogState.selectedApp = val;
      iosLogState.entries = [];
      pullIosLogs();
    },
  }),
  window: createAgySelect({
    mountEl: els.logWindowSelect,
    value: "30",
    menuMaxWidth: 160,
    options: [
      { value: "15", label: "Last 15s", shortLabel: "15s" },
      { value: "30", label: "Last 30s", shortLabel: "30s" },
      { value: "60", label: "Last 1m", shortLabel: "1m" },
      { value: "180", label: "Last 3m", shortLabel: "3m" },
      { value: "300", label: "Last 5m", shortLabel: "5m" },
    ],
    onChange: (val) => {
      iosLogState.lastSeconds = Number(val) || 30;
      iosLogState.clearedStartTime = null;
      pullIosLogs();
    },
  }),
  level: createAgySelect({
    mountEl: els.logLevelSelect,
    value: "Df+",
    menuMaxWidth: 220,
    options: [
      { group: "Minimum level" },
      { value: "Df+", label: "Default & above", shortLabel: "Default+", hint: "Df / E / F", dot: "#4ade80" },
      { value: "I+", label: "Info & above", shortLabel: "Info+", hint: "I / Df / E", dot: "#38bdf8" },
      { value: "ALL", label: "All levels", shortLabel: "All", hint: "D+", dot: "#9a9da6" },
      { group: "Exact level" },
      { value: "E", label: "Error & Fault", shortLabel: "Error", hint: "E / F", dot: "#f87171" },
      { value: "F", label: "Fault only", shortLabel: "Fault", hint: "Only F", dot: "#fb7185" },
      { value: "Df", label: "Default only", shortLabel: "Default", hint: "Only Df", dot: "#4ade80" },
      { value: "I", label: "Info only", shortLabel: "Info", hint: "Only I", dot: "#38bdf8" },
      { value: "D", label: "Debug only", shortLabel: "Debug", hint: "Only D", dot: "#818cf8" },
    ],
    onChange: (mode) => {
      iosLogState.levelMode = mode;
      iosLogState.quickLevel = mode === "F" ? "E" : ["E", "Df", "I", "D"].includes(mode) ? mode : "ALL";
      syncIosLogLevelPills();
      pullIosLogs();
    },
  }),
};

function buildIosLogAppOptions() {
  const opts = [{ value: "", label: "All processes (system + apps)", shortLabel: "All apps", dot: "#9a9da6" }];
  const running = iosLogState.logApps.filter((a) => a.isRunning);
  const stopped = iosLogState.logApps.filter((a) => !a.isRunning);

  if (running.length) {
    opts.push({ group: `Running (${running.length})` });
    for (const a of running) {
      opts.push({
        value: a.bundleId,
        label: a.name,
        shortLabel: a.name,
        hint: a.executable || a.bundleId,
        dot: "#22c55e",
      });
    }
  }
  if (stopped.length) {
    opts.push({ group: `Installed (${stopped.length})` });
    for (const a of stopped) {
      opts.push({
        value: a.bundleId,
        label: a.name,
        shortLabel: a.name,
        hint: a.executable || a.bundleId,
        dot: "#6c707a",
      });
    }
  }
  return opts;
}

async function refreshIosLogApps({ silent = false } = {}) {
  if (!state.activeDevice || state.activeDevice.state !== "Booted") return;
  try {
    const res = await interact("list_log_apps");
    iosLogState.logApps = res?.result?.apps || res?.apps || [];
    iosLogSelects.app.setOptions(buildIosLogAppOptions(), iosLogState.selectedApp);
    if (!silent) {
      const runCnt = iosLogState.logApps.filter((a) => a.isRunning).length;
      showToast(`Found ${iosLogState.logApps.length} apps (${runCnt} running)`, 1600);
    }
  } catch {
    if (state.apps?.length) {
      iosLogState.logApps = state.apps.map((a) => ({ ...a, isRunning: false }));
      iosLogSelects.app.setOptions(buildIosLogAppOptions(), iosLogState.selectedApp);
    }
  }
}

function parseIosLogEntries(rawText) {
  const lines = String(rawText || "").split(/\r?\n/);
  const parsed = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const m = IOS_LOG_LINE_RE.exec(line);
    if (m) {
      const ty = m[3];
      let level = "Df";
      if (ty === "F" || ty === "Ft") level = "F";
      else if (ty === "E") level = "E";
      else if (ty === "Df") level = "Df";
      else if (ty === "I") level = "I";
      else if (ty === "D" || ty === "Db") level = "D";
      else level = "I";

      const proc = m[4].trim();
      const pid = m[5];
      let rest = m[7] || "";
      let subsys = "";
      const subM = /^\[([^\]]+)\]\s*(.*)$/.exec(rest);
      if (subM) {
        subsys = subM[1];
        rest = subM[2];
      } else {
        const fwM = /^\(([^)]+)\)\s*(.*)$/.exec(rest);
        if (fwM) {
          subsys = fwM[1];
          rest = fwM[2];
        }
      }

      parsed.push({
        structured: true,
        date: m[1],
        time: m[2],
        level,
        proc,
        subsys,
        pid,
        msg: rest,
        raw: line,
        isNoise: IOS_NOISE_PROC_RE.test(proc),
      });
    } else if (parsed.length > 0 && (/^\s+/.test(line) || line.startsWith("\t"))) {
      parsed[parsed.length - 1].msg += "\n" + line.trimEnd();
      parsed[parsed.length - 1].raw += "\n" + line;
    } else {
      parsed.push({ structured: false, level: "Df", proc: "", subsys: "", pid: "", time: "", msg: line, raw: line, isNoise: false });
    }
  }
  return parsed;
}

function appendLogHighlighted(parentEl, text, needle) {
  if (!needle) {
    parentEl.textContent = text;
    return;
  }
  const lower = text.toLowerCase();
  const q = needle.toLowerCase();
  let start = 0;
  let idx;
  while ((idx = lower.indexOf(q, start)) !== -1) {
    if (idx > start) parentEl.appendChild(document.createTextNode(text.slice(start, idx)));
    const mark = document.createElement("mark");
    mark.textContent = text.slice(idx, idx + q.length);
    parentEl.appendChild(mark);
    start = idx + q.length;
  }
  if (start < text.length) parentEl.appendChild(document.createTextNode(text.slice(start)));
}

function syncIosLogLevelPills() {
  els.logLevelPills.querySelectorAll(".lvl-chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.lvl === iosLogState.quickLevel);
  });
}

function renderIosLogList({ stickBottom = true } = {}) {
  const query = els.logFilter.value.trim().toLowerCase();
  els.btnLogFilterClear.classList.toggle("hidden", !query);

  // Never hide logs when filtering by a specific app
  const applyNoiseFilter = iosLogState.hideNoise && !iosLogState.selectedApp;

  let hiddenNoiseCount = 0;
  const baseEntries = [];
  for (const e of iosLogState.entries) {
    if (applyNoiseFilter && e.isNoise) {
      hiddenNoiseCount++;
      continue;
    }
    if (query) {
      const hay = `${e.proc} ${e.subsys} ${e.pid} ${e.msg}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }
    baseEntries.push(e);
  }

  const counts = { E: 0, Df: 0, I: 0, D: 0 };
  if (iosLogState.fetchedExact && iosLogState.serverLevelCounts && !query) {
    counts.E = iosLogState.serverLevelCounts.E || 0;
    counts.Df = iosLogState.serverLevelCounts.Df || 0;
    counts.I = iosLogState.serverLevelCounts.I || 0;
    counts.D = iosLogState.serverLevelCounts.D || 0;
  } else {
    for (const e of baseEntries) {
      if (e.level === "E" || e.level === "F") counts.E++;
      else if (e.level === "Df") counts.Df++;
      else if (e.level === "I") counts.I++;
      else if (e.level === "D") counts.D++;
    }
  }
  els.logLevelPills.querySelectorAll(".lvl-chip").forEach((chip) => {
    const lvl = chip.dataset.lvl;
    const cntEl = chip.querySelector(".cnt");
    if (cntEl && counts[lvl] !== undefined) cntEl.textContent = String(counts[lvl]);
  });

  els.btnLogNoise.classList.toggle("active", iosLogState.hideNoise);
  els.logNoiseLabel.textContent =
    applyNoiseFilter && hiddenNoiseCount > 0
      ? `Clean · ${hiddenNoiseCount} hidden`
      : iosLogState.hideNoise
      ? "Clean"
      : "Raw All";

  const visible =
    iosLogState.quickLevel === "ALL"
      ? baseEntries
      : baseEntries.filter((e) => {
          if (iosLogState.levelMode === "F") return e.level === "F";
          if (iosLogState.quickLevel === "E") return e.level === "E" || e.level === "F";
          return e.level === iosLogState.quickLevel;
        });

  iosLogState.visibleEntries = visible;
  els.logCountBadge.textContent = String(visible.length);
  els.logOutput.classList.toggle("wrap", iosLogState.wrap);

  if (!visible.length) {
    let hint = "No matching simulator logs in this window.";
    if (iosLogState.selectedApp) {
      hint = "No logs from this app in the selected window — interact with the app or widen the window (1m / 5m).";
    } else if (applyNoiseFilter && hiddenNoiseCount > 0) {
      hint = `No app logs matched (${hiddenNoiseCount} system daemon lines hidden — click Clean to show raw).`;
    }
    els.logOutput.innerHTML = `<div class="log-empty">${hint}</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const e of visible) {
    if (!e.structured) {
      const rawDiv = document.createElement("div");
      rawDiv.className = "log-raw-row";
      appendLogHighlighted(rawDiv, e.msg, query);
      frag.appendChild(rawDiv);
      continue;
    }
    const row = document.createElement("div");
    row.className = `log-row lvl-${e.level}`;
    row.title = "Click to copy log entry";

    const head = document.createElement("div");
    head.className = "log-row-head";

    const badge = document.createElement("span");
    badge.className = `log-badge lvl-${e.level}`;
    badge.textContent = e.level;

    const proc = document.createElement("span");
    proc.className = "log-tag";
    appendLogHighlighted(proc, e.proc, query);

    head.append(badge, proc);
    if (e.subsys) {
      const sub = document.createElement("span");
      sub.className = "log-subsys";
      appendLogHighlighted(sub, e.subsys, query);
      head.append(sub);
    }

    const pid = document.createElement("span");
    pid.className = "log-pid";
    pid.textContent = `#${e.pid}`;

    const time = document.createElement("span");
    time.className = "log-time";
    time.textContent = e.time;

    head.append(pid, time);

    const msg = document.createElement("div");
    msg.className = "log-msg";
    appendLogHighlighted(msg, e.msg, query);

    row.append(head, msg);
    row.addEventListener("click", async () => {
      if (window.getSelection?.().toString()) return;
      const ok = await copyTextToClipboard(e.raw);
      showToast(ok ? "Copied log line" : "Failed to copy log line", ok ? 1400 : 2400);
    });
    frag.appendChild(row);
  }

  els.logOutput.innerHTML = "";
  els.logOutput.appendChild(frag);
  if (stickBottom) {
    els.logOutput.scrollTop = els.logOutput.scrollHeight;
  }
}

function setIosLogAutoLive(on) {
  iosLogState.autoLive = Boolean(on);
  els.btnLogAuto.classList.toggle("active", iosLogState.autoLive);
  if (iosLogState.autoTimer) {
    clearInterval(iosLogState.autoTimer);
    iosLogState.autoTimer = null;
  }
  if (iosLogState.autoLive) {
    iosLogState.autoTimer = setInterval(() => {
      if (!els.logsDrawer.classList.contains("hidden") && !iosLogState.loading) {
        pullIosLogs({ silent: true });
      }
    }, 2500);
  }
}

async function pullIosLogs({ silent = false } = {}) {
  if (!state.activeDevice || state.activeDevice.state !== "Booted" || iosLogState.loading) return;
  iosLogState.loading = true;
  if (!silent && iosLogState.entries.length === 0) {
    els.logOutput.innerHTML = `<div class="log-empty">Loading simulator logs…</div>`;
  }
  const { level, exactLevel } = resolveIosLogLevelQuery(iosLogState.levelMode);
  try {
    const payload = {
      udid: state.activeDevice.udid,
      level,
      exactLevel,
      maxLines: 260,
    };
    if (iosLogState.clearedStartTime) {
      payload.startTime = iosLogState.clearedStartTime;
    } else {
      payload.lastSeconds = iosLogState.lastSeconds;
    }
    if (iosLogState.selectedApp) {
      const appInfo = iosLogState.logApps.find((a) => a.bundleId === iosLogState.selectedApp);
      if (appInfo?.executable) payload.processName = appInfo.executable;
      payload.bundleId = iosLogState.selectedApp;
    }
    const res = await callServer("app_logs", payload);
    iosLogState.entries = parseIosLogEntries(res?.logs || "");
    iosLogState.fetchedExact = exactLevel;
    iosLogState.fetchedMinLevel = level;
    iosLogState.serverLevelCounts = res?.levelCounts || null;
    renderIosLogList({ stickBottom: true });
  } catch (e) {
    els.logOutput.innerHTML = `<div class="log-empty">Error: ${e?.message || e}</div>`;
  } finally {
    iosLogState.loading = false;
  }
}

function setLogsDrawerOpen(open) {
  if (open) setActiveDrawer("logs", { forceOpen: true });
  else if (state.activeDrawer === "logs") setActiveDrawer(null);
}

els.btnLogs.addEventListener("click", () => {
  setActiveDrawer("logs");
});
els.btnLogRefresh.addEventListener("click", () => pullIosLogs());
els.btnLogAppsRefresh.addEventListener("click", () => refreshIosLogApps({ silent: false }));
els.logFilter.addEventListener("input", () => renderIosLogList({ stickBottom: false }));
els.logFilter.addEventListener("keydown", (e) => {
  if (e.key === "Enter") pullIosLogs();
  if (e.key === "Escape") {
    els.logFilter.value = "";
    renderIosLogList({ stickBottom: false });
  }
});
els.btnLogFilterClear.addEventListener("click", () => {
  els.logFilter.value = "";
  renderIosLogList({ stickBottom: false });
  els.logFilter.focus();
});

const IOS_LEVEL_DEPTH = { error: 0, fault: 0, default: 1, info: 2, debug: 3 };
const IOS_CHIP_TO_DEPTH = { E: 0, Df: 1, I: 2, D: 3 };
els.logLevelPills.querySelectorAll(".lvl-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const targetLvl = chip.dataset.lvl;
    iosLogState.quickLevel = targetLvl;
    syncIosLogLevelPills();

    if (targetLvl === "ALL") {
      const nextMode = ["F", "E", "Df", "I", "D"].includes(iosLogState.levelMode)
        ? (iosLogState.levelMode === "D" ? "ALL" : iosLogState.levelMode === "I" ? "I+" : "Df+")
        : iosLogState.levelMode;
      iosLogState.levelMode = nextMode;
      iosLogSelects.level.setValue(nextMode);
      if (iosLogState.fetchedExact) pullIosLogs();
      else renderIosLogList({ stickBottom: true });
      return;
    }

    iosLogState.levelMode = targetLvl;
    iosLogSelects.level.setValue(targetLvl);
    const needRefetch =
      iosLogState.fetchedExact ||
      (IOS_CHIP_TO_DEPTH[targetLvl] ?? 1) > (IOS_LEVEL_DEPTH[iosLogState.fetchedMinLevel] ?? 1);
    if (needRefetch) {
      pullIosLogs();
    } else {
      renderIosLogList({ stickBottom: true });
    }
  });
});

els.btnLogNoise.addEventListener("click", () => {
  iosLogState.hideNoise = !iosLogState.hideNoise;
  renderIosLogList({ stickBottom: true });
});
els.btnLogAuto.addEventListener("click", () => setIosLogAutoLive(!iosLogState.autoLive));
els.btnLogWrap.addEventListener("click", () => {
  iosLogState.wrap = !iosLogState.wrap;
  els.btnLogWrap.classList.toggle("active", iosLogState.wrap);
  els.logOutput.classList.toggle("wrap", iosLogState.wrap);
});
els.btnLogCopy.addEventListener("click", async () => {
  const txt = iosLogState.visibleEntries.map((e) => e.raw).join("\n");
  if (!txt) return;
  const ok = await copyTextToClipboard(txt);
  showToast(ok ? `Copied ${iosLogState.visibleEntries.length} log entries` : "Failed to copy logs", ok ? 1800 : 2600);
});
els.btnLogClear.addEventListener("click", () => {
  iosLogState.clearedStartTime = formatLocalLogTimestamp(new Date());
  iosLogState.entries = [];
  iosLogState.serverLevelCounts = null;
  renderIosLogList({ stickBottom: false });
  showToast("Cleared — showing new logs from now");
});
els.btnLogAttach.addEventListener("click", async () => {
  const txt = iosLogState.visibleEntries.map((e) => e.raw).join("\n").trim();
  if (!txt) return;
  const canCtx = Boolean(state.capabilities?.updateModelContext);
  const appInfo = iosLogState.logApps.find((a) => a.bundleId === iosLogState.selectedApp);
  const scope = appInfo ? ` · ${appInfo.name}` : "";
  const fullText = `iOS Simulator Logs (${state.activeDevice?.name || "Simulator"}${scope}, ${iosLogState.visibleEntries.length} entries):\n\`\`\`\n${txt.slice(-16000)}\n\`\`\``;
  if (!canCtx) {
    const ok = await copyTextToClipboard(fullText);
    showToast(
      ok
        ? "Copied logs — open iOS Simulator in chat side pane to attach directly"
        : "Chat attachment unavailable in this view",
      2600
    );
    return;
  }
  try {
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text: fullText,
          _meta: { "com.google.antigravity/ui": { label: "iOS Simulator Logs" } },
        },
      ],
    });
    showToast(`Attached ${iosLogState.visibleEntries.length} log entries to chat`);
  } catch (e) {
    showToast(`Attach failed: ${e?.message || e}`, 3000);
  }
});

// =============================================================================
// AGY Minimal iOS Simulator Network Inspector Drawer
// =============================================================================
const iosNetState = {
  source: "proxy", // "proxy" | "cdp"
  running: false,
  proxyRunning: false,
  port: null,
  service: null,
  mitmEnabled: true,
  captureMode: "all", // "focus" | "all"
  focusDomains: [],
  silencedCount: 0,
  cdp: null,
  cdpTargets: [],
  activeMetroPorts: [],
  selectedCdpTargetId: "",
  caReady: false,
  caInstalled: false,
  entries: [],
  visibleEntries: [],
  hiddenNoiseCount: 0,
  selectedId: null,
  selectedDetail: null,
  detailTab: "response",
  resourceTypes: new Set(),
  statusClass: "ALL",
  method: "",
  sortBy: "time-asc",
  errorsOnly: false,
  regexMode: false,
  invertMode: false,
  hideNoise: true,
  expanded: false,
  caBannerOpen: false,
  bodyViewState: { jsonMode: "pretty", mediaBg: "checker", mediaZoom: "fit", svgMode: "preview" },
  _lastRenderKey: "",
  _detailReqSeq: 0,
  _detailPromise: null,
  pollTimer: null,
  polling: false,
};

const iosNetCdpTargetSelect = createAgySelect({
  mountEl: els.netCdpTargetSelect,
  value: "",
  menuMaxWidth: 360,
  options: [
    { value: "", label: "Auto-detect Metro RN / Expo…", shortLabel: "Auto-detect Metro…", dot: "#9a9da6" },
  ],
  onChange: async (val) => {
    iosNetState.selectedCdpTargetId = val;
    if (iosNetState.source === "cdp" && iosNetState.running && val) {
      try {
        const res = await callServer("app_network", {
          udid: state.activeDevice?.udid,
          action: "start",
          source: "cdp",
          targetId: val,
        });
        applyIosNetworkStatus(res);
        pullIosNetworkList({ silent: true });
        showToast(`Connected CDP → ${res?.cdp?.target?.label || "target"}`, 2200);
      } catch (e) {
        showToast(e.message, 3200);
      }
    }
  },
});

const iosNetMethodSelect = createAgySelect({
  mountEl: els.netMethodSelect,
  value: "",
  menuMaxWidth: 165,
  options: NET_METHOD_OPTIONS,
  onChange: (val) => {
    iosNetState.method = val;
    renderIosNetworkList();
  },
});

const iosNetStatusSelect = createAgySelect({
  mountEl: els.netStatusSelect,
  value: "ALL",
  menuMaxWidth: 175,
  options: NET_STATUS_OPTIONS,
  onChange: (val) => {
    iosNetState.statusClass = val;
    renderIosNetworkList();
  },
});

const iosNetSortSelect = createAgySelect({
  mountEl: els.netSortSelect,
  value: "time-asc",
  menuMaxWidth: 195,
  options: NET_SORT_OPTIONS,
  onChange: (val) => {
    iosNetState.sortBy = val;
    renderIosNetworkList({ forceScrollReset: true });
  },
});

function formatBytesShort(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v}B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)}KB`;
  return `${(v / (1024 * 1024)).toFixed(2)}MB`;
}

function formatDurationShort(ms) {
  const v = Number(ms) || 0;
  if (v <= 0) return "…";
  if (v < 1000) return `${v}ms`;
  return `${(v / 1000).toFixed(2)}s`;
}

function netStatusBadgeClass(entry) {
  if (entry.sslError || entry.state === "error") {
    if (entry.status >= 400 && entry.status < 500) return "s-4xx";
    return "s-err";
  }
  if (entry.status >= 200 && entry.status < 300) return "s-2xx";
  if (entry.status >= 300 && entry.status < 400) return "s-3xx";
  if (entry.status >= 400 && entry.status < 500) return "s-4xx";
  if (entry.status >= 500) return "s-5xx";
  return "";
}

function netStatusBadgeLabel(entry) {
  if (entry.sslError) return "TLS";
  if (entry.state === "tunnel") return entry.method === "WS" ? "101" : "TUN";
  if (entry.status > 0) return String(entry.status);
  if (entry.state === "error") return "ERR";
  return "···";
}

function prettyFormatNetBody(text, contentType = "") {
  if (!text) return "";
  const trimmed = String(text).trim();
  if (
    /json/i.test(contentType) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return text;
    }
  }
  return text;
}

function buildIosCdpTargetOptions() {
  const targets = iosNetState.cdpTargets || [];
  if (!targets.length) {
    const metroHint = iosNetState.activeMetroPorts?.length
      ? `Metro :${iosNetState.activeMetroPorts.join(", :")} (waiting for app)`
      : "No Metro (:8081) target found";
    return [{ value: "", label: metroHint, shortLabel: metroHint, dot: "#9a9da6" }];
  }
  return targets.map((t) => ({
    value: t.id,
    label: t.label || t.appId || t.id,
    shortLabel: t.label || t.appId || t.id,
    hint: t.isFusebox ? "Metro CDP" : "Hermes",
    dot: "#4ade80",
  }));
}

function renderIosFocusDomainChips() {
  const domains = iosNetState.focusDomains || [];
  els.netFocusChips.innerHTML = "";
  els.netFocusChips.classList.toggle("hidden", domains.length === 0);
  for (const pat of domains) {
    const chip = document.createElement("span");
    chip.className = "net-focus-chip";
    const txt = document.createElement("span");
    txt.textContent = pat;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "net-focus-chip-rm";
    rm.setAttribute("aria-label", `Remove ${pat}`);
    rm.textContent = "×";
    rm.addEventListener("click", () => removeIosFocusDomain(pat));
    chip.append(txt, rm);
    els.netFocusChips.appendChild(chip);
  }
}

function applyIosNetworkStatus(st) {
  if (!st) return;
  if (st.source === "cdp" || st.source === "proxy") iosNetState.source = st.source;
  iosNetState.running = Boolean(st.running);
  if (typeof st.proxyRunning === "boolean") iosNetState.proxyRunning = st.proxyRunning;
  iosNetState.port = st.port || null;
  if (st.service !== undefined) iosNetState.service = st.service;
  if (typeof st.mitmEnabled === "boolean") iosNetState.mitmEnabled = st.mitmEnabled;
  if (st.captureMode === "focus" || st.captureMode === "all") iosNetState.captureMode = st.captureMode;
  if (Array.isArray(st.focusDomains)) iosNetState.focusDomains = st.focusDomains;
  if (typeof st.silencedCount === "number") iosNetState.silencedCount = st.silencedCount;
  if (st.cdp !== undefined) iosNetState.cdp = st.cdp;
  if (Array.isArray(st.cdpTargets)) iosNetState.cdpTargets = st.cdpTargets;
  if (Array.isArray(st.activeMetroPorts)) iosNetState.activeMetroPorts = st.activeMetroPorts;
  if (typeof st.caReady === "boolean") iosNetState.caReady = st.caReady;
  if (typeof st.caInstalled === "boolean") iosNetState.caInstalled = st.caInstalled;

  const isCdp = iosNetState.source === "cdp";
  const anyRunning = Boolean(iosNetState.running || iosNetState.proxyRunning || iosNetState.cdp?.running);

  els.netRailDot.classList.toggle("hidden", !anyRunning);
  els.dockNetDot?.classList.toggle("hidden", !anyRunning);
  els.btnNetToggle.classList.toggle("active", iosNetState.running);
  els.netToggleLabel.textContent = iosNetState.running ? "Stop" : "Start";

  els.netPortBadge.classList.remove("is-cdp", "is-warn");
  if (isCdp && iosNetState.running) {
    const conn = iosNetState.cdp?.connectionState;
    if (conn === "reconnecting") {
      els.netPortBadge.textContent = "Retry…";
      els.netPortBadge.classList.add("is-warn");
    } else {
      els.netPortBadge.textContent = iosNetState.cdp?.hookMode === "runtime-hook" ? "Hook" : "CDP";
      els.netPortBadge.classList.add("is-cdp");
    }
    els.netPortBadge.dataset.tip = iosNetState.cdp?.target?.label || "Direct App CDP connected";
    els.netPortBadge.classList.remove("hidden");
  } else if (!isCdp && iosNetState.running && iosNetState.port) {
    els.netPortBadge.textContent = `:${iosNetState.port}`;
    els.netPortBadge.dataset.tip = `${iosNetState.service ? iosNetState.service + " proxy → " : ""}127.0.0.1:${iosNetState.port}`;
    els.netPortBadge.classList.remove("hidden");
  } else {
    els.netPortBadge.classList.add("hidden");
  }

  els.btnNetMitm.classList.toggle("hidden", isCdp);
  els.btnNetCa.classList.toggle("hidden", isCdp);
  els.netFocusBar.classList.toggle("hidden", isCdp);
  els.netCdpBar.classList.toggle("hidden", !isCdp);
  if (isCdp) {
    els.netCaBanner.classList.add("hidden");
  } else {
    els.netCaBanner.classList.toggle("hidden", !iosNetState.caBannerOpen);
  }

  els.netSourceSeg.querySelectorAll(".net-src-btn").forEach((b) => {
    const act = b.dataset.src === iosNetState.source;
    b.classList.toggle("active", act);
    b.setAttribute("aria-selected", String(act));
  });

  if (isCdp) {
    const hintEl = els.netCdpHint || els.netSourceHint;
    if (hintEl) {
      hintEl.classList.remove("is-live");
      if (iosNetState.running) {
        const conn = iosNetState.cdp?.connectionState;
        const modeLbl = iosNetState.cdp?.hookMode === "runtime-hook" ? "JS Hook" : "Native CDP";
        hintEl.textContent = conn === "reconnecting" ? "Reconnecting…" : `Live · ${modeLbl}`;
        if (conn === "connected") hintEl.classList.add("is-live");
      } else {
        hintEl.textContent = "Zero Proxy · Zero CA";
      }
    }
    const desiredVal =
      iosNetState.cdp?.target?.id ||
      (iosNetState.cdpTargets.some((t) => t.id === iosNetState.selectedCdpTargetId)
        ? iosNetState.selectedCdpTargetId
        : iosNetState.cdpTargets[0]?.id || "");
    iosNetState.selectedCdpTargetId = desiredVal;
    iosNetCdpTargetSelect.setOptions(buildIosCdpTargetOptions(), desiredVal);
  } else {
    const focusOn = iosNetState.captureMode === "focus" && iosNetState.focusDomains.length > 0;
    const bypassed = iosNetState.silencedCount > 0 ? ` · ${iosNetState.silencedCount} bypassed` : "";
    if (els.netSourceHint) {
      els.netSourceHint.classList.remove("is-live");
      els.netSourceHint.textContent = focusOn
        ? `Focus (${iosNetState.focusDomains.length})${bypassed}`
        : `All apps${bypassed}`;
      if (iosNetState.running && focusOn) els.netSourceHint.classList.add("is-live");
    }

    els.netModeToggle.querySelectorAll(".net-mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === (focusOn ? "focus" : "all"));
    });
    renderIosFocusDomainChips();
  }

  els.btnNetMitm.classList.toggle("active", iosNetState.mitmEnabled);
  els.btnNetMitm.textContent = iosNetState.mitmEnabled ? "MITM" : "Tunnel";
  els.netCaStatusPill.textContent = iosNetState.caInstalled
    ? "Trusted in Sim"
    : iosNetState.caReady
    ? "CA ready"
    : "Local CA";

  if (!els.networkDrawer.classList.contains("hidden")) {
    syncIosNetworkPoller();
  }
}

function stopIosNetworkPoller() {
  if (iosNetState.pollTimer) {
    clearInterval(iosNetState.pollTimer);
    iosNetState.pollTimer = null;
  }
}

function syncIosNetworkPoller() {
  stopIosNetworkPoller();
  if (!els.networkDrawer.classList.contains("hidden") && iosNetState.running) {
    iosNetState.pollTimer = setInterval(() => {
      if (!els.networkDrawer.classList.contains("hidden") && iosNetState.running && !iosNetState.polling) {
        pullIosNetworkList({ silent: true });
      }
    }, 1200);
  }
}

function syncIosNetworkFilterControls() {
  const query = els.netFilter.value.trim();
  els.btnNetFilterClear.classList.toggle("hidden", !query);
  els.btnNetRegex.classList.toggle("active", iosNetState.regexMode);
  els.btnNetRegex.setAttribute("aria-pressed", String(iosNetState.regexMode));
  els.btnNetInvert.classList.toggle("active", iosNetState.invertMode);
  els.btnNetInvert.setAttribute("aria-pressed", String(iosNetState.invertMode));
  els.btnNetErrOnly.classList.toggle("active", iosNetState.errorsOnly);
  els.btnNetErrOnly.setAttribute("aria-pressed", String(iosNetState.errorsOnly));

  const isAllTypes = iosNetState.resourceTypes.size === 0;
  els.netTypePills.querySelectorAll(".net-type-chip").forEach((chip) => {
    const rt = chip.dataset.rtype;
    const act = rt === "all" ? isAllTypes : iosNetState.resourceTypes.has(rt);
    chip.classList.toggle("active", act);
    chip.setAttribute("aria-pressed", String(act));
  });
}

function renderIosNetworkList({ force = false, forceScrollReset = false } = {}) {
  syncIosNetworkFilterControls();

  const query = els.netFilter.value.trim();
  const { visible, totalNonNoise, hiddenNoiseCount, highlightNeedle, invalidRegex } = filterAndSortNetworkEntries(
    iosNetState.entries,
    {
      hideNoise: iosNetState.hideNoise,
      resourceTypes: iosNetState.resourceTypes,
      method: iosNetState.method,
      statusClass: iosNetState.statusClass,
      errorsOnly: iosNetState.errorsOnly,
      query,
      regexMode: iosNetState.regexMode,
      invertMode: iosNetState.invertMode,
      sortBy: iosNetState.sortBy,
    }
  );

  iosNetState.visibleEntries = visible;
  iosNetState.hiddenNoiseCount = hiddenNoiseCount;

  const searchWrap = els.netFilter.closest(".net-search-wrap");
  if (searchWrap) searchWrap.classList.toggle("is-invalid", invalidRegex);

  els.netCountBadge.textContent = String(totalNonNoise);
  els.netMatchCount.textContent =
    visible.length === totalNonNoise ? String(visible.length) : `${visible.length}/${totalNonNoise}`;
  els.netMatchCount.dataset.tip =
    visible.length === totalNonNoise
      ? `${visible.length} request${visible.length === 1 ? "" : "s"}`
      : `Showing ${visible.length} of ${totalNonNoise} captured requests`;

  els.btnNetNoise.classList.toggle("active", iosNetState.hideNoise);
  els.netNoiseLabel.textContent =
    iosNetState.hideNoise && hiddenNoiseCount > 0
      ? `Clean · ${hiddenNoiseCount}`
      : iosNetState.hideNoise
      ? "Clean"
      : "Raw";

  const hasActiveFilter =
    Boolean(query) ||
    iosNetState.resourceTypes.size > 0 ||
    Boolean(iosNetState.method) ||
    iosNetState.statusClass !== "ALL" ||
    iosNetState.errorsOnly;

  const emptyKey = !visible.length
    ? `${iosNetState.source}:${iosNetState.running ? 1 : 0}:${iosNetState.captureMode}:${iosNetState.port || 0}:${iosNetState.cdpTargets.length}:${hasActiveFilter ? 1 : 0}:${invalidRegex ? 1 : 0}:${totalNonNoise}`
    : "";

  const fingerprint = computeNetworkListFingerprint(visible, { highlightNeedle, emptyKey });

  // Zero-flicker fast path: if visible rows didn't change, update selection class in place!
  if (!force && !forceScrollReset && fingerprint === iosNetState._lastRenderKey) {
    els.netList.querySelectorAll(".net-row").forEach((r) => {
      r.classList.toggle("selected", Number(r.dataset.netId) === iosNetState.selectedId);
    });
    return;
  }
  iosNetState._lastRenderKey = fingerprint;

  if (!visible.length) {
    let emptyMsg;
    if (invalidRegex) {
      emptyMsg = `Invalid regular expression in filter — fix the pattern or disable <code>.*</code> Regex mode.`;
    } else if (hasActiveFilter && totalNonNoise > 0) {
      emptyMsg = `No requests match the active filters (${totalNonNoise} captured). Click <strong>All</strong> or clear search to reset.`;
    } else if (iosNetState.source === "cdp") {
      if (iosNetState.running) {
        emptyMsg = `Connected to <strong>${iosNetState.cdp?.target?.label || "App CDP"}</strong> — trigger API calls in your app (Zero macOS Proxy, Zero CA).`;
      } else if (iosNetState.cdpTargets.length > 0) {
        emptyMsg = `Found <strong>${iosNetState.cdpTargets.length}</strong> Metro app target(s) — click <strong>Start</strong> to inspect decrypted HTTPS directly.`;
      } else {
        emptyMsg = `No Metro (:8081) target detected. Start Metro and open your React Native / Expo app in the Simulator, then click <strong>Refresh</strong>.`;
      }
    } else if (iosNetState.running) {
      emptyMsg =
        iosNetState.captureMode === "focus" && iosNetState.focusDomains.length > 0
          ? `Focus Proxy active (${iosNetState.service || "macOS"} :${iosNetState.port}) for <strong>${iosNetState.focusDomains.join(", ")}</strong> — other apps pass through untouched.`
          : `Proxy active (${iosNetState.service || "macOS"} → 127.0.0.1:${iosNetState.port}) — interact with your iOS app to capture traffic.`;
    } else {
      emptyMsg =
        "Add your API domain (e.g. <code>*.myapp.com</code>) or switch to <strong>App CDP</strong> for React Native / Expo, then click <strong>Start</strong>.";
    }
    els.netList.innerHTML = `<div class="log-empty">${emptyMsg}</div>`;
    return;
  }

  const prevScrollTop = els.netList.scrollTop;
  const nearBottom = els.netList.scrollHeight - els.netList.clientHeight - prevScrollTop < 44;

  const frag = document.createDocumentFragment();
  for (const e of visible) {
    const row = document.createElement("div");
    const isErr = e.sslError || e.state === "error" || e.status >= 400;
    const rType = classifyEntryResourceType(e);
    row.className = `net-row${isErr ? " is-err" : ""}${iosNetState.selectedId === e.id ? " selected" : ""}`;
    row.dataset.netId = String(e.id);
    row.setAttribute("role", "listitem");

    const top = document.createElement("div");
    top.className = "net-row-top";

    const methodEl = document.createElement("span");
    methodEl.className = `net-method m-${e.method}`;
    methodEl.textContent = e.method === "CONNECT" ? "TUN" : e.method;

    const statusEl = document.createElement("span");
    statusEl.className = `net-status ${netStatusBadgeClass(e)}`;
    statusEl.textContent = netStatusBadgeLabel(e);

    const hostEl = document.createElement("span");
    hostEl.className = "net-host";
    appendLogHighlighted(hostEl, e.host, highlightNeedle);

    const metricsEl = document.createElement("span");
    metricsEl.className = "net-metrics";
    metricsEl.textContent = `${formatDurationShort(e.durationMs)} · ${formatBytesShort(e.resSize)}`;

    top.append(methodEl, statusEl, hostEl, metricsEl);

    const bot = document.createElement("div");
    bot.className = "net-row-bot";

    const pathEl = document.createElement("span");
    pathEl.className = `net-path${e.sslError ? " ssl-warn" : ""}`;
    appendLogHighlighted(pathEl, e.sslError ? e.error || "TLS handshake rejected" : e.path || "/", highlightNeedle);

    const rTypeEl = document.createElement("span");
    rTypeEl.className = `net-rtype-tag rt-${rType}`;
    rTypeEl.textContent = RESOURCE_TYPE_SHORT[rType] || rType.toUpperCase();

    const timeEl = document.createElement("span");
    timeEl.className = "net-time";
    timeEl.textContent = e.time || "";

    bot.append(pathEl, rTypeEl, timeEl);
    row.append(top, bot);

    row.addEventListener("click", () => selectIosNetworkEntry(e.id));
    frag.appendChild(row);
  }

  els.netList.innerHTML = "";
  els.netList.appendChild(frag);
  if (forceScrollReset) {
    els.netList.scrollTop = iosNetState.sortBy === "time-asc" ? els.netList.scrollHeight : 0;
  } else if (iosNetState.sortBy === "time-asc" && nearBottom) {
    els.netList.scrollTop = els.netList.scrollHeight;
  } else if (iosNetState.sortBy === "time-desc" && prevScrollTop < 12) {
    els.netList.scrollTop = 0;
  } else {
    els.netList.scrollTop = prevScrollTop;
  }
}

function renderIosHeadersTable(title, headersObj) {
  const sec = document.createElement("div");
  sec.className = "net-kv-section";
  const h = document.createElement("div");
  h.className = "net-kv-title";
  h.textContent = title;
  sec.appendChild(h);

  const pairs = Object.entries(headersObj || {});
  if (!pairs.length) {
    const empty = document.createElement("div");
    empty.className = "net-kv-row";
    empty.innerHTML = `<span class="net-kv-key">(none)</span><span class="net-kv-val"></span>`;
    sec.appendChild(empty);
    return sec;
  }

  for (const [k, v] of pairs) {
    const row = document.createElement("div");
    row.className = "net-kv-row";
    const keyEl = document.createElement("span");
    keyEl.className = "net-kv-key";
    keyEl.textContent = k;
    const valEl = document.createElement("span");
    valEl.className = "net-kv-val";
    valEl.textContent = Array.isArray(v) ? v.join(", ") : String(v ?? "");
    row.append(keyEl, valEl);
    sec.appendChild(row);
  }
  return sec;
}

function renderIosNetworkDetail() {
  const entry = iosNetState.selectedDetail;
  if (!entry) {
    if (iosNetState.selectedId != null && iosNetState._detailPromise) {
      const summary = iosNetState.entries.find((x) => x.id === iosNetState.selectedId);
      if (summary) {
        els.netDetail.classList.remove("hidden");
        els.netSplit.classList.add("has-detail");
        els.netDetailMethod.className = `net-method m-${summary.method}`;
        els.netDetailMethod.textContent = summary.method === "CONNECT" ? "TUN" : summary.method;
        els.netDetailStatus.className = `net-status ${netStatusBadgeClass(summary)}`;
        els.netDetailStatus.textContent = netStatusBadgeLabel(summary);
        els.netDetailUrl.textContent = summary.url;
        els.netDetailUrl.title = summary.url;
        els.netDetailMeta.textContent = `${formatDurationShort(summary.durationMs)} · ${formatBytesShort(summary.resSize)}`;
        els.btnNetDetailFocus.classList.add("hidden");
        els.btnNetDetailCurl.classList.add("hidden");
        els.btnNetDetailBypass.classList.add("hidden");
        els.netDetailBody.innerHTML = `<pre class="net-code net-empty-body">Loading request details…</pre>`;
        return;
      }
    }
    els.netDetail.classList.add("hidden");
    els.netSplit.classList.remove("has-detail");
    return;
  }

  els.netDetail.classList.remove("hidden");
  els.netSplit.classList.add("has-detail");

  els.netDetailMethod.className = `net-method m-${entry.method}`;
  els.netDetailMethod.textContent = entry.method === "CONNECT" ? "TUN" : entry.method;
  els.netDetailStatus.className = `net-status ${netStatusBadgeClass(entry)}`;
  els.netDetailStatus.textContent = netStatusBadgeLabel(entry);
  els.netDetailUrl.textContent = entry.url;
  els.netDetailUrl.title = entry.url;
  els.netDetailMeta.textContent = `${formatDurationShort(entry.durationMs)} · ${formatBytesShort(entry.resSize)}`;

  const suggestedFocus = entry.suggestedFocus || entry.host;
  const showFocusBtn =
    iosNetState.source === "proxy" &&
    Boolean(suggestedFocus) &&
    !iosNetState.focusDomains.includes(suggestedFocus);
  els.btnNetDetailFocus.classList.toggle("hidden", !showFocusBtn);
  if (showFocusBtn) {
    els.btnNetDetailFocus.dataset.tip = `Focus proxy exclusively on ${suggestedFocus} (bypass all other apps)`;
  }
  els.btnNetDetailCurl.classList.toggle("hidden", !entry.curl);
  els.btnNetDetailBypass.classList.toggle(
    "hidden",
    iosNetState.source === "cdp" || (entry.protocol !== "https" && !entry.sslError)
  );

  els.netDetail.querySelectorAll(".net-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.ntab === iosNetState.detailTab);
  });

  els.netDetailBody.innerHTML = "";

  if (entry.sslError) {
    const card = document.createElement("div");
    card.className = "net-ssl-card";
    card.innerHTML = `
      <div class="net-ssl-title">HTTPS TLS Handshake Rejected (${entry.host})</div>
      <div class="net-ssl-msg">Either the client does not trust the local Simulator CA (e.g. a macOS host app or fresh simulator), or the iOS app enforces SSL Pinning for <code>${entry.host}</code>.</div>
      <div class="net-ssl-btns">
        <button type="button" class="log-primary-btn" data-ssl-action="ca">Install CA in Simulator</button>
        <button type="button" class="log-mini-btn" data-ssl-action="bypass">Bypass ${entry.host}</button>
      </div>
    `;
    card.querySelector('[data-ssl-action="ca"]').onclick = () => triggerInstallIosCa();
    card.querySelector('[data-ssl-action="bypass"]').onclick = () => bypassIosNetworkHost(entry.host);
    els.netDetailBody.appendChild(card);
  }

  const copyBodyText = async (txt, toastMsg = "Copied") => {
    if (!txt) return;
    const ok = await copyTextToClipboard(txt);
    showToast(ok ? toastMsg : "Copy failed — clipboard unavailable", ok ? 1800 : 2800);
  };

  if (iosNetState.detailTab === "response") {
    if (entry.error && !entry.resBody && !entry.resBodyDataUrl) {
      const pre = document.createElement("pre");
      pre.className = "net-code";
      pre.textContent = `Error: ${entry.error}`;
      els.netDetailBody.appendChild(pre);
    } else {
      renderNetworkBodyContent({
        container: els.netDetailBody,
        bodyText: entry.resBody || "",
        contentType: entry.contentType || "",
        truncated: Boolean(entry.resBodyTruncated),
        dataUrl: entry.resBodyDataUrl || "",
        mediaMime: entry.resMediaMime || "",
        isBinary: Boolean(entry.resBinary),
        byteSize: entry.resSize || 0,
        entryUrl: entry.url || "",
        emptyLabel: entry.state === "pending" ? "(Waiting for response…)" : "(Empty response body)",
        viewState: iosNetState.bodyViewState,
        onRerender: () => renderIosNetworkDetail(),
        onCopyText: copyBodyText,
      });
    }
  } else if (iosNetState.detailTab === "request") {
    renderNetworkBodyContent({
      container: els.netDetailBody,
      bodyText: entry.reqBody || "",
      contentType: getHeaderCaseInsensitive(entry.reqHeaders, "content-type"),
      truncated: Boolean(entry.reqBodyTruncated),
      dataUrl: entry.reqBodyDataUrl || "",
      mediaMime: entry.reqMediaMime || "",
      isBinary: Boolean(entry.reqBinary),
      byteSize: entry.reqSize || 0,
      entryUrl: entry.url || "",
      emptyLabel: "(Empty request body)",
      viewState: iosNetState.bodyViewState,
      onRerender: () => renderIosNetworkDetail(),
      onCopyText: copyBodyText,
    });
  } else {
    const rType = classifyEntryResourceType(entry);
    const reqHdrCount = Object.keys(entry.reqHeaders || {}).length;
    const resHdrCount = Object.keys(entry.resHeaders || {}).length;
    const bar = document.createElement("div");
    bar.className = "net-body-bar";
    const left = document.createElement("div");
    left.className = "net-body-bar-left";
    const meta = document.createElement("span");
    meta.className = "net-body-meta";
    meta.textContent = `Headers · ${reqHdrCount} req · ${resHdrCount} res`;
    left.appendChild(meta);
    const right = document.createElement("div");
    right.className = "net-body-bar-right";
    const copyHdrBtn = document.createElement("button");
    copyHdrBtn.type = "button";
    copyHdrBtn.className = "net-body-btn";
    copyHdrBtn.textContent = "Copy";
    copyHdrBtn.dataset.tip = "Copy General, Request & Response headers";
    copyHdrBtn.addEventListener("click", () =>
      copyBodyText(
        formatNetworkHeadersText(entry, {
          statusLabel: entry.status ? `${entry.status} ${entry.statusText || ""}`.trim() : entry.state,
          durationText: formatDurationShort(entry.durationMs),
          sizeText: formatBytesShort(entry.resSize),
        }),
        "Copied headers"
      )
    );
    right.appendChild(copyHdrBtn);
    bar.append(left, right);
    els.netDetailBody.appendChild(bar);

    els.netDetailBody.appendChild(
      renderIosHeadersTable("General", {
        URL: entry.url,
        Method: entry.method,
        Status: entry.status ? `${entry.status} ${entry.statusText || ""}`.trim() : entry.state,
        Type: `${RESOURCE_TYPE_SHORT[rType] || rType} (${rType})`,
        Duration: formatDurationShort(entry.durationMs),
        Size: formatBytesShort(entry.resSize),
        "Content-Type": entry.contentType || "(none)",
      })
    );
    els.netDetailBody.appendChild(renderIosHeadersTable("Request Headers", entry.reqHeaders));
    els.netDetailBody.appendChild(renderIosHeadersTable("Response Headers", entry.resHeaders));
  }
}

async function selectIosNetworkEntry(id, { preserveDetail = false } = {}) {
  const reqSeq = ++iosNetState._detailReqSeq;
  const switching = iosNetState.selectedId !== id || iosNetState.selectedDetail?.id !== id;
  iosNetState.selectedId = id;
  if (switching || !preserveDetail) {
    iosNetState.selectedDetail = null;
  }
  renderIosNetworkList();

  const fetchPromise = (async () => {
    try {
      const res = await callServer("app_network", {
        udid: state.activeDevice?.udid,
        action: "detail",
        source: iosNetState.source,
        id,
      });
      if (reqSeq !== iosNetState._detailReqSeq) return null;
      iosNetState.selectedDetail = res?.entry || null;
      return iosNetState.selectedDetail;
    } catch (e) {
      if (reqSeq !== iosNetState._detailReqSeq) return null;
      iosNetState.selectedDetail = null;
      showToast(e.message, 2600);
      return null;
    } finally {
      if (reqSeq === iosNetState._detailReqSeq) {
        iosNetState._detailPromise = null;
        renderIosNetworkDetail();
      }
    }
  })();

  iosNetState._detailPromise = fetchPromise;
  if (switching || !preserveDetail) {
    renderIosNetworkDetail();
  }
  return await fetchPromise;
}

async function getActiveIosNetworkDetail() {
  if (iosNetState.selectedId == null) return null;
  if (iosNetState._detailPromise) {
    await iosNetState._detailPromise;
  }
  if (iosNetState.selectedId == null) return null;
  if (!iosNetState.selectedDetail || iosNetState.selectedDetail.id !== iosNetState.selectedId) {
    await selectIosNetworkEntry(iosNetState.selectedId, { preserveDetail: true });
  }
  if (!iosNetState.selectedDetail || iosNetState.selectedDetail.id !== iosNetState.selectedId) return null;
  const summary = iosNetState.entries.find((x) => x.id === iosNetState.selectedId);
  const d = iosNetState.selectedDetail;
  const needsFresh =
    summary &&
    ((d.state === "pending" && summary.state !== "pending") ||
      (summary.hasResBody && !d.resBody && !d.resBodyDataUrl) ||
      (summary.hasReqBody && !d.reqBody && !d.reqBodyDataUrl) ||
      (summary.hasMediaPreview && !d.resBodyDataUrl));
  if (needsFresh) {
    await selectIosNetworkEntry(iosNetState.selectedId, { preserveDetail: true });
  }
  return iosNetState.selectedDetail && iosNetState.selectedDetail.id === iosNetState.selectedId
    ? iosNetState.selectedDetail
    : null;
}

async function pullIosNetworkList({ silent = false } = {}) {
  if (iosNetState.polling) return;
  iosNetState.polling = true;
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "list",
      source: iosNetState.source,
      hideNoise: false,
      limit: 500,
    });
    applyIosNetworkStatus(res);
    iosNetState.entries = res?.entries || [];
    renderIosNetworkList();
    if (
      iosNetState.selectedId != null &&
      !iosNetState._detailPromise &&
      iosNetState.selectedDetail?.id === iosNetState.selectedId
    ) {
      const updated = iosNetState.entries.find((x) => x.id === iosNetState.selectedId);
      const d = iosNetState.selectedDetail;
      if (
        updated &&
        ((d.state === "pending" && updated.state !== "pending") ||
          (updated.hasResBody && !d.resBody && !d.resBodyDataUrl) ||
          (updated.hasReqBody && !d.reqBody && !d.reqBodyDataUrl) ||
          (updated.hasMediaPreview && !d.resBodyDataUrl))
      ) {
        selectIosNetworkEntry(iosNetState.selectedId, { preserveDetail: true });
      }
    }
  } catch (e) {
    if (!silent) showToast(e.message, 2800);
  } finally {
    iosNetState.polling = false;
  }
}

async function switchIosNetworkSource(nextSource) {
  const src = nextSource === "cdp" ? "cdp" : "proxy";
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "set_source",
      source: src,
    });
    ++iosNetState._detailReqSeq;
    iosNetState._detailPromise = null;
    iosNetState.selectedId = null;
    iosNetState.selectedDetail = null;
    applyIosNetworkStatus(res);
    renderIosNetworkDetail();
    await pullIosNetworkList({ silent: true });
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function refreshIosCdpTargets({ silent = false } = {}) {
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "list_cdp_targets",
    });
    applyIosNetworkStatus(res);
    renderIosNetworkList();
    if (!silent) {
      const cnt = res?.targets?.length || 0;
      showToast(
        cnt > 0 ? `Found ${cnt} Metro CDP target${cnt > 1 ? "s" : ""}` : "No Metro (:8081) target found",
        2200
      );
    }
  } catch (e) {
    if (!silent) showToast(e.message, 2800);
  }
}

async function addIosFocusDomain(rawPattern) {
  const pat = String(rawPattern || "").trim();
  if (!pat) return;
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "add_focus",
      pattern: pat,
      switchToFocus: true,
    });
    applyIosNetworkStatus(res);
    renderIosNetworkDetail();
    showToast(`Focused on ${pat} — other apps bypass proxy silently`, 2600);
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function removeIosFocusDomain(pat) {
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "remove_focus",
      pattern: pat,
    });
    applyIosNetworkStatus(res);
    renderIosNetworkDetail();
    showToast(`Removed ${pat} from Focus allowlist`, 2000);
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function setIosProxyCaptureMode(mode) {
  if (mode === "focus" && !iosNetState.focusDomains.length) {
    els.netFocusInput.focus();
    showToast("Add an API domain (e.g. *.myapp.com) first to enable Focus mode", 2800);
    return;
  }
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "set_capture_mode",
      captureMode: mode,
    });
    applyIosNetworkStatus(res);
    renderIosNetworkList();
    showToast(
      mode === "focus"
        ? `Focus mode — only capturing ${iosNetState.focusDomains.join(", ")}`
        : "All apps mode (Apple/social domains stay bypassed)",
      2400
    );
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function toggleIosNetworkCapture() {
  if (iosNetState.running) {
    try {
      const res = await callServer("app_network", {
        udid: state.activeDevice?.udid,
        action: "stop",
        source: iosNetState.source,
      });
      applyIosNetworkStatus(res);
      stopIosNetworkPoller();
      showToast(
        iosNetState.source === "cdp"
          ? "Disconnected App CDP inspector"
          : "Network capture stopped — macOS proxy restored"
      );
    } catch (e) {
      showToast(e.message, 3200);
    }
    return;
  }

  if (iosNetState.source === "cdp") {
    try {
      showToast("Connecting directly to Metro App CDP…", 1600);
      const res = await callServer("app_network", {
        udid: state.activeDevice?.udid,
        action: "start",
        source: "cdp",
        targetId: iosNetState.selectedCdpTargetId || undefined,
      });
      applyIosNetworkStatus(res);
      pullIosNetworkList({ silent: true });
      const tgt = res?.cdp?.target?.label || "App CDP";
      const modeLbl = res?.cdp?.hookMode === "runtime-hook" ? "JS Hook" : "CDP Network";
      showToast(`Connected to ${tgt} (${modeLbl} · No Proxy)`, 2800);
    } catch (e) {
      showToast(e.message, 4200);
    }
    return;
  }

  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "start",
      source: "proxy",
      mitm: iosNetState.mitmEnabled,
    });
    applyIosNetworkStatus(res);
    pullIosNetworkList({ silent: true });
    const scopeLbl =
      res.captureMode === "focus" && res.focusDomains?.length
        ? `Focus: ${res.focusDomains.join(", ")}`
        : res.caAutoInstalled
        ? "CA trusted in Sim"
        : "HTTP + HTTPS";
    showToast(`Capturing via ${res.service || "macOS"} :${res.port} · ${scopeLbl}`, 2800);
  } catch (e) {
    showToast(e.message, 3400);
  }
}

async function triggerInstallIosCa() {
  if (!state.activeDevice || state.activeDevice.state !== "Booted") {
    showToast("Boot an iOS Simulator first to install the CA", 2600);
    return;
  }
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice.udid,
      action: "install_ca",
    });
    applyIosNetworkStatus(res);
    showToast(`Trusted Root CA in ${state.activeDevice.name} keychain`, 2600);
  } catch (e) {
    showToast(e.message, 3400);
  }
}

async function bypassIosNetworkHost(host) {
  if (!host) return;
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "bypass_host",
      host,
    });
    applyIosNetworkStatus(res);
    showToast(`Bypassed MITM for ${host} (direct TLS tunnel)`);
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function attachIosNetworkToChat(entry = null) {
  const canCtx = Boolean(state.capabilities?.updateModelContext);
  const devName = state.activeDevice?.name || "iOS Simulator";
  if (entry) {
    const payload = buildNetworkEntryAttachPayload(entry, {
      platformLabel: "iOS Simulator",
      deviceName: devName,
      statusLabel: netStatusBadgeLabel(entry),
      durationText: formatDurationShort(entry.durationMs),
      sizeText: formatBytesShort(entry.resSize),
    });
    if (!canCtx) {
      const ok = await copyTextToClipboard(payload.text);
      showToast(
        ok
          ? "Copied request — open iOS Simulator in chat side pane to attach directly"
          : "Chat attachment unavailable in this view",
        2800
      );
      return;
    }
    try {
      const content = [];
      let imageResource = null;
      if (
        entry.resBodyDataUrl &&
        (entry.resMediaMime === "image/png" || entry.resMediaMime === "image/jpeg")
      ) {
        try {
          const saved = await callServer("app_save_component_snapshot", {
            base64: entry.resBodyDataUrl,
            mimeType: entry.resMediaMime,
            label: payload.label,
          });
          if (saved?.uri) imageResource = saved;
        } catch {
          // Attach text metadata even if image snapshot exceeds limit
        }
      }
      const uiMeta = {
        label: payload.label,
        description: payload.description,
        ...(imageResource ? { group: { label: payload.label } } : {}),
      };
      content.push({
        type: "text",
        text: payload.text,
        _meta: { "com.google.antigravity/ui": uiMeta },
      });
      if (imageResource?.uri) {
        const ext = imageResource.mimeType === "image/jpeg" ? "jpg" : "png";
        content.push({
          type: "resource_link",
          uri: imageResource.uri,
          name: `response-image-${entry.id}.${ext}`,
          title: `Image: ${payload.label}`,
          mimeType: imageResource.mimeType,
          _meta: { "com.google.antigravity/ui": { label: `Image: ${payload.label}`, group: { label: payload.label } } },
        });
      }
      await app.updateModelContext({ content });
      showToast(imageResource ? "Attached request, response & image to chat" : "Attached request & response to chat");
    } catch (e) {
      showToast(`Attach failed: ${e?.message || e}`, 3000);
    }
    return;
  }

  const targetList = iosNetState.visibleEntries.length ? iosNetState.visibleEntries : iosNetState.entries;
  if (!targetList.length) {
    showToast("No captured requests to attach", 2000);
    return;
  }
  const lines = targetList
    .slice(-80)
    .map(
      (e) =>
        `[${e.time}] ${e.method} ${netStatusBadgeLabel(e)} ${e.url} (${formatDurationShort(e.durationMs)}, ${formatBytesShort(e.resSize)})${e.error ? ` — ${e.error}` : ""}`
    )
    .join("\n");
  const text = `iOS Simulator Network Traffic (${devName}, ${targetList.length} requests):\n\`\`\`\n${lines.slice(-16000)}\n\`\`\``;
  if (!canCtx) {
    const ok = await copyTextToClipboard(text);
    showToast(
      ok
        ? "Copied traffic summary — open iOS Simulator in chat side pane to attach directly"
        : "Chat attachment unavailable in this view",
      2800
    );
    return;
  }
  try {
    await app.updateModelContext({
      content: [
        {
          type: "text",
          text,
          _meta: {
            "com.google.antigravity/ui": {
              label: `iOS Network (${targetList.length})`,
              description: `${targetList.length} captured requests on ${devName}`,
            },
          },
        },
      ],
    });
    showToast(`Attached ${targetList.length} requests to chat`);
  } catch (e) {
    showToast(`Attach failed: ${e?.message || e}`, 3000);
  }
}

function setNetworkDrawerOpen(open) {
  if (open) setActiveDrawer("network", { forceOpen: true });
  else if (state.activeDrawer === "network") setActiveDrawer(null);
}

els.btnNetwork.addEventListener("click", () => {
  setActiveDrawer("network");
});
els.btnProfiler?.addEventListener("click", () => {
  setActiveDrawer("profiler");
});
els.btnData?.addEventListener("click", () => {
  setActiveDrawer("data");
});
els.profHudPill?.addEventListener("click", () => {
  setActiveDrawer("profiler", { forceOpen: true });
});

if (els.profilerDrawer) {
  profilerCtrl = createProfilerController({
    platform: "ios",
    container: els.profilerDrawer,
    hudEl: els.profHudPill,
    createAgySelect,
    callProfiler: (action, payload = {}) =>
      callServer("app_profiler", {
        udid: state.activeDevice?.udid || undefined,
        action,
        ...payload,
      }),
    getCorrelatedEvents: () => {
      const evts = [];
      for (const e of (iosNetState.entries || []).slice(-60)) {
        const ts = e.startedAt || e.timestamp;
        if (!ts) continue;
        if (e.error || (e.status && e.status >= 400)) {
          evts.push({ ts, kind: "error", label: `${e.method || "REQ"} ${e.status || "ERR"}` });
        } else if (e.durationMs >= 1000) {
          evts.push({ ts, kind: "warn", label: `Slow ${e.durationMs}ms` });
        }
      }
      return evts;
    },
    onAttachToChat: async (payload) => {
      if (!payload?.text) return;
      const canCtx = Boolean(state.capabilities?.updateModelContext);
      if (!canCtx) {
        const ok = await copyTextToClipboard(payload.text);
        showToast(ok ? "Copied profiler report — paste into chat" : "Chat attachment unavailable", 2600);
        return;
      }
      try {
        await app.updateModelContext({
          content: [
            {
              type: "text",
              text: payload.text,
              _meta: {
                "com.google.antigravity/ui": {
                  label: payload.label || "iOS Profiler",
                  description: payload.description || "Hardware & app performance report",
                },
              },
            },
          ],
        });
        showToast(`Attached ${payload.label || "Profiler report"} to chat`);
      } catch (err) {
        showToast(`Attach failed: ${err?.message || err}`, 3000);
      }
    },
    onOpenExternalUrl: (url) => {
      if (typeof app.openLink === "function") app.openLink({ url }).catch(() => {});
      else window.open(url, "_blank", "noopener,noreferrer");
    },
    onLiveChange: (live) => {
      els.dockProfDot?.classList.toggle("hidden", !live);
      els.profRailDot?.classList.toggle("hidden", !live);
    },
    showToast,
  });
}

if (els.dataDrawer) {
  dataCtrl = createDataInspectorController({
    platform: "ios",
    container: els.dataDrawer,
    createAgySelect,
    callData: (action, payload = {}) =>
      callServer("app_data", {
        udid: state.activeDevice?.udid || undefined,
        action,
        ...payload,
      }),
    onBadgeChange: (count) => {
      if (!els.dataCountBadge) return;
      els.dataCountBadge.textContent = String(count || 0);
      els.dataCountBadge.classList.toggle("hidden", !count);
    },
    onAttachToChat: async (payload) => {
      if (!payload?.text) return;
      const canCtx = Boolean(state.capabilities?.updateModelContext);
      if (!canCtx) {
        const ok = await copyTextToClipboard(payload.text);
        showToast(ok ? "Copied data snapshot — paste into chat" : "Chat attachment unavailable", 2600);
        return;
      }
      try {
        await app.updateModelContext({
          content: [
            {
              type: "text",
              text: payload.text,
              _meta: {
                "com.google.antigravity/ui": {
                  label: payload.label || "iOS Data",
                  description: payload.description || "App SQLite / Key-Value Storage",
                },
              },
            },
          ],
        });
        showToast(`Attached ${payload.label || "Data"} to chat`);
      } catch (err) {
        showToast(`Attach failed: ${err?.message || err}`, 3000);
      }
    },
    showToast,
  });
}
els.btnNetToggle.addEventListener("click", toggleIosNetworkCapture);
els.netSourceSeg.querySelectorAll(".net-src-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.src !== iosNetState.source) switchIosNetworkSource(btn.dataset.src);
  });
});
els.netModeToggle.querySelectorAll(".net-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => setIosProxyCaptureMode(btn.dataset.mode));
});
const submitIosFocusInput = () => {
  const v = els.netFocusInput.value.trim();
  if (!v) return;
  els.netFocusInput.value = "";
  addIosFocusDomain(v);
};
els.btnNetFocusAdd.addEventListener("click", submitIosFocusInput);
els.netFocusInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitIosFocusInput();
  }
});
els.btnNetCdpRefresh.addEventListener("click", () => refreshIosCdpTargets({ silent: false }));
els.btnNetDetailFocus.addEventListener("click", () => {
  const pat = iosNetState.selectedDetail?.suggestedFocus || iosNetState.selectedDetail?.host;
  if (pat) addIosFocusDomain(pat);
});
els.btnNetMitm.addEventListener("click", async () => {
  const next = !iosNetState.mitmEnabled;
  try {
    const res = await callServer("app_network", {
      udid: state.activeDevice?.udid,
      action: "set_mitm",
      mitm: next,
    });
    applyIosNetworkStatus(res);
    showToast(next ? "HTTPS MITM decryption enabled" : "Tunnel-only mode enabled (no HTTPS decryption)");
  } catch (e) {
    showToast(e.message, 2800);
  }
});
els.btnNetCa.addEventListener("click", () => {
  iosNetState.caBannerOpen = !iosNetState.caBannerOpen;
  els.btnNetCa.classList.toggle("active", iosNetState.caBannerOpen);
  els.netCaBanner.classList.toggle("hidden", !iosNetState.caBannerOpen);
});
els.btnNetInstallCa.addEventListener("click", triggerInstallIosCa);
els.btnNetClear.addEventListener("click", async () => {
  await callServer("app_network", {
    udid: state.activeDevice?.udid,
    action: "clear",
    source: iosNetState.source,
  }).catch(() => {});
  ++iosNetState._detailReqSeq;
  iosNetState._detailPromise = null;
  iosNetState.entries = [];
  iosNetState.visibleEntries = [];
  iosNetState.selectedId = null;
  iosNetState.selectedDetail = null;
  iosNetState._lastRenderKey = "";
  renderIosNetworkList({ force: true });
  renderIosNetworkDetail();
  showToast("Cleared network capture");
});
els.btnNetAttach.addEventListener("click", async () => {
  const entry = iosNetState.selectedId != null ? await getActiveIosNetworkDetail() : null;
  await attachIosNetworkToChat(entry);
});

// Instant 0ms client-side filter & sort handlers (immune to live-poll races)
els.netFilter.addEventListener("input", () => {
  renderIosNetworkList();
});
els.netFilter.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    els.netFilter.value = "";
    renderIosNetworkList();
  }
});
els.btnNetFilterClear.addEventListener("click", () => {
  els.netFilter.value = "";
  renderIosNetworkList();
  els.netFilter.focus();
});
els.btnNetRegex.addEventListener("click", () => {
  iosNetState.regexMode = !iosNetState.regexMode;
  renderIosNetworkList();
});
els.btnNetInvert.addEventListener("click", () => {
  iosNetState.invertMode = !iosNetState.invertMode;
  renderIosNetworkList();
});

els.netTypePills.querySelectorAll(".net-type-chip").forEach((chip) => {
  chip.addEventListener("click", (ev) => {
    const rt = chip.dataset.rtype;
    if (rt === "all") {
      iosNetState.resourceTypes.clear();
    } else if (ev.metaKey || ev.ctrlKey) {
      if (iosNetState.resourceTypes.has(rt)) iosNetState.resourceTypes.delete(rt);
      else iosNetState.resourceTypes.add(rt);
    } else if (iosNetState.resourceTypes.size === 1 && iosNetState.resourceTypes.has(rt)) {
      iosNetState.resourceTypes.clear();
    } else {
      iosNetState.resourceTypes = new Set([rt]);
    }
    renderIosNetworkList();
  });
});

els.netTypePills.addEventListener(
  "wheel",
  (ev) => {
    if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && els.netTypePills.scrollWidth > els.netTypePills.clientWidth) {
      els.netTypePills.scrollLeft += ev.deltaY;
      ev.preventDefault();
    }
  },
  { passive: false }
);

els.btnNetErrOnly.addEventListener("click", () => {
  iosNetState.errorsOnly = !iosNetState.errorsOnly;
  renderIosNetworkList();
});

els.btnNetNoise.addEventListener("click", () => {
  iosNetState.hideNoise = !iosNetState.hideNoise;
  renderIosNetworkList();
});

els.netDetail.querySelectorAll(".net-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    iosNetState.detailTab = tab.dataset.ntab;
    renderIosNetworkDetail();
  });
});
els.btnNetDetailClose.addEventListener("click", () => {
  ++iosNetState._detailReqSeq;
  iosNetState._detailPromise = null;
  iosNetState.selectedId = null;
  iosNetState.selectedDetail = null;
  renderIosNetworkList();
  renderIosNetworkDetail();
});
els.btnNetDetailCurl.addEventListener("click", async () => {
  const entry = await getActiveIosNetworkDetail();
  if (!entry?.curl) {
    showToast("No cURL command available for this request", 2000);
    return;
  }
  const ok = await copyTextToClipboard(entry.curl);
  showToast(ok ? "Copied cURL command" : "Failed to copy cURL command", ok ? 1800 : 2800);
});
els.btnNetDetailBypass.addEventListener("click", () => {
  if (iosNetState.selectedDetail?.host) bypassIosNetworkHost(iosNetState.selectedDetail.host);
});
els.btnNetDetailAttach.addEventListener("click", async () => {
  const entry = await getActiveIosNetworkDetail();
  if (!entry) {
    showToast("Select a request first", 1800);
    return;
  }
  await attachIosNetworkToChat(entry);
});

els.reloadAppsBtn.addEventListener("click", () => refreshState(state.activeDevice?.udid));

els.openUrlBtn.addEventListener("click", async () => {
  const url = els.deepLinkInput.value.trim();
  if (!url) return;
  try {
    await interact("open_url", { url });
    showToast(`Opened ${url}`);
    els.deepLinkInput.value = "";
  } catch (e) {
    showToast(e.message, 3200);
  }
});

els.deepLinkInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") els.openUrlBtn.click();
});

els.btnShot.addEventListener("click", async () => {
  try {
    const res = await interact("save_screenshot");
    const saved = res.result?.savedPath || "screenshot.png";
    const folderLabel = state.settings?.screenshotDirDisplay || "~/Desktop";
    showToast(`Saved ${saved.split("/").pop()} to ${folderLabel}`, 3000);
  } catch (e) {
    showToast(e.message, 3000);
  }
});

// =============================================================================
// Settings Drawer & Keyboard Shortcuts Reference
// =============================================================================
const IOS_SHORTCUTS = [
  { group: "Device" },
  { label: "Home", kbd: "⌘⇧H" },
  { label: "Lock / Wake", kbd: "⌘L" },
  { label: "Rotate Left", kbd: "⌘←" },
  { label: "Rotate Right", kbd: "⌘→" },
  { label: "Dark / Light Mode", kbd: "⌘⇧A" },
  { group: "Audio" },
  { label: "Volume Up", kbd: "⌘↑" },
  { label: "Volume Down", kbd: "⌘↓" },
  { label: "Ring / Silent", kbd: "⌘⇧M" },
  { group: "Tools" },
  { label: "Inspect UI", kbd: "⌘⇧C" },
  { label: "Apps & Deep Links", kbd: "⌘⇧P" },
  { label: "Simulator Logs", kbd: "⌘⇧L" },
  { label: "Network Inspector", kbd: "⌘⇧N" },
  { label: "Hardware Profiler", kbd: "⌘⇧O" },
  { label: "App Data (SQLite & Storage)", kbd: "⌘⇧Y" },
  { label: "Take Screenshot", kbd: "⌘S" },
  { label: "9:41 Status Bar", kbd: "⌘⇧B" },
  { label: "Attach Chat Context", kbd: "⌘⇧K" },
  { label: "Settings & Shortcuts", kbd: "⌘," },
  { label: "Expand / Collapse Rail", kbd: "⌘\\" },
  { group: "Visual Review (Inspector)" },
  { label: "Comment on selected element", kbd: "C" },
  { label: "Add selected element to chat", kbd: "⌘L" },
  { label: "Measure distance (Figma guides)", kbd: "Hold ⌥" },
  { label: "Region / area comment", kbd: "⇧ + Drag" },
];

let iosShortcutsRendered = false;
function renderShortcutsGrid() {
  if (!els.shortcutsGrid || iosShortcutsRendered) return;
  iosShortcutsRendered = true;
  els.shortcutsGrid.innerHTML = "";
  for (const item of IOS_SHORTCUTS) {
    if (item.group) {
      const h = document.createElement("div");
      h.className = "kbd-group-title";
      h.textContent = item.group;
      els.shortcutsGrid.appendChild(h);
      continue;
    }
    const row = document.createElement("div");
    row.className = "kbd-row";
    const lbl = document.createElement("span");
    lbl.className = "kbd-row-label";
    lbl.textContent = item.label;
    const pill = document.createElement("kbd");
    pill.className = "kbd-pill";
    renderKeycaps(pill, item.kbd);
    row.append(lbl, pill);
    els.shortcutsGrid.appendChild(row);
  }
}

function applySettingsState(settings) {
  if (!settings) return;
  state.settings = settings;
  const shotDisplay = settings.screenshotDirDisplay || settings.screenshotDir || "~/Desktop";
  if (els.settingShotDir && document.activeElement !== els.settingShotDir) {
    els.settingShotDir.value = shotDisplay;
  }
  if (els.btnShot) {
    els.btnShot.dataset.tip = `Save PNG screenshot (${shotDisplay})`;
  }
  updateCtrl?.applySettings(settings);
}

async function loadCaptureSettings() {
  try {
    const res = await callServer("app_interact", { action: "get_settings" });
    const settings = res?.result?.settings || res?.settings;
    if (settings) applySettingsState(settings);
  } catch {
    // ignore
  }
}

async function saveCaptureSettings(patch, toastMsg = "Screenshot folder saved") {
  try {
    const res = await callServer("app_interact", { action: "save_settings", payload: patch });
    const settings = res?.result?.settings || res?.settings;
    if (settings) applySettingsState(settings);
    if (toastMsg) showToast(toastMsg, 2000);
  } catch (e) {
    showToast(e.message, 3200);
  }
}

async function browseCaptureFolder() {
  const currentPath = els.settingShotDir?.value?.trim() || state.settings?.screenshotDir;
  try {
    const res = await callServer("app_interact", {
      action: "pick_folder",
      payload: { prompt: "Choose folder for iOS Simulator screenshots", defaultDir: currentPath },
    });
    const picked = res?.result || res;
    if (picked?.cancelled || !picked?.path) return;
    if (els.settingShotDir) els.settingShotDir.value = picked.displayPath || picked.path;
    await saveCaptureSettings(
      { screenshotDir: picked.path },
      `Screenshots folder → ${picked.displayPath || picked.path}`
    );
  } catch (e) {
    showToast(e.message, 3200);
  }
}

async function openCaptureFolder() {
  const target = els.settingShotDir?.value?.trim() || state.settings?.screenshotDir;
  try {
    await callServer("app_interact", { action: "open_folder", payload: { path: target } });
  } catch (e) {
    showToast(e.message, 3000);
  }
}

els.btnSettings?.addEventListener("click", () => setActiveDrawer("settings"));
els.btnBrowseShotDir?.addEventListener("click", browseCaptureFolder);
els.btnOpenShotDir?.addEventListener("click", openCaptureFolder);
els.btnResetShotDir?.addEventListener("click", () => {
  const def = state.settings?.defaultDirDisplay || "~/Desktop";
  if (els.settingShotDir) els.settingShotDir.value = def;
  saveCaptureSettings({ screenshotDir: "" }, `Screenshots folder reset to ${def}`);
});
els.btnSaveSettings?.addEventListener("click", () => {
  saveCaptureSettings({ screenshotDir: els.settingShotDir?.value?.trim() ?? "" });
});
els.settingShotDir?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    els.btnSaveSettings?.click();
    els.settingShotDir.blur();
  }
});

els.btnStatusBar.addEventListener("click", async () => {
  state.statusBarClean = !state.statusBarClean;
  els.btnStatusBar.classList.toggle("active", state.statusBarClean);
  try {
    await interact(state.statusBarClean ? "status_bar_screenshot" : "status_bar_clear");
    showToast(state.statusBarClean ? "Status bar set to 9:41 · 100%" : "Status bar restored");
  } catch (e) {
    showToast(e.message);
  }
});

els.btnAttachCtx.addEventListener("click", async () => {
  if (!state.activeDevice || !state.capabilities?.updateModelContext) return;
  const dev = state.activeDevice;
  const ctxText = `Active iOS Simulator: ${dev.name} (${dev.runtime}, state=${dev.state}, udid=${dev.udid}, screen=${state.display?.width}x${state.display?.height}pt ${state.display?.orientation}).`;
  try {
    const blocks = [];
    const deviceLabel = `Simulator: ${dev.name}`;
    const hasComponents = state.attachedElements.length > 0;
    const groupLabel = hasComponents
      ? `iOS Simulator + ${state.attachedElements.length} component${state.attachedElements.length > 1 ? "s" : ""}`
      : deviceLabel;

    blocks.push({
      type: "text",
      text: ctxText,
      _meta: {
        "com.google.antigravity/ui": {
          label: deviceLabel,
          description: `${dev.runtime} · ${state.display?.width}×${state.display?.height}pt`,
          ...(hasComponents ? { group: { label: groupLabel } } : {}),
        },
      },
    });

    state.attachedElements.forEach((item, idx) => {
      blocks.push({
        type: "text",
        text: buildComponentMarkdown(item, idx + 1),
        _meta: {
          "com.google.antigravity/ui": {
            label: item.pillLabel,
            description: item.pillDesc,
            group: { label: groupLabel },
          },
        },
      });
      if (item.snapshotUri) {
        blocks.push({
          type: "resource_link",
          uri: item.snapshotUri,
          name: `ios-component-${item.snapshotId || idx + 1}.png`,
          title: `Preview: ${item.pillLabel}`,
          description: `Cropped PNG screenshot of ${item.pillLabel}`,
          mimeType: "image/png",
          _meta: {
            "com.google.antigravity/ui": {
              label: `Preview: ${item.pillLabel}`,
              group: { label: groupLabel },
            },
          },
        });
      }
    });

    await app.updateModelContext({ content: blocks });
    showToast(
      hasComponents
        ? `Attached simulator + ${state.attachedElements.length} component(s) to chat`
        : "Attached simulator context to chat"
    );
  } catch (e) {
    showToast(e.message);
  }
});

async function sendInputText() {
  const txt = els.typeInput.value;
  if (!txt) return;
  els.typeInput.value = "";
  try {
    await interact("type", { text: txt });
  } catch (e) {
    try {
      await interact("clipboard", { text: txt });
      await interact("key", { keycode: 25, modifiers: [227] });
      showToast("Pasted via iOS clipboard");
    } catch (e2) {
      showToast(e2.message || e.message, 3200);
    }
  }
}

els.typeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    sendInputText();
  }
});

els.btnPasteSim.addEventListener("click", async () => {
  const txt = els.typeInput.value;
  if (!txt) {
    showToast("Enter text in the input bar first");
    return;
  }
  els.typeInput.value = "";
  try {
    await interact("clipboard", { text: txt });
    await interact("key", { keycode: 25, modifiers: [227] });
    showToast("Pasted into simulator");
  } catch (e) {
    showToast(e.message, 3000);
  }
});

els.btnBackspace.addEventListener("click", () => {
  if (sendLiveKey(2, 42)) return;
  interact("key", { key: "backspace" }).catch((e) => showToast(e.message));
});

els.btnReturn.addEventListener("click", async () => {
  if (els.typeInput.value) {
    await sendInputText();
  }
  if (sendLiveKey(2, 40)) return;
  await interact("key", { key: "return" }).catch((e) => showToast(e.message));
});

window.addEventListener("resize", fitViewport);
if (typeof ResizeObserver !== "undefined" && els.stageCanvasArea) {
  const ro = new ResizeObserver(() => fitViewport());
  ro.observe(els.stageCanvasArea);
}

// =============================================================================
// Floating Minimal Tooltip (agy-powertools .pt-tip-pop style)
// =============================================================================
(() => {
  const pop = els.uiTipPop;
  if (!pop) return;

  let activeTarget = null;
  let showTimer = null;
  let lastHideTs = 0;

  function hideTip() {
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    if (pop.dataset.open === "true") {
      pop.removeAttribute("data-open");
      pop.setAttribute("aria-hidden", "true");
      lastHideTs = performance.now();
    }
    activeTarget = null;
  }

  function positionTip(target) {
    const tipText = target.dataset.tip;
    if (!tipText) {
      hideTip();
      return;
    }

    pop.textContent = "";
    const textSpan = document.createElement("span");
    textSpan.textContent = tipText;
    pop.appendChild(textSpan);

    const kbd = target.dataset.kbd;
    if (kbd) {
      const kbdSpan = document.createElement("span");
      kbdSpan.className = "ui-tip-kbd";
      renderKeycaps(kbdSpan, kbd);
      pop.appendChild(kbdSpan);
    }

    const r = target.getBoundingClientRect();
    const tr = pop.getBoundingClientRect();
    const pad = 8;
    const gap = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let x;
    let y;

    if (target.closest(".action-rail")) {
      x = r.left - tr.width - gap;
      y = r.top + (r.height - tr.height) / 2;
    } else if (target.closest(".topbar")) {
      x = r.left + (r.width - tr.width) / 2;
      y = r.bottom + gap;
    } else if (target.closest(".input-bar") || target.closest(".inspector-dock")) {
      x = r.left + (r.width - tr.width) / 2;
      y = r.top - tr.height - gap;
    } else if (r.top > tr.height + gap + pad) {
      x = r.left + (r.width - tr.width) / 2;
      y = r.top - tr.height - gap;
    } else {
      x = r.left + (r.width - tr.width) / 2;
      y = r.bottom + gap;
    }

    x = Math.max(pad, Math.min(vw - tr.width - pad, x));
    y = Math.max(pad, Math.min(vh - tr.height - pad, y));

    pop.style.left = `${Math.round(x)}px`;
    pop.style.top = `${Math.round(y)}px`;
    pop.dataset.open = "true";
    pop.setAttribute("aria-hidden", "false");
  }

  function scheduleTip(target, immediate = false) {
    if (!target || !target.dataset?.tip) {
      hideTip();
      return;
    }
    if (activeTarget === target && pop.dataset.open === "true") {
      positionTip(target);
      return;
    }
    activeTarget = target;
    if (showTimer) {
      clearTimeout(showTimer);
      showTimer = null;
    }
    const warm = immediate || pop.dataset.open === "true" || performance.now() - lastHideTs < 240;
    if (warm) {
      positionTip(target);
    } else {
      showTimer = setTimeout(() => {
        showTimer = null;
        if (activeTarget === target && target.isConnected) {
          positionTip(target);
        }
      }, 170);
    }
  }

  document.addEventListener("pointerover", (e) => {
    const target = e.target instanceof Element ? e.target.closest("[data-tip]") : null;
    if (!target || (target.closest(".action-rail.expanded") && target.classList.contains("rail-btn"))) {
      hideTip();
      return;
    }
    scheduleTip(target);
  });

  document.addEventListener("pointerout", (e) => {
    if (!activeTarget) return;
    const related = e.relatedTarget instanceof Element ? e.relatedTarget.closest("[data-tip]") : null;
    if (related === activeTarget) return;
    if (related && !(related.closest(".action-rail.expanded") && related.classList.contains("rail-btn"))) {
      scheduleTip(related, true);
    } else {
      hideTip();
    }
  });

  document.addEventListener("focusin", (e) => {
    const target = e.target instanceof Element ? e.target.closest("[data-tip]") : null;
    if (target && target.matches(":focus-visible")) {
      scheduleTip(target, true);
    }
  });

  document.addEventListener("focusout", hideTip);
  document.addEventListener("pointerdown", hideTip, true);
  document.addEventListener("scroll", hideTip, true);
  window.addEventListener("blur", hideTip);
  window.addEventListener("resize", hideTip);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideTip();
  });
})();

// =============================================================================
// MCP App SDK Lifecycle (Register handlers BEFORE connect!)
// =============================================================================
app.ontoolinput = () => {
  els.streamMeta.textContent = "Loading…";
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyServerState(result.structuredContent);
  }
};

app.onhostcontextchanged = (ctx) => {
  applyTheme(ctx);
};

const updateCtrl = createUpdateController({
  displayName: "iOS Simulator",
  mountEl: document.getElementById("updateSettingsMount"),
  pillEl: document.getElementById("updateNoticePill"),
  tabDotEl: document.getElementById("dockSettingsDot"),
  callServer,
  openSettingsTab: () => setActiveDrawer("settings", { forceOpen: true }),
  openExternalUrl: async (url) => {
    if (typeof app.openLink === "function") {
      await app.openLink({ url }).catch(() => {});
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  },
  copyText: copyTextToClipboard,
  showToast,
});

async function init() {
  applyRailWidth(RAIL_COMPACT_W, false);
  syncFpsSegment();
  syncThemeButton();
  syncMuteButton();
  await app.connect();
  state.capabilities = app.getHostCapabilities() || {};
  applyTheme(app.getHostContext());
  void updateCtrl.bootstrap();

  if (!state.activeDevice) {
    await refreshState();
  } else {
    renderState();
  }
}

init().catch((err) => {
  els.streamMeta.textContent = "Disconnected";
  showToast(`Init failed: ${err?.message || err}`, 5000);
});
