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
  nodeKey,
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

const app = createHostApp({ name: "Android Emulator", version: "1.2.0" });

const $ = (id) => document.getElementById(id);

const els = {
  appShell: $("appShell"),
  statusDot: $("statusDot"),
  devicePicker: $("devicePicker"),
  devicePickerBtn: $("devicePickerBtn"),
  devicePickerName: $("devicePickerName"),
  devicePickerRuntime: $("devicePickerRuntime"),
  deviceMenu: $("deviceMenu"),
  deviceSearchInput: $("deviceSearchInput"),
  deviceMenuList: $("deviceMenuList"),
  deviceMenuFooter: $("deviceMenuFooter"),
  btnMenuColdBoot: $("btnMenuColdBoot"),
  btnMenuStopEmu: $("btnMenuStopEmu"),
  btnFps60: $("btnFps60"),
  btnFps120: $("btnFps120"),
  updateNoticePill: $("updateNoticePill"),
  dockSettingsDot: $("dockSettingsDot"),
  updateSettingsMount: $("updateSettingsMount"),
  profHudPill: $("profHudPill"),
  streamMetaPill: $("streamMetaPill"),
  btnRefresh: $("btnRefresh"),

  stageSplit: $("stageSplit"),
  stage: $("stage"),
  dockResizer: $("dockResizer"),
  dockPanel: $("dockPanel"),
  dockTabs: $("dockTabs"),
  dockNetDot: $("dockNetDot"),
  dockProfDot: $("dockProfDot"),
  btnDockPosition: $("btnDockPosition"),
  dockIconBottom: $("dockIconBottom"),
  dockIconSide: $("dockIconSide"),
  btnDockClose: $("btnDockClose"),
  emptyState: $("emptyState"),
  emptyTitle: $("emptyTitle"),
  emptySub: $("emptySub"),
  btnBootEmbedded: $("btnBootEmbedded"),
  btnBootCold: $("btnBootCold"),
  btnBootWindowed: $("btnBootWindowed"),
  bootingState: $("bootingState"),
  bootingTitle: $("bootingTitle"),
  bootingSub: $("bootingSub"),

  deviceShell: $("deviceShell"),
  bezelFrame: $("bezelFrame"),
  bezelSvg: $("bezelSvg"),
  hwButtonsLayer: $("hwButtonsLayer"),
  screenFrame: $("screenFrame"),
  liveCanvas: $("liveCanvas"),
  screenImg: $("screenImg"),
  punchHole: $("punchHole"),
  recordingBadge: $("recordingBadge"),
  touchDot1: $("touchDot1"),
  touchDot2: $("touchDot2"),
  pinchCenter: $("pinchCenter"),

  inspectorOverlay: $("inspectorOverlay"),
  inspectorHover: $("inspectorHover"),
  inspectorSelected: $("inspectorSelected"),
  inspectorTip: $("inspectorTip"),
  inspRole: $("inspRole"),
  inspDims: $("inspDims"),
  inspTitle: $("inspTitle"),
  inspId: $("inspId"),
  btnInspAttach: $("btnInspAttach"),
  btnInspCopy: $("btnInspCopy"),
  btnInspClose: $("btnInspClose"),
  toast: $("toast"),

  railResizer: $("railResizer"),
  actionRail: $("actionRail"),
  btnToggleRail: $("btnToggleRail"),
  btnPower: $("btnPower"),
  btnVolUp: $("btnVolUp"),
  btnVolDown: $("btnVolDown"),
  btnMute: $("btnMute"),
  btnRotateLeft: $("btnRotateLeft"),
  btnRotateRight: $("btnRotateRight"),
  btnBack: $("btnBack"),
  btnHome: $("btnHome"),
  btnRecents: $("btnRecents"),
  btnNotif: $("btnNotif"),
  btnDarkMode: $("btnDarkMode"),
  btnInspect: $("btnInspect"),
  btnApps: $("btnApps"),
  btnLogcat: $("btnLogcat"),
  btnNetwork: $("btnNetwork"),
  netRailDot: $("netRailDot"),
  btnProfiler: $("btnProfiler"),
  btnData: $("btnData"),
  dataCountBadge: $("dataCountBadge"),
  profRailDot: $("profRailDot"),
  btnExtended: $("btnExtended"),
  btnScreenshot: $("btnScreenshot"),
  btnRecord: $("btnRecord"),
  recordLabel: $("recordLabel"),
  btnAttachChat: $("btnAttachChat"),
  attachBadge: $("attachBadge"),
  btnSettings: $("btnSettings"),

  inspectorDrawer: $("inspectorDrawer"),
  inspCountBadge: $("inspCountBadge"),
  inspSearchInput: $("inspSearchInput"),
  btnInspSearchClear: $("btnInspSearchClear"),
  inspModeSeg: $("inspModeSeg"),
  btnInspExpandToggle: $("btnInspExpandToggle"),
  btnInspMeasure: $("btnInspMeasure"),
  btnInspRegion: $("btnInspRegion"),
  btnInspRefresh: $("btnInspRefresh"),
  inspTreeMeta: $("inspTreeMeta"),
  inspReviewTray: $("inspReviewTray"),
  inspSplit: $("inspSplit"),
  inspTreeList: $("inspTreeList"),
  inspSplitResizer: $("inspSplitResizer"),
  inspPropsPane: $("inspPropsPane"),

  settingsDrawer: $("settingsDrawer"),
  profilerDrawer: $("profilerDrawer"),
  dataDrawer: $("dataDrawer"),
  settingShotDir: $("settingShotDir"),
  settingVideoDir: $("settingVideoDir"),
  btnBrowseShotDir: $("btnBrowseShotDir"),
  btnOpenShotDir: $("btnOpenShotDir"),
  btnResetShotDir: $("btnResetShotDir"),
  btnBrowseVideoDir: $("btnBrowseVideoDir"),
  btnOpenVideoDir: $("btnOpenVideoDir"),
  btnResetVideoDir: $("btnResetVideoDir"),
  btnSaveSettings: $("btnSaveSettings"),
  shortcutsGrid: $("shortcutsGrid"),

  extendedDrawer: $("extendedDrawer"),
  gpsActiveCard: $("gpsActiveCard"),
  gpsActiveName: $("gpsActiveName"),
  gpsActiveCoords: $("gpsActiveCoords"),
  gpsActiveBadge: $("gpsActiveBadge"),
  gpsPresetGrid: $("gpsPresetGrid"),
  btnToggleCustomGps: $("btnToggleCustomGps"),
  customGpsForm: $("customGpsForm"),
  customGpsName: $("customGpsName"),
  btnSaveCustomGps: $("btnSaveCustomGps"),
  btnCancelCustomGps: $("btnCancelCustomGps"),
  customGpsList: $("customGpsList"),
  gpsLat: $("gpsLat"),
  gpsLng: $("gpsLng"),
  gpsAlt: $("gpsAlt"),
  btnApplyGps: $("btnApplyGps"),
  btnQuickSaveGps: $("btnQuickSaveGps"),
  batLevel: $("batLevel"),
  batLevelVal: $("batLevelVal"),
  batQuickPills: $("batQuickPills"),
  batStatusSelect: $("batStatusSelect"),
  batAcRow: $("batAcRow"),
  batAc: $("batAc"),
  btnApplyBattery: $("btnApplyBattery"),
  netSpeedSelect: $("netSpeedSelect"),
  netSignalSelect: $("netSignalSelect"),
  netDataSelect: $("netDataSelect"),
  netAirplaneRow: $("netAirplaneRow"),
  netAirplane: $("netAirplane"),
  btnApplyNetwork: $("btnApplyNetwork"),
  phoneNum: $("phoneNum"),
  btnPhoneCall: $("btnPhoneCall"),
  btnPhoneAccept: $("btnPhoneAccept"),
  btnPhoneEnd: $("btnPhoneEnd"),
  smsBody: $("smsBody"),
  btnSendSms: $("btnSendSms"),
  snapNameInput: $("snapNameInput"),
  btnSaveSnap: $("btnSaveSnap"),
  snapList: $("snapList"),
  devLayoutBoundsRow: $("devLayoutBoundsRow"),
  devLayoutBounds: $("devLayoutBounds"),
  devDemoBarRow: $("devDemoBarRow"),
  devDemoBar: $("devDemoBar"),
  animScaleGroup: $("animScaleGroup"),
  btnDevColdBoot: $("btnDevColdBoot"),
  btnDevWipeBoot: $("btnDevWipeBoot"),
  btnDevStop: $("btnDevStop"),

  appsDrawer: $("appsDrawer"),
  urlInput: $("urlInput"),
  btnOpenUrl: $("btnOpenUrl"),
  apkInput: $("apkInput"),
  btnInstallApk: $("btnInstallApk"),
  appsFilterInput: $("appsFilterInput"),
  btnRefreshApps: $("btnRefreshApps"),
  appsList: $("appsList"),

  logcatDrawer: $("logcatDrawer"),
  logCountBadge: $("logCountBadge"),
  btnLogAuto: $("btnLogAuto"),
  btnLogWrap: $("btnLogWrap"),
  btnLogCopy: $("btnLogCopy"),
  btnLogAttach: $("btnLogAttach"),
  btnLogClear: $("btnLogClear"),
  logAppSelect: $("logAppSelect"),
  btnLogAppsRefresh: $("btnLogAppsRefresh"),
  logAppStatus: $("logAppStatus"),
  logLevelSelect: $("logLevelSelect"),
  logFilter: $("logFilter"),
  btnLogFilterClear: $("btnLogFilterClear"),
  btnLogRefresh: $("btnLogRefresh"),
  logLevelPills: $("logLevelPills"),
  btnLogNoise: $("btnLogNoise"),
  logNoiseLabel: $("logNoiseLabel"),
  logOutput: $("logOutput"),

  networkDrawer: $("networkDrawer"),
  netCountBadge: $("netCountBadge"),
  netPortBadge: $("netPortBadge"),
  btnNetToggle: $("btnNetToggle"),
  netToggleLabel: $("netToggleLabel"),
  btnNetMitm: $("btnNetMitm"),
  btnNetCa: $("btnNetCa"),
  btnNetAttach: $("btnNetAttach"),
  btnNetClear: $("btnNetClear"),
  netSourceSeg: $("netSourceSeg"),
  netSourceHint: $("netSourceHint"),
  netCdpHint: $("netCdpHint"),
  netFocusBar: $("netFocusBar"),
  netModeToggle: $("netModeToggle"),
  netFocusInput: $("netFocusInput"),
  btnNetFocusAdd: $("btnNetFocusAdd"),
  netFocusChips: $("netFocusChips"),
  netCdpBar: $("netCdpBar"),
  netCdpTargetSelect: $("netCdpTargetSelect"),
  btnNetCdpRefresh: $("btnNetCdpRefresh"),
  netCaBanner: $("netCaBanner"),
  netCaStatusPill: $("netCaStatusPill"),
  netCaDesc: $("netCaDesc"),
  btnNetInstallCa: $("btnNetInstallCa"),
  btnNetCopyXml: $("btnNetCopyXml"),
  netMethodSelect: $("netMethodSelect"),
  netStatusSelect: $("netStatusSelect"),
  netSortSelect: $("netSortSelect"),
  netFilter: $("netFilter"),
  btnNetFilterClear: $("btnNetFilterClear"),
  btnNetRegex: $("btnNetRegex"),
  btnNetInvert: $("btnNetInvert"),
  netTypePills: $("netTypePills"),
  btnNetErrOnly: $("btnNetErrOnly"),
  btnNetNoise: $("btnNetNoise"),
  netNoiseLabel: $("netNoiseLabel"),
  netMatchCount: $("netMatchCount"),
  netSplit: $("netSplit"),
  netList: $("netList"),
  netDetail: $("netDetail"),
  netDetailMethod: $("netDetailMethod"),
  netDetailStatus: $("netDetailStatus"),
  netDetailUrl: $("netDetailUrl"),
  btnNetDetailFocus: $("btnNetDetailFocus"),
  btnNetDetailCurl: $("btnNetDetailCurl"),
  btnNetDetailBypass: $("btnNetDetailBypass"),
  btnNetDetailAttach: $("btnNetDetailAttach"),
  btnNetDetailClose: $("btnNetDetailClose"),
  netDetailMeta: $("netDetailMeta"),
  netDetailBody: $("netDetailBody"),

  typeInput: $("typeInput"),
  btnSendText: $("btnSendText"),
  btnBackspace: $("btnBackspace"),
  btnPasteClip: $("btnPasteClip"),

  agySelectMenu: $("agySelectMenu"),
  uiTipPop: $("uiTipPop"),
  uiTipText: $("uiTipText"),
  uiTipKbd: $("uiTipKbd"),
};

const canvasCtx = els.liveCanvas.getContext("2d", { alpha: false, desynchronized: true });

const BUILTIN_GPS_PRESETS = [
  { id: "hanoi", name: "Hà Nội", lat: 21.0285, lng: 105.8542, altitude: 15 },
  { id: "hcm", name: "TP. HCM", lat: 10.7769, lng: 106.7009, altitude: 10 },
  { id: "googleplex", name: "Googleplex", lat: 37.4220, lng: -122.0841, altitude: 12 },
  { id: "tokyo", name: "Tokyo", lat: 35.6762, lng: 139.6503, altitude: 40 },
  { id: "london", name: "London", lat: 51.5074, lng: -0.1278, altitude: 11 },
  { id: "newyork", name: "New York", lat: 40.7128, lng: -74.0060, altitude: 10 },
];

const HAL_NOISE_TAG_RE = /^(mapper\.ranchu|gralloc4|qdgralloc|gralloc|android\.hardware\.graphics|hwc|hwcomposer|RanchuHwc|EGL_emulation|goldfish|VirtGpu|EmulatedCamera|audio_hw_generic|libEGL|RenderInspector|libsensor-displayalgo)/i;
const ADBD_SELF_NOISE_RE = /^adbd service requested 'shell,v2/i;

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
  display: null,
  apps: [],
  extended: null,
  gpsPresets: [],
  activeGpsKey: "hanoi",
  gpsApplied: false,
  stream: null,
  targetFps: 60,
  transportMode: "h264-ws",
  darkMode: false,
  notifOpen: false,
  recording: false,
  settings: null,
  booting: false,
  localBootInFlight: false,
  inspectorOpen: false,
  inspectorElements: [],
  hoveredElement: null,
  selectedElement: null,
  attachedComponents: [],
  activeDrawer: null, // "extended" | "apps" | "logcat" | "network" | null
  dockMode: readPref("agy_android_dock_mode", "side") === "bottom" ? "bottom" : "side",
  effectiveDockMode: "side",
  dockWidth: Math.min(960, Math.max(320, Number(readPref("agy_android_dock_w", DOCK_DEFAULT_W)) || DOCK_DEFAULT_W)),
  dockHeight: Math.min(680, Math.max(190, Number(readPref("agy_android_dock_h", DOCK_DEFAULT_H)) || DOCK_DEFAULT_H)),
  railWidth: 44,
  lastExpandedRailWidth: 218,
  railExpandedBeforeDock: null,
};

const logState = {
  entries: [],
  visibleEntries: [],
  levelMode: "I+", // "ALL" | "D+" | "I+" | "W+" | "V" | "D" | "I" | "W" | "E"
  quickLevel: "ALL", // "ALL" | "E" | "W" | "I" | "D" | "V"
  serverLevelCounts: null,
  fetchedExact: false,
  fetchedMinLevel: "I",
  appPackage: "", // "" (all) | "__foreground__" | "com.example.pkg"
  resolvedPackage: null,
  resolvedPids: [],
  appNotRunning: false,
  appNote: null,
  logApps: [],
  foregroundPackage: null,
  hideNoise: true,
  wrap: true,
  expanded: false,
  autoLive: false,
  autoTimer: null,
  loading: false,
};

const netState = {
  source: "proxy", // "proxy" | "cdp"
  running: false,
  proxyRunning: false,
  port: null,
  mitmEnabled: true,
  captureMode: "all", // "focus" | "all"
  focusDomains: [],
  silencedCount: 0,
  cdp: null,
  cdpTargets: [],
  activeMetroPorts: [],
  selectedCdpTargetId: "",
  caReady: false,
  caPushed: false,
  networkSecurityConfigSnippet: "",
  entries: [],
  visibleEntries: [],
  hiddenNoiseCount: 0,
  selectedId: null,
  selectedDetail: null,
  detailTab: "response", // "response" | "request" | "headers"
  resourceTypes: new Set(), // empty = All; multi-select via Cmd/Ctrl+Click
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

const wsState = {
  socket: null,
  decoder: null,
  configuredCodec: null,
  awaitingKeyframe: true,
  gotFirstFrame: false,
  hwAccelFailed: false,
  reconnectFailures: 0,
  lastFrameMs: 0,
  motionDeltas: [],
  burstCount: 0,
  burstStartMs: 0,
  isActiveMotion: false,
  displayedFps: null,
  idleMetaTimer: null,
  lastMetaUpdate: 0,
  reconnectTimer: null,
  firstFrameTimer: null,
  snapshotRescueTimer: null,
  fallbackTimer: null,
  reqSeq: 1,
  pendingReqs: new Map(),
};

const eventBusState = {
  socket: null,
  origin: null,
  reconnectTimer: null,
  refreshTimer: null,
  bootPollTimer: null,
  lastFocusRefresh: 0,
};

const deviceMenuState = { open: false, focusedIdx: -1 };
let toastTimer = null;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function hex2(n) {
  return (n & 0xff).toString(16).padStart(2, "0");
}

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

async function callServer(name, args = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res?.isError) {
    const txt = res.content?.find((c) => c.type === "text")?.text || "Tool call failed";
    throw new Error(txt.replace(/^Error:\s*/i, ""));
  }
  return res?.structuredContent ?? res;
}

async function copyTextToClipboard(text) {
  const str = typeof text === "string" ? text : String(text ?? "");
  // 1. Host-side native clipboard via MCP server (pbcopy / wl-copy / xclip).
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
    // Fall through to execCommand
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

async function interact(action, extra = {}) {
  const devId = extra.device || state.activeDevice?.id;
  try {
    return await callServer("app_interact", { device: devId, action, ...extra });
  } catch (err) {
    if (/stopped|offline|not found|device .* not found/i.test(err?.message || "")) {
      scheduleSyncRefresh(80);
    }
    throw err;
  }
}

function wsSend(obj) {
  if (wsState.socket && wsState.socket.readyState === WebSocket.OPEN) {
    wsState.socket.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

// ============================================================================
// Crisp Keycap Shortcut Renderer (AGY Minimal)
// ============================================================================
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

// ============================================================================
// Floating Tooltips
// ============================================================================
let tipTarget = null;
function showTipFor(el) {
  if (!el || !el.dataset.tip) return;
  if (state.railWidth > 88 && el.closest("#actionRail")) return;
  tipTarget = el;
  els.uiTipText.textContent = el.dataset.tip;
  if (el.dataset.kbd) {
    renderKeycaps(els.uiTipKbd, el.dataset.kbd);
    els.uiTipKbd.classList.remove("hidden");
  } else {
    els.uiTipKbd.classList.add("hidden");
  }
  els.uiTipPop.classList.remove("hidden");
  const r = el.getBoundingClientRect();
  const tr = els.uiTipPop.getBoundingClientRect();
  let left = r.left - tr.width - 8;
  let top = r.top + (r.height - tr.height) / 2;
  if (left < 8) {
    left = clamp(r.left + (r.width - tr.width) / 2, 8, window.innerWidth - tr.width - 8);
    top = r.bottom + 8;
    if (top + tr.height > window.innerHeight - 8) top = r.top - tr.height - 8;
  }
  top = clamp(top, 8, window.innerHeight - tr.height - 8);
  els.uiTipPop.style.left = `${Math.round(left)}px`;
  els.uiTipPop.style.top = `${Math.round(top)}px`;
}

function hideTip() {
  tipTarget = null;
  els.uiTipPop.classList.add("hidden");
}

document.addEventListener("pointerover", (e) => {
  const el = e.target?.closest?.("[data-tip]");
  if (el) showTipFor(el);
  else if (tipTarget) hideTip();
});
document.addEventListener("pointerdown", hideTip);

// ============================================================================
// Resizable Right Action Rail
// ============================================================================
function applyRailWidth(w, { fromAutoDock = false } = {}) {
  const expanded = w >= 100;
  const finalW = expanded ? clamp(Math.round(w), 132, 252) : 44;
  state.railWidth = finalW;
  if (expanded) state.lastExpandedRailWidth = finalW;
  if (!fromAutoDock) state.railExpandedBeforeDock = null;
  els.appShell.style.setProperty("--rail-w", `${finalW}px`);
  els.actionRail.classList.toggle("expanded", expanded);
  els.actionRail.classList.toggle("show-kbd", finalW >= 176);
  syncDockLayout();
  fitViewport();
}

(() => {
  let dragging = false;
  let startX = 0;
  let startW = 44;

  els.railResizer.addEventListener("pointerdown", (e) => {
    dragging = true;
    startX = e.clientX;
    startW = state.railWidth;
    els.appShell.classList.add("resizing");
    els.railResizer.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  els.railResizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rawW = startW + (startX - e.clientX);
    if (rawW < 88) {
      applyRailWidth(44);
    } else {
      applyRailWidth(clamp(rawW, 132, 252));
    }
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    els.appShell.classList.remove("resizing");
  };
  els.railResizer.addEventListener("pointerup", endDrag);
  els.railResizer.addEventListener("pointercancel", endDrag);
  els.railResizer.addEventListener("dblclick", () => {
    applyRailWidth(state.railWidth > 44 ? 44 : state.lastExpandedRailWidth);
  });
  els.btnToggleRail.addEventListener("click", () => {
    applyRailWidth(state.railWidth > 44 ? 44 : state.lastExpandedRailWidth);
  });
})();

// ============================================================================
// Device Bezel & Interactive Hardware Buttons (Pixel / Android Geometry)
// ============================================================================
function computeViewportMetrics(stageW, stageH, display, chrome) {
  const dw = display?.width || chrome?.nativeWidth || 1080;
  const dh = display?.height || chrome?.nativeHeight || 2400;
  const isLandscape = dw > dh;
  const aspect = dw / Math.max(1, dh);

  const padX = 28;
  const padY = 24;
  const availW = Math.max(120, stageW - padX);
  const availH = Math.max(140, stageH - padY);

  const bezelRatio = chrome?.bezelThicknessRatio || 0.042;
  let screenW, screenH;
  if (availW / availH > aspect) {
    screenH = availH / (1 + bezelRatio * 2.1);
    screenW = screenH * aspect;
  } else {
    screenW = availW / (1 + bezelRatio * 2.1);
    screenH = screenW / aspect;
  }

  const minSide = Math.min(screenW, screenH);
  const bezel = clamp(Math.round(minSide * bezelRatio), 6, 15);
  const btnDepth = clamp(Math.round(bezel * 0.36), 3, 5);
  const screenRx = Math.round(minSide * (chrome?.cornerRadiusRatio || 0.11));
  const outerRx = screenRx + bezel;

  const bodyW = Math.round(screenW + bezel * 2);
  const bodyH = Math.round(screenH + bezel * 2);
  const totalW = bodyW + btnDepth * 2;
  const totalH = bodyH + btnDepth * 2;

  return {
    screenW: Math.round(screenW),
    screenH: Math.round(screenH),
    bezel,
    btnDepth,
    screenRx,
    outerRx,
    bodyX: btnDepth,
    bodyY: btnDepth,
    bodyW,
    bodyH,
    totalW,
    totalH,
    isLandscape,
  };
}

function buildAndroidHardwareButtons(m, rotation) {
  const rot = (((rotation || 0) % 360) + 360) % 360;
  const { bodyX: bx, bodyY: by, bodyW: bw, bodyH: bh, btnDepth: d } = m;
  const ov = 2;
  const btns = [];

  // Google Pixel physical layout: Right edge has Power (upper) + Volume Up/Down rocker (below Power)
  if (!m.isLandscape) {
    const flipped = rot === 180;
    const x = flipped ? bx - d : bx + bw - ov;
    const pH = Math.max(22, bh * 0.068);
    const vH = Math.max(22, bh * 0.066);
    btns.push({
      id: "power",
      title: "Power (hold for menu)",
      action: "power",
      x,
      y: flipped ? by + bh * (1 - 0.24) - pH : by + bh * 0.24,
      w: d + ov,
      h: pH,
    });
    btns.push({
      id: "vol-up",
      title: "Volume Up",
      action: "volume-up",
      x,
      y: flipped ? by + bh * (1 - 0.35) - vH : by + bh * 0.35,
      w: d + ov,
      h: vH,
    });
    btns.push({
      id: "vol-down",
      title: "Volume Down",
      action: "volume-down",
      x,
      y: flipped ? by + bh * (1 - 0.425) - vH : by + bh * 0.425,
      w: d + ov,
      h: vH,
    });
  } else {
    // Android ROTATION_90 (rotate left / CCW): right physical edge moves to TOP edge!
    // Android ROTATION_270 (rotate right / CW): right physical edge moves to BOTTOM edge!
    const onTop = rot === 90;
    const y = onTop ? by - d : by + bh - ov;
    const pW = Math.max(22, bw * 0.068);
    const vW = Math.max(22, bw * 0.066);
    btns.push({
      id: "power",
      title: "Power (hold for menu)",
      action: "power",
      x: onTop ? bx + bw * 0.24 : bx + bw * (1 - 0.24) - pW,
      y,
      w: pW,
      h: d + ov,
    });
    btns.push({
      id: "vol-up",
      title: "Volume Up",
      action: "volume-up",
      x: onTop ? bx + bw * 0.35 : bx + bw * (1 - 0.35) - vW,
      y,
      w: vW,
      h: d + ov,
    });
    btns.push({
      id: "vol-down",
      title: "Volume Down",
      action: "volume-down",
      x: onTop ? bx + bw * 0.425 : bx + bw * (1 - 0.425) - vW,
      y,
      w: vW,
      h: d + ov,
    });
  }
  return btns;
}

function renderBezel(m, chrome, rotation) {
  els.bezelFrame.style.width = `${m.totalW}px`;
  els.bezelFrame.style.height = `${m.totalH}px`;

  els.screenFrame.style.left = `${m.bodyX + m.bezel}px`;
  els.screenFrame.style.top = `${m.bodyY + m.bezel}px`;
  els.screenFrame.style.width = `${m.screenW}px`;
  els.screenFrame.style.height = `${m.screenH}px`;
  els.screenFrame.style.borderRadius = `${m.screenRx}px`;

  const btns = buildAndroidHardwareButtons(m, rotation);
  const svgParts = [
    `<defs>`,
    `<linearGradient id="andFrameGrad" x1="0" y1="0" x2="1" y2="1">`,
    `<stop offset="0%" stop-color="#353841"/>`,
    `<stop offset="50%" stop-color="#22252c"/>`,
    `<stop offset="100%" stop-color="#2c2f37"/>`,
    `</linearGradient>`,
    `</defs>`,
  ];

  // Draw hardware button nubs behind body frame
  for (const b of btns) {
    svgParts.push(
      `<rect x="${b.x.toFixed(1)}" y="${b.y.toFixed(1)}" width="${b.w.toFixed(1)}" height="${b.h.toFixed(1)}" rx="2" fill="#464a55" stroke="rgba(255,255,255,0.14)" stroke-width="0.6"/>`
    );
  }

  // Outer aluminum/titanium chassis + inner black bezel
  svgParts.push(
    `<rect x="${m.bodyX}" y="${m.bodyY}" width="${m.bodyW}" height="${m.bodyH}" rx="${m.outerRx}" fill="url(#andFrameGrad)" stroke="rgba(255,255,255,0.15)" stroke-width="1"/>`,
    `<rect x="${m.bodyX + 2.5}" y="${m.bodyY + 2.5}" width="${m.bodyW - 5}" height="${m.bodyH - 5}" rx="${Math.max(4, m.outerRx - 2.5)}" fill="#0a0b0d"/>`
  );

  els.bezelSvg.setAttribute("viewBox", `0 0 ${m.totalW} ${m.totalH}`);
  els.bezelSvg.innerHTML = svgParts.join("");

  // Interactive hit targets for bezel hardware buttons
  els.hwButtonsLayer.innerHTML = "";
  for (const b of btns) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "hw-btn";
    el.dataset.tip = b.title;
    el.style.left = `${b.x - 2}px`;
    el.style.top = `${b.y - 2}px`;
    el.style.width = `${b.w + 4}px`;
    el.style.height = `${b.h + 4}px`;

    let downAt = 0;
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      downAt = performance.now();
      el.classList.add("pressed");
      el.setPointerCapture(e.pointerId);
      wsSend({ type: "button", button: b.action, state: "down" });
    });
    const release = () => {
      if (!downAt) return;
      const held = performance.now() - downAt;
      downAt = 0;
      el.classList.remove("pressed");
      if (!wsSend({ type: "button", button: b.action, state: "up" })) {
        interact("button", { button: b.action, longPress: held >= 500 }).catch(() => {});
      }
    };
    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
    els.hwButtonsLayer.appendChild(el);
  }

  // Punch-hole camera indicator matching Pixel physical orientation
  if (chrome?.hasPunchHole) {
    const d = clamp(Math.round(Math.min(m.screenW, m.screenH) * 0.03), 7, 12);
    const inset = clamp(Math.round(Math.min(m.screenW, m.screenH) * 0.026), 6, 12);
    const rot = (((rotation || 0) % 360) + 360) % 360;
    els.punchHole.classList.remove("hidden");
    els.punchHole.style.width = `${d}px`;
    els.punchHole.style.height = `${d}px`;
    els.punchHole.style.left = "";
    els.punchHole.style.right = "";
    els.punchHole.style.top = "";
    els.punchHole.style.bottom = "";
    if (rot === 90) {
      els.punchHole.style.left = `${inset}px`;
      els.punchHole.style.top = `${Math.round((m.screenH - d) / 2)}px`;
    } else if (rot === 270) {
      els.punchHole.style.right = `${inset}px`;
      els.punchHole.style.top = `${Math.round((m.screenH - d) / 2)}px`;
    } else if (rot === 180) {
      els.punchHole.style.left = `${Math.round((m.screenW - d) / 2)}px`;
      els.punchHole.style.bottom = `${inset}px`;
    } else {
      els.punchHole.style.left = `${Math.round((m.screenW - d) / 2)}px`;
      els.punchHole.style.top = `${inset}px`;
    }
  } else {
    els.punchHole.classList.add("hidden");
  }
}

function fitViewport() {
  if (!state.activeDevice || !state.activeDevice.isRunning) return;
  const rect = els.stage.getBoundingClientRect();
  if (rect.width < 40 || rect.height < 40) return;
  const metrics = computeViewportMetrics(
    rect.width,
    rect.height,
    state.display,
    state.activeDevice.chrome
  );
  renderBezel(metrics, state.activeDevice.chrome, state.display?.rotation || 0);
  if (state.inspectorOpen) {
    renderInspectorBoxes();
    visualReview?.repositionAll();
  }
}

new ResizeObserver(() => fitViewport()).observe(els.stage);

// ============================================================================
// WebCodecs H.264 Stream + Zero-Flicker FPS Badge + Fallback Polling
// ============================================================================
function updateStreamMetaLabel(activeFps) {
  const d = state.display;
  const dimTxt = d ? `${d.width}×${d.height}` : "";
  if (state.transportMode === "screencap") {
    els.streamMetaPill.textContent = dimTxt ? `Snapshot · ${dimTxt}` : "Snapshot";
    return;
  }
  if (!wsState.gotFirstFrame) {
    els.streamMetaPill.textContent = "Connecting…";
    return;
  }
  const rate = activeFps ? `${activeFps} FPS` : "Idle";
  els.streamMetaPill.textContent = dimTxt ? `${rate} · H.264 · ${dimTxt}` : `${rate} · H.264`;
}

function computeActiveFps(now) {
  while (wsState.motionDeltas.length > 0 && now - wsState.motionDeltas[0].t > 700) {
    wsState.motionDeltas.shift();
  }
  if (wsState.motionDeltas.length < 4) return null;
  const recent = wsState.motionDeltas.slice(-15).map((s) => s.dt).sort((a, b) => a - b);
  const mid = Math.floor(recent.length / 2);
  const median = recent.length % 2 ? recent[mid] : (recent[mid - 1] + recent[mid]) / 2;
  if (median <= 0) return null;
  return clamp(Math.round(1000 / median), 1, state.targetFps);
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

function createVideoDecoder() {
  teardownDecoder();
  wsState.decoder = new VideoDecoder({
    output: (videoFrame) => {
      try {
        // Never drop frame #0 before first paint; shed canvas blit only under genuine decoder backlog (>4)
        // while still keeping idle-timer / motion metrics alive below.
        const skipDraw = wsState.gotFirstFrame && wsState.decoder && wsState.decoder.decodeQueueSize > 4;
        if (!skipDraw) {
          const fw = videoFrame.displayWidth || videoFrame.codedWidth;
          const fh = videoFrame.displayHeight || videoFrame.codedHeight;
          if (fw > 0 && fh > 0) {
            if (els.liveCanvas.width !== fw || els.liveCanvas.height !== fh) {
              els.liveCanvas.width = fw;
              els.liveCanvas.height = fh;
              // Sync orientation seamlessly if video stream rotated
              if (state.display) {
                const streamLand = fw > fh;
                const dispLand = state.display.width > state.display.height;
                if (streamLand !== dispLand) {
                  const nw = state.display.height;
                  const nh = state.display.width;
                  state.display = {
                    ...state.display,
                    width: nw,
                    height: nh,
                    orientation: streamLand ? "landscape" : "portrait",
                  };
                  fitViewport();
                }
              }
            }
            canvasCtx.drawImage(videoFrame, 0, 0, fw, fh);
          }
        }
      } finally {
        videoFrame.close();
      }

      const wasFirst = !wsState.gotFirstFrame;
      wsState.gotFirstFrame = true;
      wsState.reconnectFailures = 0;
      if (wsState.firstFrameTimer) {
        clearTimeout(wsState.firstFrameTimer);
        wsState.firstFrameTimer = null;
      }
      if (wsState.snapshotRescueTimer) {
        clearTimeout(wsState.snapshotRescueTimer);
        wsState.snapshotRescueTimer = null;
      }
      if (wsState.fallbackTimer) {
        clearTimeout(wsState.fallbackTimer);
        wsState.fallbackTimer = null;
      }
      state.transportMode = "h264-ws";
      els.screenImg.classList.add("hidden");
      els.liveCanvas.classList.remove("hidden");

      const now = performance.now();
      const dt = wsState.lastFrameMs > 0 ? now - wsState.lastFrameMs : 0;
      wsState.lastFrameMs = now;
      if (wasFirst) {
        wsState.lastMetaUpdate = now;
        updateStreamMetaLabel(null);
      }

      // Keep active-motion idle timeout alive on every decoded frame (even catch-up ticks < 3ms)
      const refreshIdleTimer = () => {
        if (wsState.idleMetaTimer) clearTimeout(wsState.idleMetaTimer);
        wsState.idleMetaTimer = setTimeout(() => {
          wsState.idleMetaTimer = null;
          wsState.isActiveMotion = false;
          wsState.burstCount = 0;
          wsState.burstStartMs = 0;
          wsState.motionDeltas = [];
          wsState.displayedFps = null;
          updateStreamMetaLabel(null);
        }, 1200);
      };

      if (wsState.isActiveMotion) {
        refreshIdleTimer();
      }

      if (dt >= 3 && dt <= 140) {
        if (wsState.burstCount === 0) wsState.burstStartMs = now;
        wsState.burstCount += 1;
        wsState.motionDeltas.push({ t: now, dt });

        const activated =
          !wsState.isActiveMotion &&
          wsState.burstCount >= 8 &&
          now - wsState.burstStartMs >= 220;
        if (activated) wsState.isActiveMotion = true;

        if (wsState.isActiveMotion) {
          refreshIdleTimer();
          if (activated || now - wsState.lastMetaUpdate > 220) {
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
      }
    },
    error: () => {
      if (!wsState.gotFirstFrame && !wsState.hwAccelFailed) {
        wsState.hwAccelFailed = true;
        teardownDecoder();
      }
      wsState.awaitingKeyframe = true;
      wsSend({ type: "restart" });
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
    const accel = wsState.hwAccelFailed ? "no-preference" : "prefer-hardware";
    const key = `${codec}:${encW}x${encH}:${payload.length}:${accel}`;
    if (wsState.configuredCodec !== key || wsState.decoder.state !== "configured") {
      try {
        wsState.decoder.configure({
          codec,
          codedWidth: encW || undefined,
          codedHeight: encH || undefined,
          description: payload,
          optimizeForLatency: true,
          hardwareAcceleration: accel,
        });
        wsState.configuredCodec = key;
        wsState.awaitingKeyframe = true;
      } catch {
        if (!wsState.hwAccelFailed) {
          wsState.hwAccelFailed = true;
          try {
            wsState.decoder.configure({
              codec,
              codedWidth: encW || undefined,
              codedHeight: encH || undefined,
              description: payload,
              optimizeForLatency: true,
              hardwareAcceleration: "no-preference",
            });
            wsState.configuredCodec = `${codec}:${encW}x${encH}:${payload.length}:no-preference`;
            wsState.awaitingKeyframe = true;
            return;
          } catch {
            // fall through
          }
        }
        wsState.configuredCodec = null;
      }
    }
    return;
  }

  if (!wsState.configuredCodec || wsState.decoder.state !== "configured") return;
  const isKey = Boolean(flags & FLAG_KEYFRAME);
  if (wsState.awaitingKeyframe) {
    if (!isKey) return;
    wsState.awaitingKeyframe = false;
  }

  try {
    wsState.decoder.decode(
      new EncodedVideoChunk({
        type: isKey ? "key" : "delta",
        timestamp: tsUs,
        data: payload,
      })
    );
  } catch {
    wsState.awaitingKeyframe = true;
  }
}

function clearScreenSurfaces() {
  try {
    if (els.liveCanvas.width && els.liveCanvas.height) {
      canvasCtx.clearRect(0, 0, els.liveCanvas.width, els.liveCanvas.height);
    }
  } catch {
    // ignore
  }
  els.screenImg.removeAttribute("src");
  els.screenImg.classList.add("hidden");
  els.liveCanvas.classList.remove("hidden");
}

function stopAllStreams() {
  if (wsState.reconnectTimer) {
    clearTimeout(wsState.reconnectTimer);
    wsState.reconnectTimer = null;
  }
  if (wsState.firstFrameTimer) {
    clearTimeout(wsState.firstFrameTimer);
    wsState.firstFrameTimer = null;
  }
  if (wsState.snapshotRescueTimer) {
    clearTimeout(wsState.snapshotRescueTimer);
    wsState.snapshotRescueTimer = null;
  }
  if (wsState.fallbackTimer) {
    clearTimeout(wsState.fallbackTimer);
    wsState.fallbackTimer = null;
  }
  if (wsState.idleMetaTimer) {
    clearTimeout(wsState.idleMetaTimer);
    wsState.idleMetaTimer = null;
  }
  if (wsState.socket) {
    try {
      wsState.socket.onclose = null;
      wsState.socket.onerror = null;
      wsState.socket.close();
    } catch {
      // ignore
    }
    wsState.socket = null;
  }
  teardownDecoder();
  clearScreenSurfaces();
  wsState.gotFirstFrame = false;
  wsState.hwAccelFailed = false;
  wsState.isActiveMotion = false;
  wsState.displayedFps = null;
}

function startFallbackPolling() {
  if (wsState.fallbackTimer) {
    clearTimeout(wsState.fallbackTimer);
    wsState.fallbackTimer = null;
  }
  state.transportMode = "screencap";
  updateStreamMetaLabel(null);
  els.liveCanvas.classList.add("hidden");
  els.screenImg.classList.remove("hidden");

  const tick = async () => {
    if (state.transportMode !== "screencap" || !state.activeDevice?.isRunning) return;
    try {
      const res = await callServer("app_frame", { device: state.activeDevice.serial });
      if (state.transportMode !== "screencap") return;
      if (res?.dataUrl) {
        els.screenImg.src = res.dataUrl;
        if (res.display) {
          state.display = res.display;
          fitViewport();
          updateStreamMetaLabel(null);
        }
      }
    } catch (err) {
      if (/stopped|offline|not found/i.test(err?.message || "")) {
        handleRemoteDeviceStopped(state.activeDevice?.serial, err.message);
        return;
      }
    }
    wsState.fallbackTimer = setTimeout(tick, 900);
  };
  tick();
}

function handleRemoteDeviceStopped(serial, reason) {
  if (serial && state.activeDevice?.serial && state.activeDevice.serial !== serial) return;
  stopAllStreams();
  closeInspector();
  if (!state.localBootInFlight) {
    state.booting = false;
  }
  if (state.activeDevice && (!serial || state.activeDevice.serial === serial)) {
    const nextId = state.activeDevice.avdName ? `avd:${state.activeDevice.avdName}` : state.activeDevice.id;
    state.activeDevice = {
      ...state.activeDevice,
      id: nextId,
      serial: null,
      isRunning: false,
      isBooting: false,
      isStopping: /stopping/i.test(reason || ""),
      state: /stopping/i.test(reason || "") ? "Stopping" : "Stopped",
    };
    renderStageVisibility();
  }
  scheduleSyncRefresh(120);
}

function connectStream() {
  stopAllStreams();
  const dev = state.activeDevice;
  if (!dev || !dev.serial || !dev.isRunning) return;

  const canWebCodecs = typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function";
  const wsOrigin = state.stream?.wsOrigin;

  if (!canWebCodecs || !wsOrigin || state.stream?.mode !== "h264-ws") {
    startFallbackPolling();
    return;
  }

  state.transportMode = "h264-ws";
  updateStreamMetaLabel(null);

  const serial = dev.serial;
  const url = `${wsOrigin}/?serial=${encodeURIComponent(serial)}&fps=${state.targetFps}&maxSize=1600`;
  const ws = createHostWebSocket(url);
  ws.binaryType = "arraybuffer";
  wsState.socket = ws;

  // First-frame watchdog: prevents black screen stuck on "Connecting…" after Boot Embedded
  wsState.firstFrameTimer = setTimeout(() => {
    wsState.firstFrameTimer = null;
    if (wsState.socket !== ws || wsState.gotFirstFrame || !state.activeDevice?.isRunning) return;
    if (ws.readyState === WebSocket.OPEN) {
      wsSend({ type: "restart" });
    }
    // If still no decoded H.264 frame after restart grace period, paint an instant snapshot
    // while keeping H.264 stream alive so the screen never stays pitch black.
    wsState.snapshotRescueTimer = setTimeout(async () => {
      wsState.snapshotRescueTimer = null;
      if (wsState.socket !== ws || wsState.gotFirstFrame || !state.activeDevice?.isRunning) return;
      try {
        const res = await callServer("app_frame", { device: serial });
        if (wsState.gotFirstFrame || !state.activeDevice?.isRunning) return;
        if (res?.dataUrl) {
          els.screenImg.src = res.dataUrl;
          els.liveCanvas.classList.add("hidden");
          els.screenImg.classList.remove("hidden");
          if (res.display) {
            state.display = res.display;
            fitViewport();
          }
          const d = state.display;
          els.streamMetaPill.textContent = d ? `Snapshot · ${d.width}×${d.height}` : "Snapshot";
        }
        if (ws.readyState !== WebSocket.OPEN) {
          startFallbackPolling();
        }
      } catch (err) {
        if (/stopped|offline|not found/i.test(err?.message || "")) {
          handleRemoteDeviceStopped(serial, err.message);
        }
      }
    }, 2400);
  }, 2600);

  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      handleBinaryPacket(ev.data);
      return;
    }
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "meta") {
        if (msg.display) {
          state.display = msg.display;
          fitViewport();
        }
        updateStreamMetaLabel(wsState.isActiveMotion ? wsState.displayedFps : null);
      } else if (msg.type === "device_stopped") {
        handleRemoteDeviceStopped(msg.serial || serial, msg.reason);
      } else if (msg.type === "error") {
        showToast(msg.message, 3200);
        if (!wsState.gotFirstFrame) startFallbackPolling();
      } else if (msg.type === "ack" && msg.reqId && wsState.pendingReqs.has(msg.reqId)) {
        const p = wsState.pendingReqs.get(msg.reqId);
        wsState.pendingReqs.delete(msg.reqId);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error || "Interaction failed"));
      }
    } catch {
      // ignore
    }
  };

  ws.onerror = () => {
    if (wsState.socket !== ws) return;
    if (!wsState.gotFirstFrame) {
      wsState.reconnectFailures += 1;
      if (wsState.reconnectFailures >= 2) {
        scheduleSyncRefresh(150);
      }
    }
  };

  ws.onclose = (ev) => {
    if (wsState.firstFrameTimer) {
      clearTimeout(wsState.firstFrameTimer);
      wsState.firstFrameTimer = null;
    }
    if (wsState.snapshotRescueTimer) {
      clearTimeout(wsState.snapshotRescueTimer);
      wsState.snapshotRescueTimer = null;
    }
    if (wsState.socket === ws) {
      wsState.socket = null;
      const stoppedReason = ev.code === 1000 || /stop|offline|shutdown/i.test(ev.reason || "");
      if (stoppedReason) {
        handleRemoteDeviceStopped(serial, ev.reason);
        return;
      }
      if (state.activeDevice?.isRunning && state.transportMode === "h264-ws") {
        wsState.reconnectFailures += 1;
        if (wsState.reconnectFailures >= 3 && !wsState.gotFirstFrame) {
          startFallbackPolling();
        } else if (wsState.reconnectFailures >= 2) {
          // Verify with server that device is still alive before reconnecting
          scheduleSyncRefresh(250);
        } else {
          wsState.reconnectTimer = setTimeout(() => connectStream(), 1200);
        }
      }
    }
  };
}

// ============================================================================
// Multi-Instance Event Sync Bus (Global Sidebar <-> Side Pane Live Sync)
// ============================================================================
function scheduleSyncRefresh(delayMs = 100, requestedDevice = null) {
  if (eventBusState.refreshTimer) clearTimeout(eventBusState.refreshTimer);
  eventBusState.refreshTimer = setTimeout(() => {
    eventBusState.refreshTimer = null;
    refreshState(requestedDevice || state.activeDevice?.id);
  }, delayMs);
}

function clearBootPoll() {
  if (eventBusState.bootPollTimer) {
    clearTimeout(eventBusState.bootPollTimer);
    eventBusState.bootPollTimer = null;
  }
}

function ensureBootPoll(intervalMs = 2000) {
  if (eventBusState.bootPollTimer) return;
  eventBusState.bootPollTimer = setTimeout(() => {
    eventBusState.bootPollTimer = null;
    if (state.booting || state.activeDevice?.isBooting || state.activeDevice?.isStopping) {
      refreshState(state.activeDevice?.id);
    }
  }, intervalMs);
}

function connectEventBus(wsOrigin) {
  if (!wsOrigin) return;
  if (
    eventBusState.socket &&
    eventBusState.origin === wsOrigin &&
    (eventBusState.socket.readyState === WebSocket.OPEN ||
      eventBusState.socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  if (eventBusState.reconnectTimer) {
    clearTimeout(eventBusState.reconnectTimer);
    eventBusState.reconnectTimer = null;
  }
  if (eventBusState.socket) {
    try {
      eventBusState.socket.onclose = null;
      eventBusState.socket.onerror = null;
      eventBusState.socket.close();
    } catch {
      // ignore
    }
    eventBusState.socket = null;
  }

  eventBusState.origin = wsOrigin;
  try {
    const ws = createHostWebSocket(`${wsOrigin}/?channel=events`);
    eventBusState.socket = ws;

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "booting") {
          if (!state.activeDevice?.isRunning) {
            state.booting = true;
            els.bootingTitle.textContent = `Booting ${msg.avd || state.activeDevice?.name || "Android AVD"}…`;
            renderStageVisibility();
            ensureBootPoll(2000);
          }
        } else if (msg.type === "device_stopped") {
          handleRemoteDeviceStopped(msg.serial, msg.reason);
        } else if (msg.type === "state_changed") {
          if (!state.localBootInFlight) {
            state.booting = false;
          }
          scheduleSyncRefresh(100, msg.activeId || null);
        } else if (msg.type === "gps_presets_changed" && Array.isArray(msg.gpsPresets)) {
          state.gpsPresets = msg.gpsPresets;
          renderGpsPresets();
        } else if (msg.type === "settings_changed" && msg.settings) {
          applySettingsState(msg.settings);
        } else if (msg.type === "network_changed" && msg.status) {
          applyNetworkStatus(msg.status);
          if (state.activeDrawer === "network") pullNetworkList({ silent: true });
        } else if (msg.type === "inspector_enriched") {
          handleInspectorEnrichedEvent(msg);
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      if (eventBusState.socket === ws) {
        eventBusState.socket = null;
        eventBusState.reconnectTimer = setTimeout(() => {
          eventBusState.reconnectTimer = null;
          if (state.stream?.wsOrigin) connectEventBus(state.stream.wsOrigin);
        }, 2500);
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  } catch {
    // ignore if CSP/origin rejects
  }
}

function handleViewResync() {
  const now = Date.now();
  if (now - eventBusState.lastFocusRefresh < 2500) return;
  eventBusState.lastFocusRefresh = now;
  if (state.stream?.wsOrigin) connectEventBus(state.stream.wsOrigin);
  if (!state.localBootInFlight) {
    refreshState(state.activeDevice?.id);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") handleViewResync();
});
window.addEventListener("focus", handleViewResync);

// ============================================================================
// Live Multi-Touch, Pinch-to-Zoom, Scroll Wheel & Physical Keyboard
// ============================================================================
let pointerState = null;
const pinchState = { optionHeld: false, pointerOver: false, anchor: { rx: 0.5, ry: 0.5 }, lastPtr: { rx: 0.65, ry: 0.5 } };

function isAltKeyEvent(e) {
  return Boolean(e && (e.key === "Alt" || e.key === "AltGraph" || e.code === "AltLeft" || e.code === "AltRight"));
}

function isTextInputElement(el) {
  if (!el || el.nodeType !== 1) return false;
  const tag = (el.tagName || "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}

function isTextInputFocused(e) {
  return isTextInputElement(document.activeElement) || isTextInputElement(e?.target);
}

function resetTouchAndPinchState() {
  pinchState.optionHeld = false;
  pinchState.pointerOver = false;
  if (pointerState) {
    finishPointer(null);
  } else {
    updateTouchVisuals();
  }
}

function toScreenPoint(clientX, clientY) {
  const r = els.screenFrame.getBoundingClientRect();
  const rx = clamp((clientX - r.left) / Math.max(1, r.width), 0, 1);
  const ry = clamp((clientY - r.top) / Math.max(1, r.height), 0, 1);
  const dw = state.display?.width || 1080;
  const dh = state.display?.height || 2400;
  return {
    rx,
    ry,
    px: rx * r.width,
    py: ry * r.height,
    x: Math.round(rx * dw),
    y: Math.round(ry * dh),
  };
}

function getPinchFingers() {
  const dx = pinchState.lastPtr.rx - pinchState.anchor.rx;
  const dy = pinchState.lastPtr.ry - pinchState.anchor.ry;
  return {
    f1: { rx: clamp(pinchState.anchor.rx + dx, 0.01, 0.99), ry: clamp(pinchState.anchor.ry + dy, 0.01, 0.99) },
    f2: { rx: clamp(pinchState.anchor.rx - dx, 0.01, 0.99), ry: clamp(pinchState.anchor.ry - dy, 0.01, 0.99) },
  };
}

function updateTouchVisuals() {
  const r = els.screenFrame.getBoundingClientRect();
  const w = r.width;
  const h = r.height;

  if (state.inspectorOpen || !state.activeDevice?.isRunning || w < 10 || h < 10) {
    els.deviceShell.classList.remove("pinch-mode");
    els.touchDot1.classList.add("hidden");
    els.touchDot2.classList.add("hidden");
    els.pinchCenter.classList.add("hidden");
    return;
  }

  const showPinch =
    (pointerState && pointerState.mode === "touch2") ||
    (pinchState.optionHeld && pinchState.pointerOver && (!pointerState || pointerState.mode === "touch2"));

  if (showPinch) {
    const { f1, f2 } = getPinchFingers();
    const active = Boolean(pointerState && pointerState.mode === "touch2");
    els.touchDot1.style.transform = `translate3d(${f1.rx * w}px, ${f1.ry * h}px, 0)`;
    els.touchDot2.style.transform = `translate3d(${f2.rx * w}px, ${f2.ry * h}px, 0)`;
    els.touchDot1.classList.toggle("active", active);
    els.touchDot2.classList.toggle("active", active);
    els.touchDot1.classList.remove("hidden");
    els.touchDot2.classList.remove("hidden");
    els.pinchCenter.style.transform = `translate3d(${pinchState.anchor.rx * w}px, ${pinchState.anchor.ry * h}px, 0)`;
    els.pinchCenter.classList.remove("hidden");
    els.deviceShell.classList.add("pinch-mode");
    return;
  }

  els.deviceShell.classList.remove("pinch-mode");
  els.touchDot2.classList.add("hidden");
  els.pinchCenter.classList.add("hidden");
  if (pointerState && pointerState.mode === "touch1") {
    els.touchDot1.style.transform = `translate3d(${pointerState.px}px, ${pointerState.py}px, 0)`;
    els.touchDot1.classList.add("active");
    els.touchDot1.classList.remove("hidden");
  } else {
    els.touchDot1.classList.add("hidden");
  }
}

els.screenFrame.addEventListener("pointerenter", (e) => {
  pinchState.pointerOver = true;
  pinchState.optionHeld = Boolean(e.altKey) && !isTextInputFocused();
  const pt = toScreenPoint(e.clientX, e.clientY);
  pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };
  updateTouchVisuals();
});
els.screenFrame.addEventListener("pointerleave", (e) => {
  pinchState.pointerOver = false;
  if (!pointerState) {
    pinchState.optionHeld = Boolean(e?.altKey) && !isTextInputFocused();
    updateTouchVisuals();
  }
});

els.screenFrame.addEventListener("pointerdown", (e) => {
  if (state.inspectorOpen) return;
  if (e.button !== 0) return;
  els.deviceShell.focus({ preventScroll: true });

  const pt = toScreenPoint(e.clientX, e.clientY);
  const wsReady = wsState.socket && wsState.socket.readyState === WebSocket.OPEN;
  pinchState.pointerOver = true;
  pinchState.optionHeld = Boolean(e.altKey);

  if (e.altKey && wsReady) {
    pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };
    const { f1, f2 } = getPinchFingers();
    pointerState = {
      mode: "touch2",
      pointerId: e.pointerId,
      lastSendMs: performance.now(),
      px: pt.px,
      py: pt.py,
    };
    wsSend({ type: "touch2", phase: "d", rx1: f1.rx, ry1: f1.ry, rx2: f2.rx, ry2: f2.ry });
  } else if (wsReady) {
    pointerState = {
      mode: "touch1",
      pointerId: e.pointerId,
      lastSendMs: performance.now(),
      startRx: pt.rx,
      startRy: pt.ry,
      startTime: Date.now(),
      rx: pt.rx,
      ry: pt.ry,
      px: pt.px,
      py: pt.py,
    };
    wsSend({ type: "touch", phase: "d", pointerId: 1, rx: pt.rx, ry: pt.ry });
  } else {
    pointerState = {
      mode: "fallback",
      pointerId: e.pointerId,
      startRx: pt.rx,
      startRy: pt.ry,
      startX: pt.x,
      startY: pt.y,
      startTime: Date.now(),
      moved: false,
      px: pt.px,
      py: pt.py,
    };
  }

  try {
    els.screenFrame.setPointerCapture(e.pointerId);
  } catch {
    // ignore
  }
  updateTouchVisuals();
});

els.screenFrame.addEventListener("pointermove", (e) => {
  if (state.inspectorOpen) return;
  const pt = toScreenPoint(e.clientX, e.clientY);

  // Self-heal modifier state (e.g., if Alt keyup was lost on window blur or OS shortcut)
  const altNow = Boolean(e.altKey) && (!isTextInputFocused() || pointerState?.mode === "touch2");
  const altChanged = pinchState.optionHeld !== altNow;
  pinchState.optionHeld = altNow;

  // Self-heal dropped pointerup inside sandboxed iframes
  if (pointerState && e.buttons === 0) {
    finishPointer(e);
    return;
  }

  if (!pointerState) {
    if (pinchState.optionHeld) {
      pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };
      updateTouchVisuals();
    } else if (altChanged) {
      updateTouchVisuals();
    }
    return;
  }

  if (pointerState.mode === "touch2" && !altNow) {
    finishPointer(e);
    return;
  }

  pointerState.px = pt.px;
  pointerState.py = pt.py;
  const now = performance.now();

  if (pointerState.mode === "touch1") {
    pointerState.rx = pt.rx;
    pointerState.ry = pt.ry;
    if (now - pointerState.lastSendMs >= 4) {
      pointerState.lastSendMs = now;
      wsSend({ type: "touch", phase: "m", pointerId: 1, rx: pt.rx, ry: pt.ry });
    }
  } else if (pointerState.mode === "touch2") {
    pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };
    if (now - pointerState.lastSendMs >= 8) {
      pointerState.lastSendMs = now;
      const { f1, f2 } = getPinchFingers();
      wsSend({ type: "touch2", phase: "m", rx1: f1.rx, ry1: f1.ry, rx2: f2.rx, ry2: f2.ry });
    }
  } else if (pointerState.mode === "fallback") {
    if (Math.hypot(pt.x - pointerState.startX, pt.y - pointerState.startY) > 16) {
      pointerState.moved = true;
    }
  }
  updateTouchVisuals();
});

function finishPointer(e) {
  if (!pointerState) return;
  const ps = pointerState;
  pointerState = null;
  if (e && typeof e.altKey === "boolean") {
    pinchState.optionHeld = Boolean(e.altKey) && !isTextInputFocused();
  }
  try {
    els.screenFrame.releasePointerCapture(ps.pointerId);
  } catch {
    // ignore
  }
  const pt = e ? toScreenPoint(e.clientX, e.clientY) : { rx: ps.rx || 0.5, ry: ps.ry || 0.5, x: ps.startX, y: ps.startY };

  if (ps.mode === "touch1") {
    wsSend({ type: "touch", phase: "u", pointerId: 1, rx: pt.rx, ry: pt.ry });
  } else if (ps.mode === "touch2") {
    pinchState.lastPtr = { rx: pt.rx, ry: pt.ry };
    const { f1, f2 } = getPinchFingers();
    wsSend({ type: "touch2", phase: "u", rx1: f1.rx, ry1: f1.ry, rx2: f2.rx, ry2: f2.ry });
  } else if (ps.mode === "fallback") {
    const elapsed = (Date.now() - ps.startTime) / 1000;
    if (ps.moved) {
      interact("swipe", { startX: ps.startX, startY: ps.startY, endX: pt.x, endY: pt.y, duration: clamp(elapsed, 0.12, 1.2) }).catch(() => {});
    } else {
      interact("tap", { x: pt.x, y: pt.y, hold: elapsed >= 0.55 ? Math.min(2, elapsed) : 0 }).catch(() => {});
    }
  }

  // Live Macro Recorder hook (Perfetto Automation)
  if ((ps.mode === "touch1" || ps.mode === "fallback") && profilerCtrl?.isRecordingMacro?.()) {
    const durMs = Math.max(80, Math.min(3000, Date.now() - (ps.startTime || Date.now())));
    const sRx = ps.startRx ?? pt.rx;
    const sRy = ps.startRy ?? pt.ry;
    const dist = Math.hypot(pt.rx - sRx, pt.ry - sRy);
    if (dist >= 0.025) {
      profilerCtrl.recordMacroStep({
        type: "swipe",
        startRx: Math.round(sRx * 100) / 100,
        startRy: Math.round(sRy * 100) / 100,
        endRx: Math.round(pt.rx * 100) / 100,
        endRy: Math.round(pt.ry * 100) / 100,
        durationMs: Math.max(120, Math.min(1200, durMs)),
      });
    } else {
      profilerCtrl.recordMacroStep({
        type: "tap",
        rx: Math.round(pt.rx * 100) / 100,
        ry: Math.round(pt.ry * 100) / 100,
        ...(durMs >= 500 ? { holdMs: durMs } : {}),
      });
    }
  }
  updateTouchVisuals();
}

els.screenFrame.addEventListener("pointerup", finishPointer);
els.screenFrame.addEventListener("pointercancel", finishPointer);
els.screenFrame.addEventListener("lostpointercapture", (e) => {
  if (pointerState && pointerState.pointerId === e.pointerId) {
    finishPointer(null);
  }
});

// Native Android scroll via scrcpy INJECT_SCROLL_EVENT (mouse wheel / 2-finger trackpad)
els.screenFrame.addEventListener(
  "wheel",
  (e) => {
    if (state.inspectorOpen) return;
    if (!wsState.socket || wsState.socket.readyState !== WebSocket.OPEN) return;
    e.preventDefault();
    const pt = toScreenPoint(e.clientX, e.clientY);
    if (e.ctrlKey) {
      // Trackpad pinch gesture -> quick 2-finger zoom burst
      const dir = e.deltaY < 0 ? 1 : -1;
      const r0 = dir > 0 ? 0.08 : 0.22;
      const r1 = dir > 0 ? 0.22 : 0.08;
      wsSend({ type: "touch2", phase: "d", rx1: clamp(pt.rx - r0, 0.02, 0.98), ry1: pt.ry, rx2: clamp(pt.rx + r0, 0.02, 0.98), ry2: pt.ry });
      setTimeout(() => {
        wsSend({ type: "touch2", phase: "m", rx1: clamp(pt.rx - r1, 0.02, 0.98), ry1: pt.ry, rx2: clamp(pt.rx + r1, 0.02, 0.98), ry2: pt.ry });
        wsSend({ type: "touch2", phase: "u", rx1: clamp(pt.rx - r1, 0.02, 0.98), ry1: pt.ry, rx2: clamp(pt.rx + r1, 0.02, 0.98), ry2: pt.ry });
      }, 45);
      return;
    }
    const hscroll = clamp(-e.deltaX / 24, -12, 12);
    const vscroll = clamp(-e.deltaY / 24, -12, 12);
    if (Math.abs(hscroll) > 0.02 || Math.abs(vscroll) > 0.02) {
      wsSend({ type: "scroll", rx: pt.rx, ry: pt.ry, hscroll, vscroll });
    }
  },
  { passive: false }
);

// Direct physical keyboard typing + global shortcuts
const KEY_TO_ANDROID = {
  Enter: 66,
  Backspace: 67,
  Delete: 112,
  Tab: 61,
  Escape: 111,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Home: 122,
  End: 123,
};

function matchKey(e, ch) {
  const k = (e.key || "").toLowerCase();
  if (k === ch) return true;
  if (ch.length === 1 && ch >= "a" && ch <= "z") return e.code === `Key${ch.toUpperCase()}`;
  if (ch === "[") return e.code === "BracketLeft";
  if (ch === "\\") return e.code === "Backslash";
  if (ch === ",") return e.code === "Comma";
  return false;
}

window.addEventListener("keydown", (e) => {
  if (isAltKeyEvent(e)) {
    if (!isTextInputFocused(e) && !state.inspectorOpen && state.activeDevice?.isRunning) {
      pinchState.optionHeld = true;
      if (!pointerState) {
        pinchState.anchor = { rx: 0.5, ry: 0.5 };
      }
      updateTouchVisuals();
    }
  } else if (!e.altKey && pinchState.optionHeld) {
    pinchState.optionHeld = false;
    updateTouchVisuals();
  }

  // Never intercept shortcuts or typing while user is focused in an input/textarea/select
  if (isTextInputFocused(e)) return;

  // Global shortcuts (Cmd on macOS / Ctrl on Win & Linux)
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.altKey && e.shiftKey && matchKey(e, "d")) {
    e.preventDefault();
    triggerNotificationToggle(true);
    return;
  }

  if (mod && !e.altKey) {
    if (!e.shiftKey) {
      if (matchKey(e, ",")) { e.preventDefault(); setActiveDrawer("settings"); return; }
      if (matchKey(e, "\\")) { e.preventDefault(); applyRailWidth(state.railWidth > 44 ? 44 : state.lastExpandedRailWidth); return; }
      if (matchKey(e, "p")) { e.preventDefault(); triggerButton("power"); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); triggerButton("volume-up"); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); triggerButton("volume-down"); return; }
      if (e.key === "ArrowLeft") { e.preventDefault(); triggerRotate("left"); return; }
      if (e.key === "ArrowRight") { e.preventDefault(); triggerRotate("right"); return; }
      if (matchKey(e, "[")) { e.preventDefault(); triggerButton("back"); return; }
      if (matchKey(e, "h")) { e.preventDefault(); triggerButton("home"); return; }
      if (matchKey(e, "i")) { e.preventDefault(); toggleInspector(); return; }
      if (matchKey(e, "s")) { e.preventDefault(); saveScreenshot(); return; }
    } else {
      if (matchKey(e, "m")) { e.preventDefault(); triggerButton("mute"); return; }
      if (matchKey(e, "h")) { e.preventDefault(); triggerButton("home"); return; }
      if (matchKey(e, "r")) { e.preventDefault(); triggerButton("recents"); return; }
      if (matchKey(e, "d")) { e.preventDefault(); triggerNotificationToggle(false); return; }
      if (matchKey(e, "a")) { e.preventDefault(); els.btnDarkMode.click(); return; }
      if (matchKey(e, "c")) { e.preventDefault(); toggleInspector(); return; }
      if (matchKey(e, "p")) { e.preventDefault(); setActiveDrawer("apps"); return; }
      if (matchKey(e, "l")) { e.preventDefault(); setActiveDrawer("logcat"); return; }
      if (matchKey(e, "n")) { e.preventDefault(); setActiveDrawer("network"); return; }
      if (matchKey(e, "o")) { e.preventDefault(); setActiveDrawer("profiler"); return; }
      if (matchKey(e, "y")) { e.preventDefault(); setActiveDrawer("data"); return; }
      if (matchKey(e, "e")) { e.preventDefault(); setActiveDrawer("extended"); return; }
      if (matchKey(e, "v")) { e.preventDefault(); els.btnRecord.click(); return; }
      if (matchKey(e, "k")) { e.preventDefault(); attachCurrentScreenToChat(); return; }
    }
  }

  if (
    e.key === "Escape" &&
    state.activeDrawer &&
    !activeSelectCtrl &&
    !deviceMenuState.open &&
    document.activeElement !== els.deviceShell
  ) {
    e.preventDefault();
    setActiveDrawer(null);
    return;
  }

  // Never forward dock panel or Visual Review inspector keys to live Android device
  if (e.defaultPrevented || state.inspectorOpen || e.target?.closest?.("#dockPanel")) return;

  if (!state.activeDevice?.isRunning) return;

  if (KEY_TO_ANDROID[e.key] !== undefined) {
    e.preventDefault();
    const code = KEY_TO_ANDROID[e.key];
    if (!wsSend({ type: "key", keycode: code })) {
      interact("key", { keycode: code }).catch(() => {});
    }
    return;
  }

  if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    if (!wsSend({ type: "text", text: e.key })) {
      interact("type", { text: e.key }).catch(() => {});
    }
  }
});

window.addEventListener("keyup", (e) => {
  if (isAltKeyEvent(e) || (!e.altKey && pinchState.optionHeld)) {
    pinchState.optionHeld = false;
    if (pointerState?.mode === "touch2") {
      finishPointer(null);
    } else {
      updateTouchVisuals();
    }
  }
});

window.addEventListener("blur", resetTouchAndPinchState);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) resetTouchAndPinchState();
});
window.addEventListener("mouseout", (e) => {
  if (!e.relatedTarget && !pointerState) {
    pinchState.pointerOver = false;
    pinchState.optionHeld = false;
    updateTouchVisuals();
  }
});

// ============================================================================
// Custom Device / AVD Dropdown (agy-powertools style)
// ============================================================================
function positionDeviceMenu() {
  const r = els.devicePickerBtn.getBoundingClientRect();
  els.deviceMenu.style.left = `${clamp(Math.round(r.left), 8, window.innerWidth - 310)}px`;
  els.deviceMenu.style.top = `${Math.round(r.bottom + 6)}px`;
}

function setDeviceMenuOpen(open) {
  deviceMenuState.open = Boolean(open);
  els.deviceMenu.classList.toggle("hidden", !deviceMenuState.open);
  els.devicePickerBtn.setAttribute("aria-expanded", deviceMenuState.open ? "true" : "false");
  if (deviceMenuState.open) {
    setActiveDrawer(null);
    positionDeviceMenu();
    els.deviceSearchInput.value = "";
    deviceMenuState.focusedIdx = -1;
    renderDeviceMenuList();
    requestAnimationFrame(() => els.deviceSearchInput.focus({ preventScroll: true }));
  }
}

function renderDeviceMenuList() {
  els.deviceMenuList.innerHTML = "";
  const q = (els.deviceSearchInput.value || "").trim().toLowerCase();
  const list = q
    ? state.devices.filter(
        (d) =>
          (d.name || "").toLowerCase().includes(q) ||
          (d.runtime || "").toLowerCase().includes(q) ||
          (d.serial || "").toLowerCase().includes(q) ||
          (d.avdName || "").toLowerCase().includes(q)
      )
    : state.devices;

  const running = list.filter((d) => d.isRunning);
  const stopped = list.filter((d) => !d.isRunning);

  const addGroup = (label, items) => {
    if (!items.length) return;
    const head = document.createElement("div");
    head.className = "device-menu-group";
    head.innerHTML = `<span>${label}</span><span class="device-menu-count">${items.length}</span>`;
    els.deviceMenuList.appendChild(head);

    for (const d of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "device-option";
      btn.setAttribute("role", "option");
      const sel = Boolean(state.activeDevice && d.id === state.activeDevice.id);
      btn.setAttribute("aria-selected", sel ? "true" : "false");
      btn.dataset.id = d.id;

      const sub = [
        d.runtime,
        d.serial ? d.serial : d.playStore ? "Play Store" : "Stopped AVD",
      ]
        .filter(Boolean)
        .join(" · ");

      btn.innerHTML = `
        <span class="opt-dot${d.isRunning ? " running" : ""}"></span>
        <span class="opt-copy">
          <span class="opt-name"></span>
          <span class="opt-runtime"></span>
        </span>
        <svg class="opt-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3.5 8.4l2.8 2.9 6.2-6.4"/>
        </svg>
      `;
      btn.querySelector(".opt-name").textContent = d.name;
      btn.querySelector(".opt-runtime").textContent = sub;
      btn.addEventListener("click", () => selectDevice(d.id));
      els.deviceMenuList.appendChild(btn);
    }
  };

  addGroup("Running", running);
  addGroup("Available AVDs", stopped);

  if (!list.length) {
    const empty = document.createElement("div");
    empty.className = "device-menu-empty";
    empty.textContent = state.devices.length ? `No devices match "${q}"` : "No Android AVDs or devices found";
    els.deviceMenuList.appendChild(empty);
  }

  const isEmu = Boolean(state.activeDevice?.isEmulator);
  els.deviceMenuFooter.classList.toggle("hidden", !isEmu);
  els.btnMenuStopEmu.disabled = !state.activeDevice?.isRunning;
}

function renderDevicePickerButton() {
  const dev = state.activeDevice;
  els.statusDot.classList.remove("live", "booting");
  if (state.booting || dev?.isBooting || dev?.isStopping) {
    els.statusDot.classList.add("booting");
  } else if (dev?.isRunning) {
    els.statusDot.classList.add("live");
  }

  if (dev) {
    els.devicePickerName.textContent = dev.name;
    const rt = dev.apiLevel ? `API ${dev.apiLevel}` : dev.runtime || "";
    els.devicePickerRuntime.textContent = rt;
    els.devicePickerRuntime.classList.toggle("hidden", !rt);
    els.devicePickerBtn.dataset.tip = `${dev.name} · ${dev.runtime} (${dev.state})`;
  } else {
    els.devicePickerName.textContent = "No Android AVDs";
    els.devicePickerRuntime.classList.add("hidden");
  }
  if (deviceMenuState.open) renderDeviceMenuList();
}

async function selectDevice(id) {
  setDeviceMenuOpen(false);
  if (!id || id === state.activeDevice?.id) return;
  resetTouchAndPinchState();
  stopAllStreams();
  closeInspector();
  await refreshState(id);
}

els.devicePickerBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  setDeviceMenuOpen(!deviceMenuState.open);
});
els.deviceSearchInput.addEventListener("input", () => {
  deviceMenuState.focusedIdx = -1;
  renderDeviceMenuList();
});
els.deviceSearchInput.addEventListener("keydown", (e) => {
  const opts = Array.from(els.deviceMenuList.querySelectorAll(".device-option"));
  if (e.key === "Escape") {
    setDeviceMenuOpen(false);
    return;
  }
  if (!opts.length) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    deviceMenuState.focusedIdx = (deviceMenuState.focusedIdx + 1) % opts.length;
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    deviceMenuState.focusedIdx = (deviceMenuState.focusedIdx - 1 + opts.length) % opts.length;
  } else if (e.key === "Enter" && deviceMenuState.focusedIdx >= 0) {
    e.preventDefault();
    opts[deviceMenuState.focusedIdx].click();
    return;
  } else {
    return;
  }
  opts.forEach((o, i) => o.classList.toggle("focused", i === deviceMenuState.focusedIdx));
  opts[deviceMenuState.focusedIdx]?.scrollIntoView({ block: "nearest" });
});

document.addEventListener("click", (e) => {
  if (deviceMenuState.open && !els.devicePicker.contains(e.target)) {
    setDeviceMenuOpen(false);
  }
});

// ============================================================================
// Unified Docked DevTools Split Panel (Side Split ↔ Bottom Split)
// ============================================================================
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
    els.appShell.style.setProperty("--dock-w", `${effW}px`);
    els.dockResizer?.setAttribute("aria-orientation", "vertical");
  } else {
    const maxH = rect.height > 0 ? Math.max(190, Math.round(rect.height - 220)) : 520;
    const effH = clamp(Math.round(state.dockHeight), 190, maxH);
    els.appShell.style.setProperty("--dock-h", `${effH}px`);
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
  writePref("agy_android_dock_mode", state.dockMode);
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
    if (!state.activeDrawer) return;
    dragging = true;
    mode = state.effectiveDockMode;
    startX = e.clientX;
    startY = e.clientY;
    const panelRect = els.dockPanel.getBoundingClientRect();
    startSize = mode === "side" ? panelRect.width : panelRect.height;
    els.dockResizer.classList.add("active");
    els.appShell.classList.add(mode === "side" ? "resizing" : "resizing-dock-y");
    els.dockResizer.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  els.dockResizer.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const rect = els.stageSplit.getBoundingClientRect();
    if (mode === "side") {
      const maxW = Math.max(320, Math.round(rect.width - 240));
      const nextW = clamp(Math.round(startSize + (startX - e.clientX)), 320, maxW);
      state.dockWidth = nextW;
      els.appShell.style.setProperty("--dock-w", `${nextW}px`);
    } else {
      const maxH = Math.max(190, Math.round(rect.height - 220));
      const nextH = clamp(Math.round(startSize + (startY - e.clientY)), 190, maxH);
      state.dockHeight = nextH;
      els.appShell.style.setProperty("--dock-h", `${nextH}px`);
    }
    fitViewport();
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    els.dockResizer.classList.remove("active");
    els.appShell.classList.remove("resizing", "resizing-dock-y");
    if (mode === "side") writePref("agy_android_dock_w", state.dockWidth);
    else writePref("agy_android_dock_h", state.dockHeight);
    fitViewport();
  };
  els.dockResizer.addEventListener("pointerup", endDrag);
  els.dockResizer.addEventListener("pointercancel", endDrag);

  els.dockResizer.addEventListener("dblclick", () => {
    if (state.effectiveDockMode === "side") {
      state.dockWidth = DOCK_DEFAULT_W;
      writePref("agy_android_dock_w", DOCK_DEFAULT_W);
    } else {
      state.dockHeight = DOCK_DEFAULT_H;
      writePref("agy_android_dock_h", DOCK_DEFAULT_H);
    }
    syncDockLayout();
    fitViewport();
  });

  new ResizeObserver(() => {
    syncDockLayout();
  }).observe(els.stageSplit);
})();

els.dockTabs?.querySelectorAll(".dock-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    setActiveDrawer(tab.dataset.dockTab, { forceOpen: true });
  });
});
els.btnDockPosition?.addEventListener("click", toggleDockMode);
els.btnDockClose?.addEventListener("click", () => setActiveDrawer(null));

let profilerCtrl = null;
let dataCtrl = null;

function setActiveDrawer(name, { forceOpen = false } = {}) {
  const prevDrawer = state.activeDrawer;
  const nextDrawer = !name ? null : !forceOpen && prevDrawer === name ? null : name;
  state.activeDrawer = nextDrawer;

  // Auto-compact expanded Action Rail when opening DevTools, restore on close
  if (!prevDrawer && nextDrawer) {
    if (state.railWidth > 44) {
      state.railExpandedBeforeDock = state.railWidth;
      applyRailWidth(44, { fromAutoDock: true });
    }
  } else if (prevDrawer && !nextDrawer) {
    if (state.railExpandedBeforeDock && state.railExpandedBeforeDock > 44) {
      const restoreW = state.railExpandedBeforeDock;
      state.railExpandedBeforeDock = null;
      applyRailWidth(restoreW, { fromAutoDock: true });
    }
  }

  const isOpen = Boolean(nextDrawer);
  els.dockPanel?.classList.toggle("hidden", !isOpen);
  els.dockResizer?.classList.toggle("hidden", !isOpen);

  els.inspectorDrawer?.classList.toggle("hidden", nextDrawer !== "inspector");
  els.extendedDrawer.classList.toggle("hidden", nextDrawer !== "extended");
  els.appsDrawer.classList.toggle("hidden", nextDrawer !== "apps");
  els.logcatDrawer.classList.toggle("hidden", nextDrawer !== "logcat");
  els.networkDrawer.classList.toggle("hidden", nextDrawer !== "network");
  els.profilerDrawer?.classList.toggle("hidden", nextDrawer !== "profiler");
  els.dataDrawer?.classList.toggle("hidden", nextDrawer !== "data");
  els.settingsDrawer?.classList.toggle("hidden", nextDrawer !== "settings");

  els.btnInspect.classList.toggle("active", nextDrawer === "inspector" && state.inspectorOpen);
  els.btnExtended.classList.toggle("active", nextDrawer === "extended");
  els.btnApps.classList.toggle("active", nextDrawer === "apps");
  els.btnLogcat.classList.toggle("active", nextDrawer === "logcat");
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
  if (nextDrawer) setDeviceMenuOpen(false);
  if (nextDrawer === "inspector") {
    if (state.activeDevice?.isRunning) {
      loadInspector();
    } else {
      inspectorTree.setError("Boot an Android emulator or connect a device to inspect UI.");
    }
  }
  if (nextDrawer === "apps") renderAppsList();
  if (nextDrawer === "extended") renderExtendedUI();
  if (nextDrawer === "settings") {
    renderShortcutsGrid();
    if (!state.settings) loadCaptureSettings();
  }
  if (nextDrawer === "logcat") {
    refreshLogApps({ silent: true });
    pullLogcat();
  } else if (logState.autoLive) {
    setLogAutoLive(false);
  }
  if (nextDrawer === "network") {
    pullNetworkList({ silent: true });
    syncNetworkPoller();
  } else {
    stopNetworkPoller();
  }
  profilerCtrl?.setOpen(nextDrawer === "profiler");
  dataCtrl?.setOpen(nextDrawer === "data");
}

syncDockLayout();

// ============================================================================
// AGY Minimal Reusable Components: Custom Select, Toggle Switch, Slider
// ============================================================================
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
  const minW = Math.min(maxAllowed, Math.max(rect.width, 148));
  menu.style.minWidth = `${Math.round(minW)}px`;
  menu.style.maxWidth = `${Math.round(maxAllowed)}px`;
  menu.style.left = `${Math.round(clamp(rect.left, 8, window.innerWidth - minW - 8))}px`;

  // Measure height after un-hiding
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
    if (searchInput) {
      setTimeout(() => searchInput.focus(), 10);
    }
  };

  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    openMenu();
  });

  btn.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      if (activeSelectCtrl !== ctrl) {
        e.preventDefault();
        openMenu();
      }
    }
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
  if (e.key === "Escape") {
    e.preventDefault();
    const b = activeSelectCtrl.btn;
    closeAgySelect();
    b.focus();
  } else if (e.key === "ArrowDown") {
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

// Instantiate all 5 AGY Minimal Custom Selects
const selects = {
  batStatus: createAgySelect({
    mountEl: els.batStatusSelect,
    value: "charging",
    options: [
      { value: "charging", label: "Charging", dot: "#22c55e" },
      { value: "discharging", label: "Discharging", dot: "#f59e0b" },
      { value: "not-charging", label: "Not Charging", dot: "#9a9da6" },
      { value: "full", label: "Full", dot: "#3b82f6" },
    ],
  }),
  netSpeed: createAgySelect({
    mountEl: els.netSpeedSelect,
    value: "full",
    options: [
      { value: "full", label: "Full · Unthrottled", hint: "5G", dot: "#22c55e" },
      { value: "lte", label: "LTE", hint: "4G", dot: "#34d399" },
      { value: "hsdpa", label: "HSDPA", hint: "3.5G", dot: "#60a5fa" },
      { value: "umts", label: "UMTS", hint: "3G", dot: "#f59e0b" },
      { value: "edge", label: "EDGE", hint: "2.5G", dot: "#fb923c" },
      { value: "gprs", label: "GPRS", hint: "2G", dot: "#f87171" },
      { value: "gsm", label: "GSM · Slowest", hint: "Min", dot: "#ef4444" },
    ],
  }),
  netSignal: createAgySelect({
    mountEl: els.netSignalSelect,
    value: "4",
    options: [
      { value: "4", label: "Great", hint: "4/4", dot: "#22c55e" },
      { value: "3", label: "Good", hint: "3/4", dot: "#4ade80" },
      { value: "2", label: "Moderate", hint: "2/4", dot: "#f59e0b" },
      { value: "1", label: "Poor", hint: "1/4", dot: "#f87171" },
      { value: "0", label: "None", hint: "0/4", dot: "#6c707a" },
    ],
  }),
  netData: createAgySelect({
    mountEl: els.netDataSelect,
    value: "home",
    options: [
      { value: "home", label: "Home", dot: "#22c55e" },
      { value: "roaming", label: "Roaming", dot: "#f59e0b" },
      { value: "searching", label: "Searching", dot: "#60a5fa" },
      { value: "denied", label: "Denied", dot: "#ef4444" },
      { value: "off", label: "Off", dot: "#6c707a" },
    ],
  }),
  logApp: createAgySelect({
    mountEl: els.logAppSelect,
    value: "",
    searchable: true,
    searchPlaceholder: "Filter app or package…",
    menuMaxWidth: 360,
    options: [
      { value: "", label: "All apps (system + apps)", shortLabel: "All apps", dot: "#9a9da6" },
      { value: "__foreground__", label: "Foreground app (auto)", shortLabel: "Foreground app", dot: "#4ade80" },
    ],
    onChange: (val) => {
      logState.appPackage = val;
      logState.entries = [];
      pullLogcat();
    },
  }),
  logLevel: createAgySelect({
    mountEl: els.logLevelSelect,
    value: "I+",
    menuMaxWidth: 220,
    options: [
      { group: "Minimum level" },
      { value: "I+", label: "Info & above", shortLabel: "Info+", hint: "I / W / E", dot: "#4ade80" },
      { value: "D+", label: "Debug & above", shortLabel: "Debug+", hint: "D / I / W / E", dot: "#60a5fa" },
      { value: "W+", label: "Warn & above", shortLabel: "Warn+", hint: "W / E", dot: "#fbbf24" },
      { value: "ALL", label: "All levels", shortLabel: "All", hint: "V+", dot: "#9a9da6" },
      { group: "Exact level" },
      { value: "E", label: "Error only", shortLabel: "Error", hint: "E / F", dot: "#f87171" },
      { value: "W", label: "Warn only", shortLabel: "Warn", hint: "Only W", dot: "#fbbf24" },
      { value: "I", label: "Info only", shortLabel: "Info", hint: "Only I", dot: "#4ade80" },
      { value: "D", label: "Debug only", shortLabel: "Debug", hint: "Only D", dot: "#60a5fa" },
      { value: "V", label: "Verbose only", shortLabel: "Verbose", hint: "Only V", dot: "#9a9da6" },
    ],
    onChange: (mode) => {
      logState.levelMode = mode;
      logState.quickLevel = ["E", "W", "I", "D", "V"].includes(mode) ? mode : "ALL";
      syncLogLevelPills();
      pullLogcat();
    },
  }),
  netMethod: createAgySelect({
    mountEl: els.netMethodSelect,
    value: "",
    menuMaxWidth: 165,
    options: NET_METHOD_OPTIONS,
    onChange: (val) => {
      netState.method = val;
      renderNetworkList();
    },
  }),
  netStatus: createAgySelect({
    mountEl: els.netStatusSelect,
    value: "ALL",
    menuMaxWidth: 175,
    options: NET_STATUS_OPTIONS,
    onChange: (val) => {
      netState.statusClass = val;
      renderNetworkList();
    },
  }),
  netSort: createAgySelect({
    mountEl: els.netSortSelect,
    value: "time-asc",
    menuMaxWidth: 195,
    options: NET_SORT_OPTIONS,
    onChange: (val) => {
      netState.sortBy = val;
      renderNetworkList({ forceScrollReset: true });
    },
  }),
  netCdpTarget: createAgySelect({
    mountEl: els.netCdpTargetSelect,
    value: "",
    menuMaxWidth: 360,
    options: [
      { value: "", label: "Auto-detect Metro / WebView…", shortLabel: "Auto-detect target…", dot: "#9a9da6" },
    ],
    onChange: async (val) => {
      netState.selectedCdpTargetId = val;
      if (netState.source === "cdp" && netState.running && val) {
        try {
          const res = await callServer("app_network", {
            device: state.activeDevice?.serial,
            action: "start",
            source: "cdp",
            targetId: val,
          });
          applyNetworkStatus(res);
          pullNetworkList({ silent: true });
          showToast(`Connected CDP → ${res?.cdp?.target?.label || "target"}`, 2200);
        } catch (e) {
          showToast(e.message, 3200);
        }
      }
    },
  }),
};

// AGY Minimal Switch helpers
function getSwitch(btn) {
  return btn?.getAttribute("aria-checked") === "true";
}

function setSwitch(btn, checked) {
  if (!btn) return;
  btn.setAttribute("aria-checked", checked ? "true" : "false");
}

function wireSwitchRow(rowEl, btnEl, onChange) {
  const toggle = () => {
    const next = !getSwitch(btnEl);
    setSwitch(btnEl, next);
    if (onChange) onChange(next);
  };
  rowEl.addEventListener("click", (e) => {
    if (e.target.closest("button") && e.target.closest("button") !== btnEl) return;
    toggle();
  });
}

function syncBatterySlider(val) {
  const n = clamp(Math.round(Number(val) || 0), 0, 100);
  els.batLevel.value = String(n);
  els.batLevel.style.setProperty("--pct", `${n}%`);
  els.batLevelVal.textContent = `${n}%`;
  els.batQuickPills.querySelectorAll(".quick-pill").forEach((p) => {
    p.classList.toggle("active", Number(p.dataset.bat) === n);
  });
}

// Extended Controls tabs
document.querySelectorAll(".ext-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    const key = tab.dataset.tab;
    closeAgySelect();
    document.querySelectorAll(".ext-tab").forEach((t) => {
      const isAct = t === tab;
      t.classList.toggle("active", isAct);
      t.setAttribute("aria-selected", String(isAct));
    });
    document.querySelectorAll(".ext-pane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== key));
  });
});

// ============================================================================
// GPS Quick Presets + Custom Saved Locations (AGY Minimal Cards)
// ============================================================================
function updateGpsActiveBanner(name, lat, lng, alt, applied = false) {
  els.gpsActiveName.textContent = name || "Custom Location";
  const latStr = Number.isFinite(Number(lat)) ? Number(lat).toFixed(4) : "--";
  const lngStr = Number.isFinite(Number(lng)) ? Number(lng).toFixed(4) : "--";
  const altStr = Number.isFinite(Number(alt)) ? `${Math.round(Number(alt))}m` : "0m";
  els.gpsActiveCoords.textContent = `${latStr}, ${lngStr} · ${altStr}`;
  els.gpsActiveBadge.textContent = applied ? "Applied" : "Ready";
  els.gpsActiveBadge.classList.toggle("applied", applied);
}

function buildGpsCard(preset, isCustom) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = `gps-card${isCustom ? " custom" : ""}${state.activeGpsKey === preset.id ? " active" : ""}`;
  card.dataset.id = preset.id;

  const top = document.createElement("div");
  top.className = "gps-card-top";
  const dot = document.createElement("span");
  dot.className = "gps-card-dot";
  const nameEl = document.createElement("span");
  nameEl.className = "gps-card-name";
  nameEl.textContent = preset.name;
  top.appendChild(dot);
  top.appendChild(nameEl);

  const coordsEl = document.createElement("div");
  coordsEl.className = "gps-card-coords";
  coordsEl.textContent = `${Number(preset.lat).toFixed(4)}, ${Number(preset.lng).toFixed(4)}`;

  card.appendChild(top);
  card.appendChild(coordsEl);

  if (isCustom) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "gps-card-del";
    delBtn.title = `Remove "${preset.name}"`;
    delBtn.setAttribute("aria-label", `Remove ${preset.name}`);
    delBtn.textContent = "×";
    delBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      try {
        const res = await interact("delete_gps_preset", { payload: { id: preset.id } });
        state.gpsPresets = res?.gpsPresets || state.gpsPresets.filter((p) => p.id !== preset.id);
        renderGpsPresets();
        showToast(`Removed "${preset.name}"`);
      } catch (err) {
        showToast(err.message, 3000);
      }
    });
    card.appendChild(delBtn);
  }

  card.addEventListener("click", () => {
    state.activeGpsKey = preset.id;
    els.gpsLat.value = String(preset.lat);
    els.gpsLng.value = String(preset.lng);
    els.gpsAlt.value = String(preset.altitude ?? 15);
    renderGpsPresets();
    applyGpsLocation(preset.name);
  });

  return card;
}

function renderGpsPresets() {
  els.gpsPresetGrid.innerHTML = "";
  for (const p of BUILTIN_GPS_PRESETS) {
    els.gpsPresetGrid.appendChild(buildGpsCard(p, false));
  }

  els.customGpsList.innerHTML = "";
  const custom = state.gpsPresets || [];
  if (!custom.length) {
    els.customGpsList.innerHTML = `<div class="custom-gps-empty">No saved locations yet — enter coordinates below and click Save.</div>`;
    return;
  }
  for (const p of custom) {
    els.customGpsList.appendChild(buildGpsCard(p, true));
  }
}

async function applyGpsLocation(explicitName = null) {
  const lat = Number(String(els.gpsLat.value).trim());
  const lng = Number(String(els.gpsLng.value).trim());
  const altitude = Number(String(els.gpsAlt.value || 0).trim());
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    showToast("Invalid latitude (-90 to 90)", 2600);
    return;
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    showToast("Invalid longitude (-180 to 180)", 2600);
    return;
  }
  try {
    await interact("location", { payload: { lat, lng, altitude: Number.isFinite(altitude) ? altitude : 0 } });
    const matched =
      explicitName ||
      [...BUILTIN_GPS_PRESETS, ...(state.gpsPresets || [])].find(
        (p) => Math.abs(p.lat - lat) < 0.0002 && Math.abs(p.lng - lng) < 0.0002
      )?.name ||
      "Custom Location";
    state.gpsApplied = true;
    updateGpsActiveBanner(matched, lat, lng, altitude, true);
    showToast(`GPS → ${matched} (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
  } catch (e) {
    showToast(e.message, 3200);
  }
}

function toggleCustomGpsForm(forceOpen) {
  const open = forceOpen !== undefined ? forceOpen : els.customGpsForm.classList.contains("hidden");
  els.customGpsForm.classList.toggle("hidden", !open);
  if (open) {
    els.customGpsName.focus();
    els.customGpsName.select();
  }
}

async function saveCustomGpsFromInputs() {
  const name = els.customGpsName.value.trim();
  const lat = Number(String(els.gpsLat.value).trim());
  const lng = Number(String(els.gpsLng.value).trim());
  const altitude = Number(String(els.gpsAlt.value || 15).trim());
  if (!name) {
    showToast("Enter a preset name first", 2200);
    els.customGpsName.focus();
    return;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    showToast("Enter valid Latitude & Longitude", 2400);
    return;
  }
  try {
    const res = await interact("save_gps_preset", {
      payload: { name, lat, lng, altitude: Number.isFinite(altitude) ? altitude : 15 },
    });
    state.gpsPresets = res?.gpsPresets || state.gpsPresets;
    if (res?.item?.id) state.activeGpsKey = res.item.id;
    els.customGpsName.value = "";
    toggleCustomGpsForm(false);
    renderGpsPresets();
    updateGpsActiveBanner(name, lat, lng, altitude, state.gpsApplied);
    showToast(`Saved preset "${name}"`);
  } catch (e) {
    showToast(e.message, 3200);
  }
}

function renderExtendedUI() {
  renderGpsPresets();
  const ext = state.extended;
  if (!ext) return;
  state.darkMode = ext.appearance === "dark";
  els.btnDarkMode.classList.toggle("active", state.darkMode);
  setSwitch(els.devLayoutBounds, Boolean(ext.layoutBounds));
  if (ext.battery) {
    syncBatterySlider(ext.battery.level ?? 100);
    selects.batStatus.setValue(ext.battery.status || "charging");
    setSwitch(els.batAc, Boolean(ext.battery.ac));
  }
  els.animScaleGroup.querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.scale) === Number(ext.animationScale ?? 1));
  });
  renderSnapshotsList(ext.snapshots || []);
}

function renderSnapshotsList(snaps) {
  els.snapList.innerHTML = "";
  if (!snaps.length) {
    els.snapList.innerHTML = `<div class="apps-empty">No saved snapshots yet.</div>`;
    return;
  }
  for (const s of snaps) {
    const row = document.createElement("div");
    row.className = "snap-row";
    row.innerHTML = `
      <div class="app-meta">
        <div class="app-name"></div>
        <div class="app-bundle"></div>
      </div>
      <div class="app-btns">
        <button type="button" class="app-action-btn open">Load</button>
        <button type="button" class="app-action-btn danger">Del</button>
      </div>
    `;
    const snapName = s.tag || s.id;
    row.querySelector(".app-name").textContent = snapName;
    row.querySelector(".app-bundle").textContent = [s.size, s.date].filter(Boolean).join(" · ");
    row.querySelector(".open").addEventListener("click", async () => {
      try {
        showToast(`Loading snapshot "${snapName}"…`);
        const res = await interact("snapshot", { payload: { action: "load", name: snapName } });
        if (res.extended) state.extended = res.extended;
        showToast(`Loaded "${snapName}"`);
      } catch (e) {
        showToast(e.message, 3200);
      }
    });
    row.querySelector(".danger").addEventListener("click", async () => {
      try {
        const res = await interact("snapshot", { payload: { action: "delete", name: snapName } });
        if (res.extended) {
          state.extended = res.extended;
          renderSnapshotsList(state.extended.snapshots || []);
        }
        showToast(`Deleted "${snapName}"`);
      } catch (e) {
        showToast(e.message, 3200);
      }
    });
    els.snapList.appendChild(row);
  }
}

function renderAppsList() {
  els.appsList.innerHTML = "";
  const q = (els.appsFilterInput.value || "").trim().toLowerCase();
  const list = q
    ? (state.apps || []).filter(
        (a) =>
          (a.name || "").toLowerCase().includes(q) ||
          (a.packageName || "").toLowerCase().includes(q)
      )
    : state.apps || [];

  if (!list.length) {
    els.appsList.innerHTML = `<div class="apps-empty">${
      state.apps?.length ? "No matching apps." : "No installed packages found."
    }</div>`;
    return;
  }

  for (const item of list) {
    const row = document.createElement("div");
    row.className = "app-row";
    row.innerHTML = `
      <div class="app-meta">
        <div class="app-name"></div>
        <div class="app-bundle"></div>
      </div>
      <div class="app-btns">
        <button type="button" class="app-action-btn open">Open</button>
        <button type="button" class="app-action-btn">Stop</button>
        <button type="button" class="app-action-btn danger">Clear</button>
      </div>
    `;
    row.querySelector(".app-name").textContent = item.name;
    row.querySelector(".app-bundle").textContent = item.packageName;
    const [openBtn, stopBtn, clearBtn] = row.querySelectorAll("button");
    openBtn.onclick = async () => {
      try {
        await interact("launch_app", { packageName: item.packageName });
        showToast(`Launched ${item.name}`);
      } catch (e) { showToast(e.message, 3000); }
    };
    stopBtn.onclick = async () => {
      try {
        await interact("force_stop_app", { packageName: item.packageName });
        showToast(`Stopped ${item.name}`);
      } catch (e) { showToast(e.message, 3000); }
    };
    clearBtn.onclick = async () => {
      try {
        await interact("clear_app_data", { packageName: item.packageName });
        showToast(`Cleared data for ${item.name}`);
      } catch (e) { showToast(e.message, 3000); }
    };
    els.appsList.appendChild(row);
  }
}

// ============================================================================
// Logcat Viewer — Structured Parser, Noise Filter, Level Badges, Search Highlight
// ============================================================================
const LOGCAT_LINE_RE = /^(\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}\.\d{3})\s+([VDIWEFA])\/([^(]+?)\s*\(\s*(\d+)\):\s?(.*)$/;

function resolveLogLevelQuery(mode) {
  switch (mode) {
    case "ALL": return { level: "V", exactLevel: false };
    case "D+":  return { level: "D", exactLevel: false };
    case "I+":  return { level: "I", exactLevel: false };
    case "W+":  return { level: "W", exactLevel: false };
    case "V":   return { level: "V", exactLevel: true };
    case "D":   return { level: "D", exactLevel: true };
    case "I":   return { level: "I", exactLevel: true };
    case "W":   return { level: "W", exactLevel: true };
    case "E":   return { level: "E", exactLevel: true };
    default:    return { level: "I", exactLevel: false };
  }
}

function buildLogAppOptions() {
  const fg = logState.foregroundPackage;
  const opts = [
    { value: "", label: "All apps (system + apps)", shortLabel: "All apps", dot: "#9a9da6" },
    {
      value: "__foreground__",
      label: "Foreground app (auto)",
      shortLabel: fg ? `Foreground · ${fg.split(".").pop()}` : "Foreground app",
      hint: fg || "auto",
      dot: "#4ade80",
    },
  ];

  const running = logState.logApps.filter((a) => a.isRunning);
  const stopped = logState.logApps.filter((a) => !a.isRunning);

  if (running.length) {
    opts.push({ group: `Running (${running.length})` });
    for (const a of running) {
      opts.push({
        value: a.packageName,
        label: a.name,
        shortLabel: `${a.name} (${a.packageName})`,
        hint: a.packageName,
        dot: a.isForeground ? "#22c55e" : "#4ade80",
      });
    }
  }
  if (stopped.length) {
    opts.push({ group: `Installed (${stopped.length})` });
    for (const a of stopped) {
      opts.push({
        value: a.packageName,
        label: a.name,
        shortLabel: `${a.name} (${a.packageName})`,
        hint: a.packageName,
        dot: "#6c707a",
      });
    }
  }
  return opts;
}

async function refreshLogApps({ silent = false } = {}) {
  if (!state.activeDevice?.isRunning) return;
  try {
    const res = await interact("list_log_apps");
    logState.logApps = res?.apps || [];
    logState.foregroundPackage = res?.foregroundPackage || null;
    selects.logApp.setOptions(buildLogAppOptions(), logState.appPackage);
    if (!silent) {
      const runCnt = logState.logApps.filter((a) => a.isRunning).length;
      showToast(`Found ${logState.logApps.length} apps (${runCnt} running)`, 1600);
    }
  } catch {
    // Fallback to state.apps if list_log_apps fails
    if (state.apps?.length) {
      logState.logApps = state.apps.map((a) => ({ ...a, isRunning: false, isForeground: false, pids: [] }));
      selects.logApp.setOptions(buildLogAppOptions(), logState.appPackage);
    }
  }
}

function updateLogAppStatusBar() {
  const bar = els.logAppStatus;
  if (!bar) return;
  if (!logState.appPackage) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden", "warn");
  if (logState.appNote) {
    bar.classList.add("warn");
    bar.textContent = logState.appNote;
    return;
  }
  if (logState.appNotRunning && logState.resolvedPackage) {
    bar.classList.add("warn");
    bar.textContent = `${logState.resolvedPackage} is not running — showing recent crash/system mentions`;
    return;
  }
  if (logState.resolvedPackage) {
    const pidLabel = logState.resolvedPids.length ? `PID ${logState.resolvedPids.join(", ")}` : "active";
    const prefix = logState.appPackage === "__foreground__" ? "Foreground: " : "App: ";
    bar.textContent = `${prefix}${logState.resolvedPackage} · ${pidLabel}`;
    return;
  }
  bar.classList.add("hidden");
}

function parseLogcatLines(rawText) {
  const lines = String(rawText || "").split(/\r?\n/).filter((l) => l.trim().length > 0);
  const parsed = [];
  for (const line of lines) {
    if (line.startsWith("--------- beginning of")) continue;
    const m = LOGCAT_LINE_RE.exec(line);
    if (m) {
      const level = m[3] === "A" ? "F" : m[3];
      const tag = m[4].trim();
      const msg = m[6];
      const isNoise = HAL_NOISE_TAG_RE.test(tag) || (tag === "adbd" && ADBD_SELF_NOISE_RE.test(msg));
      parsed.push({
        structured: true,
        date: m[1],
        time: m[2],
        level,
        tag,
        pid: m[5],
        msg,
        raw: line,
        isNoise,
      });
    } else {
      parsed.push({ structured: false, level: "I", tag: "", pid: "", time: "", msg: line, raw: line, isNoise: false });
    }
  }
  return parsed;
}

function appendHighlightedText(parentEl, text, needle) {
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

function syncLogLevelPills() {
  els.logLevelPills.querySelectorAll(".lvl-chip").forEach((chip) => {
    chip.classList.toggle("active", chip.dataset.lvl === logState.quickLevel);
  });
}

function renderLogcatList({ stickBottom = true } = {}) {
  const query = els.logFilter.value.trim().toLowerCase();
  els.btnLogFilterClear.classList.toggle("hidden", !query);
  updateLogAppStatusBar();

  // Never drop user's selected app logs via HAL noise filter
  const applyNoiseFilter = logState.hideNoise && !logState.appPackage;

  let hiddenNoiseCount = 0;
  const baseEntries = [];
  for (const e of logState.entries) {
    if (applyNoiseFilter && e.isNoise) {
      hiddenNoiseCount++;
      continue;
    }
    if (query) {
      const hay = `${e.tag} ${e.pid} ${e.msg}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }
    baseEntries.push(e);
  }

  // Update per-level counts on chips (prefer server pre-exact counts when exact-level mode is active & no search query)
  const counts = { E: 0, W: 0, I: 0, D: 0, V: 0 };
  if (logState.fetchedExact && logState.serverLevelCounts && !query) {
    counts.E = logState.serverLevelCounts.E || 0;
    counts.W = logState.serverLevelCounts.W || 0;
    counts.I = logState.serverLevelCounts.I || 0;
    counts.D = logState.serverLevelCounts.D || 0;
    counts.V = logState.serverLevelCounts.V || 0;
  } else {
    for (const e of baseEntries) {
      if (e.level === "E" || e.level === "F") counts.E++;
      else if (e.level === "W") counts.W++;
      else if (e.level === "I") counts.I++;
      else if (e.level === "D") counts.D++;
      else if (e.level === "V") counts.V++;
    }
  }
  els.logLevelPills.querySelectorAll(".lvl-chip").forEach((chip) => {
    const lvl = chip.dataset.lvl;
    const cntEl = chip.querySelector(".cnt");
    if (cntEl && counts[lvl] !== undefined) cntEl.textContent = String(counts[lvl]);
  });

  els.btnLogNoise.classList.toggle("active", logState.hideNoise);
  els.logNoiseLabel.textContent =
    applyNoiseFilter && hiddenNoiseCount > 0
      ? `Clean · ${hiddenNoiseCount} hidden`
      : logState.hideNoise
      ? "Clean"
      : "Raw HAL";

  const visible =
    logState.quickLevel === "ALL"
      ? baseEntries
      : baseEntries.filter((e) =>
          logState.quickLevel === "E" ? e.level === "E" || e.level === "F" : e.level === logState.quickLevel
        );

  logState.visibleEntries = visible;
  els.logCountBadge.textContent = String(visible.length);
  els.logOutput.classList.toggle("wrap", logState.wrap);

  if (!visible.length) {
    let hint = "No matching logcat lines.";
    if (logState.appNotRunning && logState.resolvedPackage) {
      hint = `${logState.resolvedPackage} is not currently running. Launch the app and click Pull.`;
    } else if (applyNoiseFilter && hiddenNoiseCount > 0) {
      hint = `No app/system logs matched (${hiddenNoiseCount} HAL/system lines hidden — click Clean to show raw).`;
    } else if (logState.quickLevel !== "ALL") {
      hint = `No ${logState.quickLevel} logs in the recent buffer.`;
    }
    els.logOutput.innerHTML = `<div class="log-empty">${hint}</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const e of visible) {
    if (!e.structured) {
      const rawDiv = document.createElement("div");
      rawDiv.className = "log-raw-row";
      appendHighlightedText(rawDiv, e.msg, query);
      frag.appendChild(rawDiv);
      continue;
    }
    const row = document.createElement("div");
    row.className = `log-row lvl-${e.level}`;
    row.title = "Click to copy log line";

    const head = document.createElement("div");
    head.className = "log-row-head";

    const badge = document.createElement("span");
    badge.className = `log-badge lvl-${e.level}`;
    badge.textContent = e.level;

    const tag = document.createElement("span");
    tag.className = "log-tag";
    appendHighlightedText(tag, e.tag, query);

    const pid = document.createElement("span");
    pid.className = "log-pid";
    pid.textContent = `#${e.pid}`;

    const time = document.createElement("span");
    time.className = "log-time";
    time.textContent = e.time;

    head.append(badge, tag, pid, time);

    const msg = document.createElement("div");
    msg.className = "log-msg";
    appendHighlightedText(msg, e.msg, query);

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

function setLogAutoLive(on) {
  logState.autoLive = Boolean(on);
  els.btnLogAuto.classList.toggle("active", logState.autoLive);
  if (logState.autoTimer) {
    clearInterval(logState.autoTimer);
    logState.autoTimer = null;
  }
  if (logState.autoLive) {
    logState.autoTimer = setInterval(() => {
      if (state.activeDrawer === "logcat" && !logState.loading) {
        pullLogcat({ silent: true });
      }
    }, 2500);
  }
}

async function pullLogcat({ silent = false } = {}) {
  if (!state.activeDevice?.isRunning || logState.loading) return;
  logState.loading = true;
  if (!silent && logState.entries.length === 0) {
    els.logOutput.innerHTML = `<div class="log-empty">Loading logcat…</div>`;
  }
  const { level, exactLevel } = resolveLogLevelQuery(logState.levelMode);
  try {
    const payload = {
      device: state.activeDevice.serial,
      level,
      exactLevel,
      lines: 260,
    };
    if (logState.appPackage) {
      payload.packageName = logState.appPackage;
    }
    const res = await callServer("app_logs", payload);
    logState.entries = parseLogcatLines(res?.logs || "");
    logState.fetchedExact = exactLevel;
    logState.fetchedMinLevel = level;
    logState.serverLevelCounts = res?.levelCounts || null;
    logState.resolvedPackage = res?.resolvedPackage || null;
    logState.resolvedPids = res?.pids || [];
    logState.appNotRunning = Boolean(res?.appNotRunning);
    logState.appNote = res?.note || null;
    if (logState.appPackage === "__foreground__" && res?.resolvedPackage && res.resolvedPackage !== logState.foregroundPackage) {
      logState.foregroundPackage = res.resolvedPackage;
      selects.logApp.setOptions(buildLogAppOptions(), logState.appPackage);
    }
    renderLogcatList({ stickBottom: true });
  } catch (e) {
    els.logOutput.innerHTML = `<div class="log-empty">Error: ${e.message}</div>`;
  } finally {
    logState.loading = false;
  }
}

// ============================================================================
// Network Inspector — AGY Minimal Proxy Controller & Master-Detail Viewer
// ============================================================================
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

function statusBadgeClass(entry) {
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

function statusBadgeLabel(entry) {
  if (entry.sslError) return "TLS";
  if (entry.state === "tunnel") return entry.method === "WS" ? "101" : "TUN";
  if (entry.status > 0) return String(entry.status);
  if (entry.state === "error") return "ERR";
  return "···";
}

function prettyFormatBody(text, contentType = "") {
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

function buildCdpTargetOptions() {
  const targets = netState.cdpTargets || [];
  if (!targets.length) {
    const metroHint = netState.activeMetroPorts?.length
      ? `Metro :${netState.activeMetroPorts.join(", :")} (waiting for app)`
      : "No Metro (:8081) or WebView found";
    return [{ value: "", label: metroHint, shortLabel: metroHint, dot: "#9a9da6" }];
  }
  const opts = [];
  for (const t of targets) {
    const dot = t.kind === "metro" ? "#4ade80" : t.kind === "webview" ? "#60a5fa" : "#fbbf24";
    const hint = t.kind === "metro" ? (t.isFusebox ? "Metro CDP" : "Hermes") : t.kind === "chrome" ? "Chrome" : "WebView";
    opts.push({
      value: t.id,
      label: t.label || t.appId || t.id,
      shortLabel: t.label || t.appId || t.id,
      hint,
      dot,
    });
  }
  return opts;
}

function renderFocusDomainChips() {
  const domains = netState.focusDomains || [];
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
    rm.addEventListener("click", () => removeFocusDomainPattern(pat));
    chip.append(txt, rm);
    els.netFocusChips.appendChild(chip);
  }
}

function applyNetworkStatus(st) {
  if (!st) return;
  if (st.source === "cdp" || st.source === "proxy") netState.source = st.source;
  netState.running = Boolean(st.running);
  if (typeof st.proxyRunning === "boolean") netState.proxyRunning = st.proxyRunning;
  netState.port = st.port || null;
  if (typeof st.mitmEnabled === "boolean") netState.mitmEnabled = st.mitmEnabled;
  if (st.captureMode === "focus" || st.captureMode === "all") netState.captureMode = st.captureMode;
  if (Array.isArray(st.focusDomains)) netState.focusDomains = st.focusDomains;
  if (typeof st.silencedCount === "number") netState.silencedCount = st.silencedCount;
  if (st.cdp !== undefined) netState.cdp = st.cdp;
  if (Array.isArray(st.cdpTargets)) netState.cdpTargets = st.cdpTargets;
  if (Array.isArray(st.activeMetroPorts)) netState.activeMetroPorts = st.activeMetroPorts;
  if (typeof st.caReady === "boolean") netState.caReady = st.caReady;
  if (typeof st.caPushed === "boolean") netState.caPushed = st.caPushed;
  if (st.networkSecurityConfigSnippet) {
    netState.networkSecurityConfigSnippet = st.networkSecurityConfigSnippet;
  }

  const isCdp = netState.source === "cdp";
  const anyRunning = Boolean(netState.running || netState.proxyRunning || netState.cdp?.running);

  els.netRailDot.classList.toggle("hidden", !anyRunning);
  els.dockNetDot?.classList.toggle("hidden", !anyRunning);
  els.btnNetToggle.classList.toggle("active", netState.running);
  els.netToggleLabel.textContent = netState.running ? "Stop" : "Start";

  // Header status badge
  els.netPortBadge.classList.remove("is-cdp", "is-warn");
  if (isCdp && netState.running) {
    const conn = netState.cdp?.connectionState;
    if (conn === "reconnecting") {
      els.netPortBadge.textContent = "Retry…";
      els.netPortBadge.classList.add("is-warn");
    } else {
      els.netPortBadge.textContent = netState.cdp?.hookMode === "runtime-hook" ? "Hook" : "CDP";
      els.netPortBadge.classList.add("is-cdp");
    }
    els.netPortBadge.dataset.tip = netState.cdp?.target?.label || "Direct App CDP connected";
    els.netPortBadge.classList.remove("hidden");
  } else if (!isCdp && netState.running && netState.port) {
    els.netPortBadge.textContent = `:${netState.port}`;
    els.netPortBadge.dataset.tip = `adb reverse → 127.0.0.1:${netState.port}`;
    els.netPortBadge.classList.remove("hidden");
  } else {
    els.netPortBadge.classList.add("hidden");
  }

  // Proxy-only header actions hidden in App CDP mode
  els.btnNetMitm.classList.toggle("hidden", isCdp);
  els.btnNetCa.classList.toggle("hidden", isCdp);
  els.netFocusBar.classList.toggle("hidden", isCdp);
  els.netCdpBar.classList.toggle("hidden", !isCdp);
  if (isCdp) {
    els.netCaBanner.classList.add("hidden");
  } else {
    els.netCaBanner.classList.toggle("hidden", !netState.caBannerOpen);
  }

  // Source segmented toggle
  els.netSourceSeg.querySelectorAll(".net-src-btn").forEach((b) => {
    const act = b.dataset.src === netState.source;
    b.classList.toggle("active", act);
    b.setAttribute("aria-selected", String(act));
  });

  // Contextual hint (separate Proxy vs CDP hint elements inside their bars)
  if (isCdp) {
    const hintEl = els.netCdpHint || els.netSourceHint;
    if (hintEl) {
      hintEl.classList.remove("is-live");
      if (netState.running) {
        const conn = netState.cdp?.connectionState;
        const modeLbl = netState.cdp?.hookMode === "runtime-hook" ? "JS Hook" : "Native CDP";
        hintEl.textContent = conn === "reconnecting" ? "Reconnecting…" : `Live · ${modeLbl}`;
        if (conn === "connected") hintEl.classList.add("is-live");
      } else {
        hintEl.textContent = "Zero Proxy · Zero CA";
      }
    }
    const desiredVal =
      netState.cdp?.target?.id ||
      (netState.cdpTargets.some((t) => t.id === netState.selectedCdpTargetId)
        ? netState.selectedCdpTargetId
        : netState.cdpTargets[0]?.id || "");
    netState.selectedCdpTargetId = desiredVal;
    selects.netCdpTarget.setOptions(buildCdpTargetOptions(), desiredVal);
  } else {
    const focusOn = netState.captureMode === "focus" && netState.focusDomains.length > 0;
    const bypassed = netState.silencedCount > 0 ? ` · ${netState.silencedCount} bypassed` : "";
    if (els.netSourceHint) {
      els.netSourceHint.classList.remove("is-live");
      els.netSourceHint.textContent = focusOn
        ? `Focus (${netState.focusDomains.length})${bypassed}`
        : `All apps${bypassed}`;
      if (netState.running && focusOn) els.netSourceHint.classList.add("is-live");
    }

    els.netModeToggle.querySelectorAll(".net-mode-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mode === (focusOn ? "focus" : "all"));
    });
    renderFocusDomainChips();
  }

  els.btnNetMitm.classList.toggle("active", netState.mitmEnabled);
  els.btnNetMitm.textContent = netState.mitmEnabled ? "MITM" : "Tunnel";
  els.netCaStatusPill.textContent = netState.caPushed
    ? "CA pushed"
    : netState.caReady
    ? "CA ready"
    : "Local CA";

  if (state.activeDrawer === "network") {
    syncNetworkPoller();
  }
}

function stopNetworkPoller() {
  if (netState.pollTimer) {
    clearInterval(netState.pollTimer);
    netState.pollTimer = null;
  }
}

function syncNetworkPoller() {
  stopNetworkPoller();
  if (state.activeDrawer === "network" && netState.running) {
    netState.pollTimer = setInterval(() => {
      if (state.activeDrawer === "network" && netState.running && !netState.polling) {
        pullNetworkList({ silent: true });
      }
    }, 1200);
  }
}

function syncNetworkFilterControls() {
  const query = els.netFilter.value.trim();
  els.btnNetFilterClear.classList.toggle("hidden", !query);
  els.btnNetRegex.classList.toggle("active", netState.regexMode);
  els.btnNetRegex.setAttribute("aria-pressed", String(netState.regexMode));
  els.btnNetInvert.classList.toggle("active", netState.invertMode);
  els.btnNetInvert.setAttribute("aria-pressed", String(netState.invertMode));
  els.btnNetErrOnly.classList.toggle("active", netState.errorsOnly);
  els.btnNetErrOnly.setAttribute("aria-pressed", String(netState.errorsOnly));

  const isAllTypes = netState.resourceTypes.size === 0;
  els.netTypePills.querySelectorAll(".net-type-chip").forEach((chip) => {
    const rt = chip.dataset.rtype;
    const act = rt === "all" ? isAllTypes : netState.resourceTypes.has(rt);
    chip.classList.toggle("active", act);
    chip.setAttribute("aria-pressed", String(act));
  });
}

function renderNetworkList({ force = false, forceScrollReset = false } = {}) {
  syncNetworkFilterControls();

  const query = els.netFilter.value.trim();
  const { visible, totalNonNoise, hiddenNoiseCount, highlightNeedle, invalidRegex } = filterAndSortNetworkEntries(
    netState.entries,
    {
      hideNoise: netState.hideNoise,
      resourceTypes: netState.resourceTypes,
      method: netState.method,
      statusClass: netState.statusClass,
      errorsOnly: netState.errorsOnly,
      query,
      regexMode: netState.regexMode,
      invertMode: netState.invertMode,
      sortBy: netState.sortBy,
    }
  );

  netState.visibleEntries = visible;
  netState.hiddenNoiseCount = hiddenNoiseCount;

  const searchWrap = els.netFilter.closest(".net-search-wrap");
  if (searchWrap) searchWrap.classList.toggle("is-invalid", invalidRegex);

  els.netCountBadge.textContent = String(totalNonNoise);
  els.netMatchCount.textContent =
    visible.length === totalNonNoise ? String(visible.length) : `${visible.length}/${totalNonNoise}`;
  els.netMatchCount.dataset.tip =
    visible.length === totalNonNoise
      ? `${visible.length} request${visible.length === 1 ? "" : "s"}`
      : `Showing ${visible.length} of ${totalNonNoise} captured requests`;

  els.btnNetNoise.classList.toggle("active", netState.hideNoise);
  els.netNoiseLabel.textContent =
    netState.hideNoise && hiddenNoiseCount > 0
      ? `Clean · ${hiddenNoiseCount}`
      : netState.hideNoise
      ? "Clean"
      : "Raw";

  const hasActiveFilter =
    Boolean(query) ||
    netState.resourceTypes.size > 0 ||
    Boolean(netState.method) ||
    netState.statusClass !== "ALL" ||
    netState.errorsOnly;

  const emptyKey = !visible.length
    ? `${netState.source}:${netState.running ? 1 : 0}:${netState.captureMode}:${netState.port || 0}:${netState.cdpTargets.length}:${hasActiveFilter ? 1 : 0}:${invalidRegex ? 1 : 0}:${totalNonNoise}`
    : "";

  const fingerprint = computeNetworkListFingerprint(visible, { highlightNeedle, emptyKey });

  // Zero-flicker fast path: if visible rows didn't change, update selection class in place!
  if (!force && !forceScrollReset && fingerprint === netState._lastRenderKey) {
    els.netList.querySelectorAll(".net-row").forEach((r) => {
      r.classList.toggle("selected", Number(r.dataset.netId) === netState.selectedId);
    });
    return;
  }
  netState._lastRenderKey = fingerprint;

  if (!visible.length) {
    let emptyMsg;
    if (invalidRegex) {
      emptyMsg = `Invalid regular expression in filter — fix the pattern or disable <code>.*</code> Regex mode.`;
    } else if (hasActiveFilter && totalNonNoise > 0) {
      emptyMsg = `No requests match the active filters (${totalNonNoise} captured). Click <strong>All</strong> or clear search to reset.`;
    } else if (netState.source === "cdp") {
      if (netState.running) {
        emptyMsg = `Connected to <strong>${netState.cdp?.target?.label || "App CDP"}</strong> — trigger API calls in your app (Zero Proxy, Zero CA).`;
      } else if (netState.cdpTargets.length > 0) {
        emptyMsg = `Found <strong>${netState.cdpTargets.length}</strong> app target(s) — click <strong>Start</strong> to inspect decrypted HTTPS directly (no CA needed).`;
      } else {
        emptyMsg = `No Metro (:8081) or WebView target detected. Open your React Native / Expo app or WebView and click <strong>Refresh</strong>.`;
      }
    } else if (netState.running) {
      emptyMsg =
        netState.captureMode === "focus" && netState.focusDomains.length > 0
          ? `Focus Proxy active on :${netState.port} for <strong>${netState.focusDomains.join(", ")}</strong> — other apps pass through untouched.`
          : `Proxy active on 127.0.0.1:${netState.port} — interact with your app to capture HTTP/HTTPS traffic.`;
    } else {
      emptyMsg =
        "Add your API domain (e.g. <code>*.myapp.com</code>) or switch to <strong>App CDP</strong> for React Native / WebView, then click <strong>Start</strong>.";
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
    row.className = `net-row${isErr ? " is-err" : ""}${netState.selectedId === e.id ? " selected" : ""}`;
    row.dataset.netId = String(e.id);
    row.setAttribute("role", "listitem");

    const top = document.createElement("div");
    top.className = "net-row-top";

    const methodEl = document.createElement("span");
    methodEl.className = `net-method m-${e.method}`;
    methodEl.textContent = e.method === "CONNECT" ? "TUN" : e.method;

    const statusEl = document.createElement("span");
    statusEl.className = `net-status ${statusBadgeClass(e)}`;
    statusEl.textContent = statusBadgeLabel(e);

    const hostEl = document.createElement("span");
    hostEl.className = "net-host";
    appendHighlightedText(hostEl, e.host, highlightNeedle);

    const metricsEl = document.createElement("span");
    metricsEl.className = "net-metrics";
    metricsEl.textContent = `${formatDurationShort(e.durationMs)} · ${formatBytesShort(e.resSize)}`;

    top.append(methodEl, statusEl, hostEl, metricsEl);

    const bot = document.createElement("div");
    bot.className = "net-row-bot";

    const pathEl = document.createElement("span");
    pathEl.className = `net-path${e.sslError ? " ssl-warn" : ""}`;
    appendHighlightedText(pathEl, e.sslError ? e.error || "TLS handshake rejected" : e.path || "/", highlightNeedle);

    const rTypeEl = document.createElement("span");
    rTypeEl.className = `net-rtype-tag rt-${rType}`;
    rTypeEl.textContent = RESOURCE_TYPE_SHORT[rType] || rType.toUpperCase();

    const timeEl = document.createElement("span");
    timeEl.className = "net-time";
    timeEl.textContent = e.time || "";

    bot.append(pathEl, rTypeEl, timeEl);
    row.append(top, bot);

    row.addEventListener("click", () => selectNetworkEntry(e.id));
    frag.appendChild(row);
  }

  els.netList.innerHTML = "";
  els.netList.appendChild(frag);
  if (forceScrollReset) {
    els.netList.scrollTop = netState.sortBy === "time-asc" ? els.netList.scrollHeight : 0;
  } else if (netState.sortBy === "time-asc" && nearBottom) {
    els.netList.scrollTop = els.netList.scrollHeight;
  } else if (netState.sortBy === "time-desc" && prevScrollTop < 12) {
    els.netList.scrollTop = 0;
  } else {
    els.netList.scrollTop = prevScrollTop;
  }
}

function renderHeadersTable(title, headersObj) {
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

function renderNetworkDetail() {
  const entry = netState.selectedDetail;
  if (!entry) {
    if (netState.selectedId != null && netState._detailPromise) {
      const summary = netState.entries.find((x) => x.id === netState.selectedId);
      if (summary) {
        els.netDetail.classList.remove("hidden");
        els.netSplit.classList.add("has-detail");
        els.netDetailMethod.className = `net-method m-${summary.method}`;
        els.netDetailMethod.textContent = summary.method === "CONNECT" ? "TUN" : summary.method;
        els.netDetailStatus.className = `net-status ${statusBadgeClass(summary)}`;
        els.netDetailStatus.textContent = statusBadgeLabel(summary);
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
  els.netDetailStatus.className = `net-status ${statusBadgeClass(entry)}`;
  els.netDetailStatus.textContent = statusBadgeLabel(entry);
  els.netDetailUrl.textContent = entry.url;
  els.netDetailUrl.title = entry.url;
  els.netDetailMeta.textContent = `${formatDurationShort(entry.durationMs)} · ${formatBytesShort(entry.resSize)}`;

  const suggestedFocus = entry.suggestedFocus || entry.host;
  const showFocusBtn =
    netState.source === "proxy" &&
    Boolean(suggestedFocus) &&
    !netState.focusDomains.includes(suggestedFocus);
  els.btnNetDetailFocus.classList.toggle("hidden", !showFocusBtn);
  if (showFocusBtn) {
    els.btnNetDetailFocus.dataset.tip = `Focus proxy exclusively on ${suggestedFocus} (bypass all other apps)`;
  }
  els.btnNetDetailCurl.classList.toggle("hidden", !entry.curl);
  els.btnNetDetailBypass.classList.toggle(
    "hidden",
    netState.source === "cdp" || (entry.protocol !== "https" && !entry.sslError)
  );

  els.netDetail.querySelectorAll(".net-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.ntab === netState.detailTab);
  });

  els.netDetailBody.innerHTML = "";

  if (entry.sslError) {
    const card = document.createElement("div");
    card.className = "net-ssl-card";
    card.innerHTML = `
      <div class="net-ssl-title">HTTPS TLS Handshake Rejected (${entry.host})</div>
      <div class="net-ssl-msg">Either the Android app ignores user CAs (requires debug <code>network_security_config.xml</code>), or it enforces SSL Pinning. For React Native / Expo / WebView apps, use <strong>App CDP</strong> instead (zero CA needed!).</div>
      <div class="net-ssl-btns">
        <button type="button" class="primary-btn compact" data-ssl-action="cdp">Switch to App CDP (No CA)</button>
        <button type="button" class="secondary-btn compact" data-ssl-action="ca">Push Root CA</button>
        <button type="button" class="secondary-btn compact" data-ssl-action="bypass">Bypass ${entry.host}</button>
      </div>
    `;
    card.querySelector('[data-ssl-action="cdp"]').onclick = () => switchNetworkSource("cdp");
    card.querySelector('[data-ssl-action="ca"]').onclick = () => triggerInstallAndroidCa();
    card.querySelector('[data-ssl-action="bypass"]').onclick = () => bypassNetworkHost(entry.host);
    els.netDetailBody.appendChild(card);
  }

  const copyBodyText = async (txt, toastMsg = "Copied") => {
    if (!txt) return;
    const ok = await copyTextToClipboard(txt);
    showToast(ok ? toastMsg : "Copy failed — clipboard unavailable", ok ? 1800 : 2800);
  };

  if (netState.detailTab === "response") {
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
        viewState: netState.bodyViewState,
        onRerender: () => renderNetworkDetail(),
        onCopyText: copyBodyText,
      });
    }
  } else if (netState.detailTab === "request") {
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
      viewState: netState.bodyViewState,
      onRerender: () => renderNetworkDetail(),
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
      renderHeadersTable("General", {
        URL: entry.url,
        Method: entry.method,
        Status: entry.status ? `${entry.status} ${entry.statusText || ""}`.trim() : entry.state,
        Type: `${RESOURCE_TYPE_SHORT[rType] || rType} (${rType})`,
        Duration: formatDurationShort(entry.durationMs),
        Size: formatBytesShort(entry.resSize),
        "Content-Type": entry.contentType || "(none)",
      })
    );
    els.netDetailBody.appendChild(renderHeadersTable("Request Headers", entry.reqHeaders));
    els.netDetailBody.appendChild(renderHeadersTable("Response Headers", entry.resHeaders));
  }
}

async function selectNetworkEntry(id, { preserveDetail = false } = {}) {
  const reqSeq = ++netState._detailReqSeq;
  const switching = netState.selectedId !== id || netState.selectedDetail?.id !== id;
  netState.selectedId = id;
  if (switching || !preserveDetail) {
    netState.selectedDetail = null;
  }
  renderNetworkList();

  const fetchPromise = (async () => {
    try {
      const res = await callServer("app_network", {
        device: state.activeDevice?.serial,
        action: "detail",
        source: netState.source,
        id,
      });
      if (reqSeq !== netState._detailReqSeq) return null;
      netState.selectedDetail = res?.entry || null;
      return netState.selectedDetail;
    } catch (e) {
      if (reqSeq !== netState._detailReqSeq) return null;
      netState.selectedDetail = null;
      showToast(e.message, 2600);
      return null;
    } finally {
      if (reqSeq === netState._detailReqSeq) {
        netState._detailPromise = null;
        renderNetworkDetail();
      }
    }
  })();

  netState._detailPromise = fetchPromise;
  if (switching || !preserveDetail) {
    renderNetworkDetail();
  }
  return await fetchPromise;
}

async function getActiveNetworkDetail() {
  if (netState.selectedId == null) return null;
  if (netState._detailPromise) {
    await netState._detailPromise;
  }
  if (netState.selectedId == null) return null;
  if (!netState.selectedDetail || netState.selectedDetail.id !== netState.selectedId) {
    await selectNetworkEntry(netState.selectedId, { preserveDetail: true });
  }
  if (!netState.selectedDetail || netState.selectedDetail.id !== netState.selectedId) return null;
  const summary = netState.entries.find((x) => x.id === netState.selectedId);
  const d = netState.selectedDetail;
  const needsFresh =
    summary &&
    ((d.state === "pending" && summary.state !== "pending") ||
      (summary.hasResBody && !d.resBody && !d.resBodyDataUrl) ||
      (summary.hasReqBody && !d.reqBody && !d.reqBodyDataUrl) ||
      (summary.hasMediaPreview && !d.resBodyDataUrl));
  if (needsFresh) {
    await selectNetworkEntry(netState.selectedId, { preserveDetail: true });
  }
  return netState.selectedDetail && netState.selectedDetail.id === netState.selectedId ? netState.selectedDetail : null;
}

async function pullNetworkList({ silent = false } = {}) {
  if (netState.polling) return;
  netState.polling = true;
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "list",
      source: netState.source,
      hideNoise: false,
      limit: 500,
    });
    applyNetworkStatus(res);
    netState.entries = res?.entries || [];
    renderNetworkList();
    if (netState.selectedId != null && !netState._detailPromise && netState.selectedDetail?.id === netState.selectedId) {
      const updated = netState.entries.find((x) => x.id === netState.selectedId);
      const d = netState.selectedDetail;
      if (
        updated &&
        ((d.state === "pending" && updated.state !== "pending") ||
          (updated.hasResBody && !d.resBody && !d.resBodyDataUrl) ||
          (updated.hasReqBody && !d.reqBody && !d.reqBodyDataUrl) ||
          (updated.hasMediaPreview && !d.resBodyDataUrl))
      ) {
        selectNetworkEntry(netState.selectedId, { preserveDetail: true });
      }
    }
  } catch (e) {
    if (!silent) showToast(e.message, 2800);
  } finally {
    netState.polling = false;
  }
}

async function switchNetworkSource(nextSource) {
  const src = nextSource === "cdp" ? "cdp" : "proxy";
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "set_source",
      source: src,
    });
    ++netState._detailReqSeq;
    netState._detailPromise = null;
    netState.selectedId = null;
    netState.selectedDetail = null;
    applyNetworkStatus(res);
    renderNetworkDetail();
    await pullNetworkList({ silent: true });
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function refreshCdpTargets({ silent = false } = {}) {
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "list_cdp_targets",
    });
    applyNetworkStatus(res);
    renderNetworkList();
    if (!silent) {
      const cnt = res?.targets?.length || 0;
      showToast(
        cnt > 0 ? `Found ${cnt} app CDP target${cnt > 1 ? "s" : ""}` : "No Metro (:8081) or WebView target found",
        2200
      );
    }
  } catch (e) {
    if (!silent) showToast(e.message, 2800);
  }
}

async function addFocusDomainPattern(rawPattern) {
  const pat = String(rawPattern || "").trim();
  if (!pat) return;
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "add_focus",
      pattern: pat,
      switchToFocus: true,
    });
    applyNetworkStatus(res);
    renderNetworkDetail();
    showToast(`Focused on ${pat} — other apps bypass proxy silently`, 2600);
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function removeFocusDomainPattern(pat) {
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "remove_focus",
      pattern: pat,
    });
    applyNetworkStatus(res);
    renderNetworkDetail();
    showToast(`Removed ${pat} from Focus allowlist`, 2000);
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function setProxyCaptureMode(mode) {
  if (mode === "focus" && !netState.focusDomains.length) {
    els.netFocusInput.focus();
    showToast("Add an API domain (e.g. *.myapp.com) first to enable Focus mode", 2800);
    return;
  }
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "set_capture_mode",
      captureMode: mode,
    });
    applyNetworkStatus(res);
    renderNetworkList();
    showToast(
      mode === "focus"
        ? `Focus mode — only capturing ${netState.focusDomains.join(", ")}`
        : "All apps mode (social/OEM domains stay bypassed)",
      2400
    );
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function toggleNetworkCapture() {
  if (netState.running) {
    try {
      const res = await callServer("app_network", {
        device: state.activeDevice?.serial,
        action: "stop",
        source: netState.source,
      });
      applyNetworkStatus(res);
      stopNetworkPoller();
      showToast(
        netState.source === "cdp"
          ? "Disconnected App CDP inspector"
          : "Network capture stopped — device proxy restored"
      );
    } catch (e) {
      showToast(e.message, 3200);
    }
    return;
  }

  if (netState.source === "cdp") {
    try {
      showToast("Connecting directly to App CDP…", 1600);
      const res = await callServer("app_network", {
        device: state.activeDevice?.serial,
        action: "start",
        source: "cdp",
        targetId: netState.selectedCdpTargetId || undefined,
      });
      applyNetworkStatus(res);
      pullNetworkList({ silent: true });
      const tgt = res?.cdp?.target?.label || "App CDP";
      const modeLbl = res?.cdp?.hookMode === "runtime-hook" ? "JS Hook" : "CDP Network";
      showToast(`Connected to ${tgt} (${modeLbl} · No CA)`, 2800);
    } catch (e) {
      showToast(e.message, 4200);
    }
    return;
  }

  if (!state.activeDevice?.isRunning) {
    showToast("Boot an Android emulator or connect a device first", 2600);
    return;
  }
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice.serial,
      action: "start",
      source: "proxy",
      mitm: netState.mitmEnabled,
    });
    applyNetworkStatus(res);
    pullNetworkList({ silent: true });
    const scopeLbl =
      res.captureMode === "focus" && res.focusDomains?.length
        ? `Focus: ${res.focusDomains.join(", ")}`
        : netState.mitmEnabled
        ? "HTTP + HTTPS MITM"
        : "Tunnel";
    showToast(`Capturing on 127.0.0.1:${res.port} (${scopeLbl})`);
  } catch (e) {
    showToast(e.message, 3400);
  }
}

async function triggerInstallAndroidCa() {
  if (!state.activeDevice?.isRunning) {
    showToast("Boot an Android emulator or connect a device first", 2600);
    return;
  }
  try {
    showToast("Pushing Root CA to /sdcard/Download/…", 2000);
    const res = await callServer("app_network", {
      device: state.activeDevice.serial,
      action: "install_ca",
    });
    applyNetworkStatus(res);
    showToast(
      res.sdk >= 30
        ? "Pushed CA to Download/ — in Settings open Encryption & credentials → Install a certificate → CA certificate"
        : "Pushed Antigravity-Proxy-CA.crt & opened Android certificate installer",
      5000
    );
  } catch (e) {
    showToast(e.message, 3400);
  }
}

async function bypassNetworkHost(host) {
  if (!host) return;
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "bypass_host",
      host,
    });
    applyNetworkStatus(res);
    showToast(`Bypassed MITM for ${host} (direct TLS tunnel)`);
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function attachNetworkToChat(entry = null) {
  const caps = app.getHostCapabilities?.();
  const canCtx = Boolean(caps?.updateModelContext);
  const devName = state.activeDevice?.name || "Android Emulator";
  if (entry) {
    const payload = buildNetworkEntryAttachPayload(entry, {
      platformLabel: "Android",
      deviceName: devName,
      statusLabel: statusBadgeLabel(entry),
      durationText: formatDurationShort(entry.durationMs),
      sizeText: formatBytesShort(entry.resSize),
    });
    if (!canCtx) {
      const ok = await copyTextToClipboard(payload.text);
      showToast(
        ok
          ? "Copied request — open Android Emulator in chat side pane to attach directly"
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
          const saved = await callServer("app_attach_component", {
            imageBase64: entry.resBodyDataUrl,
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

  const targetList = netState.visibleEntries.length ? netState.visibleEntries : netState.entries;
  if (!targetList.length) {
    showToast("No captured requests to attach", 2000);
    return;
  }
  const lines = targetList
    .slice(-80)
    .map(
      (e) =>
        `[${e.time}] ${e.method} ${statusBadgeLabel(e)} ${e.url} (${formatDurationShort(e.durationMs)}, ${formatBytesShort(e.resSize)})${e.error ? ` — ${e.error}` : ""}`
    )
    .join("\n");
  const text = `Android Network Traffic (${devName}, ${targetList.length} requests):\n\`\`\`\n${lines.slice(-16000)}\n\`\`\``;
  if (!canCtx) {
    const ok = await copyTextToClipboard(text);
    showToast(
      ok
        ? "Copied traffic summary — open Android Emulator in chat side pane to attach directly"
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
              label: `Android Network (${targetList.length})`,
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

// ============================================================================
// UI Layout Inspector Tree + Properties + Attach Component to Antigravity Chat
// ============================================================================
let inspectorLoadSeq = 0;
let visualReview = null;

function getRecentAndroidErrors() {
  const logs = [];
  const rawLogs = Array.isArray(logState.entries) ? logState.entries : [];
  for (let i = rawLogs.length - 1; i >= 0 && logs.length < 6; i--) {
    const entry = rawLogs[i];
    if (!entry) continue;
    if (logState.hideNoise && entry.isNoise) continue;
    if (entry.level === "E" || entry.level === "F") {
      const msg = String(entry.msg || entry.raw || "").replace(/\s+/g, " ").trim().slice(0, 180);
      if (!msg) continue;
      logs.unshift(`[${entry.level}] ${entry.tag ? `${entry.tag}: ` : ""}${msg}`);
    }
  }
  const network = [];
  const rawNet = Array.isArray(netState.entries) ? netState.entries : [];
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

const inspectorTree = createInspectorTreeController({
  platform: "android",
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
  onHoverNode: (node) => {
    state.hoveredElement = node;
    placeBox(els.inspectorHover, node);
    showAndroidHoverPill(node, null);
    visualReview?.setHoveredNode(node);
  },
  onSelectNode: (node) => {
    state.selectedElement = node;
    renderInspectorBoxes();
    visualReview?.setSelectedNode(node);
  },
  onTapNode: async (node) => {
    if (!node || !state.activeDevice?.isRunning) return;
    const b = getNodeBounds(node);
    try {
      await interact("tap", { x: b.cx, y: b.cy });
      showToast(`Tapped (${b.cx}, ${b.cy})`, 1400);
      setTimeout(() => {
        if (state.activeDrawer === "inspector" && state.activeDevice?.isRunning) {
          loadInspector({ silent: true });
        }
      }, 480);
    } catch (e) {
      showToast(e.message, 2800);
    }
  },
  onAttachNode: (node) => {
    if (!node) return;
    toggleAttachComponent(node);
  },
  onCopyJson: async (node) => {
    if (!node) return;
    const ok = await copyTextToClipboard(JSON.stringify(node, null, 2));
    showToast(ok ? "Copied view JSON" : "Failed to copy view JSON", ok ? 1800 : 2600);
  },
  onCopyText: async (text, label) => {
    const ok = await copyTextToClipboard(String(text ?? ""));
    showToast(ok ? `Copied ${label || "value"}` : "Copy failed", ok ? 1500 : 2400);
  },
  onRefresh: () => loadInspector(),
  onModeChange: (mode, activeElements) => {
    state.inspectorElements = activeElements;
    rebuildAndroidHitIndex(activeElements);
    renderInspectorBoxes();
    showToast(`Inspector tree: ${mode === "full" ? "Full Tree" : "Smart"} (${activeElements.length} views)`, 1500);
  },
  getAttachedIndex: (node) => {
    if (!node) return -1;
    const k = nodeKey(node);
    return state.attachedComponents.findIndex((item) => item.key === k);
  },
});

const androidHitState = {
  sortedIndex: [],
  hits: [],
  stackIdx: 0,
  hitsSig: "",
  lastWheelMs: 0,
  moveRaf: 0,
  pendingMoveEv: null,
  frameRect: null,
  hoverPillEl: null,
  activeEnrichToken: null,
};

function getCachedAndroidFrameRect() {
  if (!androidHitState.frameRect && els.screenFrame) {
    androidHitState.frameRect = els.screenFrame.getBoundingClientRect();
  }
  return androidHitState.frameRect || { left: 0, top: 0, width: 0, height: 0 };
}

function invalidateAndroidFrameRect() {
  androidHitState.frameRect = null;
}

if (els.screenFrame && typeof ResizeObserver !== "undefined") {
  const androidFrameRO = new ResizeObserver(() => invalidateAndroidFrameRect());
  androidFrameRO.observe(els.screenFrame);
}
window.addEventListener("resize", invalidateAndroidFrameRect, { passive: true });

function rebuildAndroidHitIndex(elements) {
  const list = Array.isArray(elements) ? elements : [];
  const records = [];
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (!el) continue;
    const b = getNodeBounds(el);
    if (b.width <= 0 || b.height <= 0) continue;
    records.push({
      el,
      x1: b.x,
      y1: b.y,
      x2: b.x + b.width,
      y2: b.y + b.height,
      area: b.width * b.height,
      depth: el.depth || 0,
      isWeb: el.source === "webview" ? 1 : 0,
      hasInfo: Boolean(el.text || el.contentDesc || el.id || el.testId || el.clickable),
    });
  }
  // Pre-sort once so pointermove never allocates or sorts:
  // smallest area first -> deepest -> WebView DOM node -> has info
  records.sort((a, b) => {
    const areaDiff = a.area - b.area;
    if (Math.abs(areaDiff) > 16) return areaDiff;
    const depthDiff = b.depth - a.depth;
    if (depthDiff !== 0) return depthDiff;
    if (a.isWeb !== b.isWeb) return b.isWeb - a.isWeb;
    if (a.hasInfo !== b.hasInfo) return a.hasInfo ? -1 : 1;
    return a.area - b.area;
  });
  androidHitState.sortedIndex = records;
  androidHitState.hits = [];
  androidHitState.stackIdx = 0;
  androidHitState.hitsSig = "";
}

function hitTestAndroidStack(px, py) {
  const hits = [];
  const records = androidHitState.sortedIndex;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (px >= r.x1 && px <= r.x2 && py >= r.y1 && py <= r.y2) {
      hits.push(r.el);
    }
  }
  return hits;
}

function ensureAndroidHoverPill() {
  if (!androidHitState.hoverPillEl || androidHitState.hoverPillEl.parentElement !== els.inspectorOverlay) {
    const pill = document.createElement("div");
    pill.className = "insp-hover-pill hidden";
    els.inspectorOverlay.appendChild(pill);
    androidHitState.hoverPillEl = pill;
  }
  return androidHitState.hoverPillEl;
}

function hideAndroidHoverPill() {
  if (androidHitState.hoverPillEl) {
    androidHitState.hoverPillEl.classList.add("hidden");
  }
}

function showAndroidHoverPill(node, stackInfo = null) {
  if (!node || !state.inspectorOpen || !state.display) {
    hideAndroidHoverPill();
    return;
  }
  const pill = ensureAndroidHoverPill();
  const r = getCachedAndroidFrameRect();
  if (!r.width || !r.height) return;

  const b = getNodeBounds(node);
  const roleStr = node.source === "webview" && node.tagName ? `<${node.tagName}>` : (node.role || "View");
  const tagText = node.shortId ? `#${node.shortId}` : node.text ? `"${String(node.text).slice(0, 22)}"` : "";
  const dims =
    stackInfo && stackInfo.total > 1
      ? `${b.width}×${b.height} · ↕${stackInfo.pos}/${stackInfo.total}`
      : `${b.width}×${b.height}`;

  pill.innerHTML = "";
  if (node.source === "webview") {
    const wb = document.createElement("span");
    wb.className = "hp-web";
    wb.textContent = "WEB";
    pill.appendChild(wb);
  }
  const rs = document.createElement("span");
  rs.className = "hp-role";
  rs.textContent = roleStr;
  pill.appendChild(rs);

  if (tagText) {
    const ls = document.createElement("span");
    ls.className = "hp-label";
    ls.textContent = tagText;
    pill.appendChild(ls);
  }
  const ds = document.createElement("span");
  ds.className = "hp-size";
  ds.textContent = dims;
  pill.appendChild(ds);

  pill.classList.remove("hidden");

  const sx = r.width / Math.max(1, state.display.width);
  const sy = r.height / Math.max(1, state.display.height);
  const boxLeft = b.x * sx;
  const boxTop = b.y * sy;
  const boxBottom = (b.y + b.height) * sy;
  const tipW = pill.offsetWidth || 150;
  const tipH = pill.offsetHeight || 22;

  let top = boxTop - tipH - 5;
  if (top < 6) top = boxBottom + 5;
  if (top + tipH > r.height - 6) top = Math.max(6, boxTop + 5);
  const left = clamp(boxLeft, 6, Math.max(6, r.width - tipW - 6));
  pill.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

function activateInspectorOverlay() {
  if (!state.activeDevice?.isRunning) {
    deactivateInspectorOverlay();
    return;
  }
  state.inspectorOpen = true;
  invalidateAndroidFrameRect();
  resetTouchAndPinchState();
  els.btnInspect.classList.add("active");
  els.inspectorOverlay.classList.remove("hidden");
  els.inspectorTip.classList.add("hidden");
  renderInspectorBoxes();
  visualReview?.onOverlayOpen();
}

function deactivateInspectorOverlay() {
  state.inspectorOpen = false;
  state.hoveredElement = null;
  state.selectedElement = null;
  androidHitState.pendingMoveEv = null;
  if (androidHitState.moveRaf) {
    cancelAnimationFrame(androidHitState.moveRaf);
    androidHitState.moveRaf = 0;
  }
  hideAndroidHoverPill();
  visualReview?.onOverlayClose();
  els.btnInspect.classList.remove("active");
  els.inspectorOverlay.classList.add("hidden");
  els.inspectorHover.classList.add("hidden");
  els.inspectorSelected.classList.add("hidden");
  els.inspectorTip.classList.add("hidden");
  inspectorTree.hoverExternalNode(null);
}

async function handleInspectorEnrichedEvent(msg) {
  if (!state.inspectorOpen || !state.activeDevice?.isRunning) return;
  if (msg.serial !== state.activeDevice.serial) return;
  if (androidHitState.activeEnrichToken && msg.enrichToken && msg.enrichToken !== androidHitState.activeEnrichToken) {
    return;
  }
  const seq = inspectorLoadSeq;
  try {
    const res = await callServer("app_inspect", {
      device: state.activeDevice.serial,
      strategy: "cached_enriched",
    });
    if (seq !== inspectorLoadSeq || !state.inspectorOpen) return;
    const rawNodes = res?.elements || [];
    if (rawNodes.length === 0) return;

    const prevSelKey = state.selectedElement ? nodeKey(state.selectedElement) : null;
    const activeElements = inspectorTree.setData({
      rawNodes,
      display: res?.display || state.display,
      appLabel: res?.appPackage || "",
      inspectMeta: res?.inspectMeta || null,
      preserveView: true,
    });
    state.inspectorElements = activeElements;
    rebuildAndroidHitIndex(activeElements);
    if (prevSelKey) {
      state.selectedElement = activeElements.find((c) => nodeKey(c) === prevSelKey) || null;
    }
    renderInspectorBoxes();
  } catch {
    // Non-critical background enrichment pull failed — keep Stage 1 tree intact
  }
}

async function loadInspector({ silent = false } = {}) {
  if (!state.activeDevice?.isRunning) return;
  const seq = ++inspectorLoadSeq;
  inspectorTree.setLoading(true);
  try {
    const res = await callServer("app_inspect", {
      device: state.activeDevice.serial,
      strategy: "hybrid",
    });
    if (seq !== inspectorLoadSeq) return;
    if (res?.display) {
      const changed =
        state.display?.width !== res.display.width ||
        state.display?.height !== res.display.height;
      state.display = res.display;
      if (changed) {
        fitViewport();
        invalidateAndroidFrameRect();
      }
    }
    androidHitState.activeEnrichToken = res?.inspectMeta?.enrichToken || null;
    const rawNodes = res?.elements || [];
    const activeElements = inspectorTree.setData({
      rawNodes,
      display: res?.display || state.display,
      appLabel: res?.appPackage || "",
      inspectMeta: res?.inspectMeta || null,
    });
    state.inspectorElements = activeElements;
    rebuildAndroidHitIndex(activeElements);
    if (state.selectedElement) {
      const prevKey = nodeKey(state.selectedElement);
      state.selectedElement = activeElements.find((c) => nodeKey(c) === prevKey) || null;
      visualReview?.setSelectedNode(state.selectedElement);
    }
    renderInspectorBoxes();
    if (!silent) {
      const meta = res?.inspectMeta;
      const msTxt = typeof meta?.elapsedMs === "number" ? ` in ${meta.elapsedMs}ms` : "";
      const webTxt = meta?.webNodeCount > 0 ? ` · ${meta.webNodeCount} WebView DOM` : "";
      showToast(`Inspected ${activeElements.length} views${webTxt}${msTxt}`, 1800);
    }
  } catch (e) {
    if (seq !== inspectorLoadSeq) return;
    inspectorTree.setError(e.message || "Failed to dump Android UI hierarchy");
    showToast(e.message, 3200);
  }
}

function toggleInspector() {
  if (!state.activeDevice?.isRunning) {
    showToast("Boot an Android emulator or connect a device first", 2200);
    return;
  }
  if (state.activeDrawer === "inspector" && state.inspectorOpen) {
    setActiveDrawer(null);
  } else {
    setActiveDrawer("inspector", { forceOpen: true });
  }
}

function closeInspector() {
  deactivateInspectorOverlay();
  state.inspectorElements = [];
  rebuildAndroidHitIndex([]);
  inspectorTree.setData({ rawNodes: [] });
  if (state.activeDrawer === "inspector") {
    setActiveDrawer(null);
  }
}

function placeBox(boxEl, node) {
  if (!node || !state.display) {
    boxEl.classList.add("hidden");
    return;
  }
  const b = getNodeBounds(node);
  const r = getCachedAndroidFrameRect();
  if (!r.width || !r.height) return;
  const sx = r.width / Math.max(1, state.display.width);
  const sy = r.height / Math.max(1, state.display.height);
  boxEl.style.left = `${b.x * sx}px`;
  boxEl.style.top = `${b.y * sy}px`;
  boxEl.style.width = `${Math.max(2, b.width * sx)}px`;
  boxEl.style.height = `${Math.max(2, b.height * sy)}px`;
  boxEl.classList.remove("hidden");
}

function renderInspectorBoxes() {
  if (!state.inspectorOpen) {
    els.inspectorHover.classList.add("hidden");
    els.inspectorSelected.classList.add("hidden");
    hideAndroidHoverPill();
    return;
  }
  placeBox(els.inspectorHover, state.hoveredElement);
  placeBox(els.inspectorSelected, state.selectedElement);
}

els.inspectorOverlay.addEventListener("pointermove", (e) => {
  if (!state.inspectorOpen) return;
  androidHitState.pendingMoveEv = { clientX: e.clientX, clientY: e.clientY };
  if (androidHitState.moveRaf) return;
  androidHitState.moveRaf = requestAnimationFrame(() => {
    androidHitState.moveRaf = 0;
    const ev = androidHitState.pendingMoveEv;
    androidHitState.pendingMoveEv = null;
    if (!ev || !state.inspectorOpen) return;

    const pt = toScreenPoint(ev.clientX, ev.clientY);
    const hits = hitTestAndroidStack(pt.x, pt.y);
    let sig = "";
    for (let i = 0; i < hits.length; i++) sig += (i ? "," : "") + hits[i].index;

    if (sig !== androidHitState.hitsSig) {
      androidHitState.hitsSig = sig;
      androidHitState.hits = hits;
      androidHitState.stackIdx = 0;
    }

    const hit = androidHitState.hits[androidHitState.stackIdx] || null;
    const stackInfo =
      androidHitState.hits.length > 1
        ? { pos: androidHitState.stackIdx + 1, total: androidHitState.hits.length }
        : null;

    if (hit !== state.hoveredElement) {
      state.hoveredElement = hit;
      placeBox(els.inspectorHover, hit);
      showAndroidHoverPill(hit, stackInfo);
      inspectorTree.hoverExternalNode(hit);
      visualReview?.setHoveredNode(hit);
    } else if (hit && stackInfo) {
      showAndroidHoverPill(hit, stackInfo);
    }
  });
});

els.inspectorOverlay.addEventListener(
  "wheel",
  (e) => {
    if (!state.inspectorOpen || androidHitState.hits.length <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    const now = performance.now();
    if (now - androidHitState.lastWheelMs < 110) return;
    if (Math.abs(e.deltaY) < 4 && Math.abs(e.deltaX) < 4) return;
    androidHitState.lastWheelMs = now;
    const dir = e.deltaY >= 0 ? 1 : -1;
    const n = androidHitState.hits.length;
    androidHitState.stackIdx = (androidHitState.stackIdx + dir + n) % n;
    const hit = androidHitState.hits[androidHitState.stackIdx];
    state.hoveredElement = hit;
    placeBox(els.inspectorHover, hit);
    showAndroidHoverPill(hit, { pos: androidHitState.stackIdx + 1, total: n });
    inspectorTree.hoverExternalNode(hit);
    visualReview?.setHoveredNode(hit);
  },
  { passive: false }
);

els.inspectorOverlay.addEventListener("pointerleave", () => {
  androidHitState.pendingMoveEv = null;
  if (androidHitState.moveRaf) {
    cancelAnimationFrame(androidHitState.moveRaf);
    androidHitState.moveRaf = 0;
  }
  androidHitState.hits = [];
  androidHitState.stackIdx = 0;
  androidHitState.hitsSig = "";
  state.hoveredElement = null;
  placeBox(els.inspectorHover, null);
  hideAndroidHoverPill();
  inspectorTree.hoverExternalNode(null);
  visualReview?.setHoveredNode(null);
});

els.inspectorOverlay.addEventListener("click", (e) => {
  if (!state.inspectorOpen) return;
  if (visualReview?.shouldSuppressClick()) return;
  const pt = toScreenPoint(e.clientX, e.clientY);
  const hit = state.hoveredElement || hitTestAndroidStack(pt.x, pt.y)[0] || null;
  if (!hit) return;
  state.selectedElement = hit;
  renderInspectorBoxes();
  inspectorTree.selectExternalNode(hit, { scrollTree: true });
  visualReview?.setSelectedNode(hit);
});

function cropRectFromCanvas(rect) {
  if (!rect || !state.display) return null;
  const src = els.liveCanvas.classList.contains("hidden") ? els.screenImg : els.liveCanvas;
  const sw = src === els.liveCanvas ? els.liveCanvas.width : els.screenImg.naturalWidth;
  const sh = src === els.liveCanvas ? els.liveCanvas.height : els.screenImg.naturalHeight;
  if (!sw || !sh) return null;

  const scaleX = sw / Math.max(1, state.display.width);
  const scaleY = sh / Math.max(1, state.display.height);
  const pad = 8;
  const sx = clamp(Math.floor(rect.x * scaleX) - pad, 0, sw - 1);
  const sy = clamp(Math.floor(rect.y * scaleY) - pad, 0, sh - 1);
  const cw = clamp(Math.ceil(rect.width * scaleX) + pad * 2, 16, sw - sx);
  const ch = clamp(Math.ceil(rect.height * scaleY) + pad * 2, 16, sh - sy);

  const maxDim = 720;
  const outScale = Math.min(1, maxDim / Math.max(cw, ch));
  const outW = Math.max(2, Math.round(cw * outScale));
  const outH = Math.max(2, Math.round(ch * outScale));

  const tmp = document.createElement("canvas");
  tmp.width = outW;
  tmp.height = outH;
  tmp.getContext("2d").drawImage(src, sx, sy, cw, ch, 0, 0, outW, outH);
  const dataUrl = tmp.toDataURL("image/png");
  return {
    dataUrl,
    base64: dataUrl.replace(/^data:image\/png;base64,/, ""),
    width: outW,
    height: outH,
  };
}

function cropNodeFromCanvas(node) {
  return cropRectFromCanvas(getNodeBounds(node))?.dataUrl || null;
}

visualReview = createVisualReviewController({
  platform: "android",
  overlayEl: els.inspectorOverlay,
  screenFrameEl: els.screenFrame,
  trayMountEl: els.inspReviewTray,
  btnMeasureToggle: els.btnInspMeasure,
  btnRegionToggle: els.btnInspRegion,
  getDisplay: () => state.display,
  getDeviceContext: () => ({
    name: state.activeDevice?.name || state.activeDevice?.serial || "Android Emulator",
    runtime: state.activeDevice?.runtime || "",
    theme: state.darkMode ? "Dark" : "Light",
    appName: state.inspectorElements[0]?.packageName || "",
  }),
  getElements: () => state.inspectorElements,
  getSelectedNode: () => state.selectedElement,
  isInspectorOpen: () => state.inspectorOpen,
  isNodeAttached: (node) =>
    Boolean(node && state.attachedComponents.some((item) => item.key === nodeKey(node))),
  getRecentErrors: () => getRecentAndroidErrors(),
  cropRectFromCanvas: (rect) => cropRectFromCanvas(rect),
  uploadSnapshot: async ({ dataUrl, label }) =>
    callServer("app_attach_component", {
      imageBase64: dataUrl,
      mimeType: "image/png",
      label,
    }),
  onAttachNode: (node) => toggleAttachComponent(node),
  onTapNode: async (node) => {
    if (!node || !state.activeDevice?.isRunning) return;
    const b = getNodeBounds(node);
    try {
      await interact("tap", { x: b.cx, y: b.cy });
      showToast(`Tapped (${b.cx}, ${b.cy})`, 1400);
      setTimeout(() => {
        if (state.activeDrawer === "inspector" && state.activeDevice?.isRunning) {
          loadInspector({ silent: true });
        }
      }, 480);
    } catch (e) {
      showToast(e.message, 2800);
    }
  },
  onSelectNode: (node) => {
    state.selectedElement = node;
    renderInspectorBoxes();
    inspectorTree.selectExternalNode(node, { scrollTree: true });
  },
  onClearSelection: () => {
    state.selectedElement = null;
    renderInspectorBoxes();
    inspectorTree.selectExternalNode(null);
  },
  onPinsChanged: () => {
    void syncAttachedContextToChat({ silentUnavailable: true });
  },
  onSyncAllToChat: async (pins) => {
    if (!pins || pins.length === 0) return;
    const caps = app.getHostCapabilities?.();
    if (caps?.updateModelContext) {
      await syncAttachedContextToChat();
      showToast(`Synced ${pins.length} review ${pins.length === 1 ? "pin" : "pins"} to chat`, 2000);
    } else {
      const md = buildReviewBatchMarkdown(pins, {
        platform: "android",
        display: state.display,
        deviceContext: {
          name: state.activeDevice?.name || "Android Emulator",
          runtime: state.activeDevice?.runtime || "",
          theme: state.darkMode ? "Dark" : "Light",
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
  supportsLiveCss: true,
  getWebViewStyles: async (node) => {
    if (!state.activeDevice?.serial) throw new Error("No active Android device");
    return callServer("app_inspect", {
      device: state.activeDevice.serial,
      action: "web_get_styles",
      targetId: node.webTargetId,
      domRef: node.domRef,
    });
  },
  applyWebViewCss: async (node, { styles, reset }) => {
    if (!state.activeDevice?.serial) throw new Error("No active Android device");
    return callServer("app_inspect", {
      device: state.activeDevice.serial,
      action: "web_apply_css",
      targetId: node.webTargetId,
      domRef: node.domRef,
      styles,
      reset,
    });
  },
});

async function syncAttachedContextToChat({ silentUnavailable = false } = {}) {
  const reviewBlocks = visualReview ? visualReview.buildChatBlocks() : [];
  const totalCount = state.attachedComponents.length + (visualReview?.getPins().length || 0);
  els.attachBadge.textContent = String(totalCount);
  els.attachBadge.classList.toggle("hidden", totalCount === 0);
  inspectorTree.syncAttached();
  visualReview?.renderFloatingPill();

  const caps = app.getHostCapabilities?.();
  if (!caps?.updateModelContext) {
    if (!silentUnavailable) showToast("Chat attachment unavailable in this view", 2500);
    return;
  }
  const content = [];
  for (const item of state.attachedComponents) {
    content.push({
      type: "text",
      text: item.summaryText,
      _meta: {
        "com.google.antigravity/ui": {
          label: item.label,
          group: { label: `Android UI (${state.attachedComponents.length})` },
        },
      },
    });
    if (item.uri) {
      content.push({
        type: "resource_link",
        uri: item.uri,
        name: `${item.label}.png`,
        title: item.label,
        mimeType: "image/png",
      });
    }
  }
  content.push(...reviewBlocks);
  await app.updateModelContext({ content });
}

async function toggleAttachComponent(targetNode = null) {
  const node = targetNode || state.selectedElement;
  if (!node) return;
  const k = nodeKey(node);
  const existingIdx = state.attachedComponents.findIndex((item) => item.key === k);
  if (existingIdx !== -1) {
    const [removed] = state.attachedComponents.splice(existingIdx, 1);
    await syncAttachedContextToChat();
    showToast(`Removed ${removed.label} from chat`, 1600);
    return;
  }
  await attachSelectedComponent(node);
}

async function attachSelectedComponent(targetNode = null) {
  const node = targetNode || state.selectedElement;
  if (!node) return;
  const b = getNodeBounds(node);
  const label = `${node.role || "View"}${node.shortId ? `#${node.shortId}` : node.text ? ` "${node.text.slice(0, 22)}"` : ""}`;
  let uri = null;
  try {
    const dataUrl = cropNodeFromCanvas(node);
    if (dataUrl) {
      const saved = await callServer("app_attach_component", {
        imageBase64: dataUrl,
        mimeType: "image/png",
        label,
      });
      uri = saved?.uri || null;
    }
  } catch {
    // attach metadata even if image crop fails
  }

  const isWeb = node.source === "webview" && node.tagName;
  const summaryText = [
    `${isWeb ? "Android WebView DOM Element" : "Android UI Component"} (${state.activeDevice?.name || "Emulator"}):`,
    isWeb ? `- Tag: <${node.tagName}>` : `- Class: ${node.className || node.role}`,
    node.id ? (isWeb ? `- id: #${node.id}` : `- resource-id: ${node.id}`) : null,
    node.webClasses ? `- class: ${node.webClasses}` : null,
    node.testId ? `- data-testid: ${node.testId}` : null,
    node.ariaRole ? `- role: ${node.ariaRole}` : null,
    node.text ? `- text: "${node.text}"` : null,
    node.contentDesc ? (isWeb ? `- aria-label: "${node.contentDesc}"` : `- content-desc: "${node.contentDesc}"`) : null,
    node.placeholder ? `- placeholder: "${node.placeholder}"` : null,
    node.href ? `- href: ${node.href}` : null,
    node.src ? `- src: ${node.src}` : null,
    node.webUrl ? `- page: ${node.webUrl}` : null,
    node.css ? `- css: ${Object.entries(node.css).map(([k, v]) => `${k}: ${v}`).join("; ")}` : null,
    node.packageName ? `- package: ${node.packageName}` : null,
    `- bounds: [${b.x},${b.y}][${b.x + b.width},${b.y + b.height}] (${b.width}x${b.height}, center ${b.cx},${b.cy})`,
    `- flags: clickable=${Boolean(node.clickable)}, enabled=${node.enabled !== false}, scrollable=${Boolean(node.scrollable)}`,
  ]
    .filter(Boolean)
    .join("\n");

  state.attachedComponents.push({ key: nodeKey(node), label, uri, summaryText });
  await syncAttachedContextToChat();
  showToast(`Attached ${label} to chat`);
}

async function attachCurrentScreenToChat() {
  if (!state.activeDevice?.isRunning) return;
  if (state.attachedComponents.length > 0 || (visualReview?.getPins().length || 0) > 0) {
    state.attachedComponents = [];
    visualReview?.clearPins({ silent: true });
    await syncAttachedContextToChat();
    showToast("Cleared attached Android context");
    return;
  }
  const src = els.liveCanvas.classList.contains("hidden") ? els.screenImg : els.liveCanvas;
  const sw = src === els.liveCanvas ? els.liveCanvas.width : els.screenImg.naturalWidth;
  const sh = src === els.liveCanvas ? els.liveCanvas.height : els.screenImg.naturalHeight;
  if (!sw || !sh) return;
  const tmp = document.createElement("canvas");
  tmp.width = sw;
  tmp.height = sh;
  tmp.getContext("2d").drawImage(src, 0, 0, sw, sh);
  const saved = await callServer("app_attach_component", {
    imageBase64: tmp.toDataURL("image/png"),
    mimeType: "image/png",
    label: `${state.activeDevice.name} Screen`,
  });
  state.attachedComponents.push({
    label: `${state.activeDevice.name} Screen`,
    uri: saved?.uri,
    summaryText: `Android Emulator screen (${state.activeDevice.name}, ${state.activeDevice.runtime}, ${state.display?.width}x${state.display?.height}px).`,
  });
  await syncAttachedContextToChat();
  showToast("Attached current Android screen to chat");
}

// ============================================================================
// Actions & Lifecycle
// ============================================================================
function syncNotifButton() {
  if (!els.btnNotif) return;
  els.btnNotif.classList.toggle("active", Boolean(state.notifOpen));
  els.btnNotif.dataset.tip = state.notifOpen
    ? "Close Notification Shade (Shift: Quick Settings)"
    : "Open Notification Shade (Shift: Quick Settings)";
}

function triggerButton(button, opts = {}) {
  if (!state.activeDevice?.isRunning) return;
  if (button === "home" || button === "back" || button === "power") {
    state.notifOpen = false;
    syncNotifButton();
  }
  if (profilerCtrl?.isRecordingMacro?.()) {
    profilerCtrl.recordMacroStep({ type: "button", button, ...(opts.longPress ? { longPress: true } : {}) });
  }
  if (!opts.longPress && wsSend({ type: "button", button })) return;
  interact("button", { button, longPress: Boolean(opts.longPress) }).catch((e) =>
    showToast(e.message, 2800)
  );
}

async function triggerNotificationToggle(quickSettings = false) {
  if (!state.activeDevice?.isRunning) return;
  try {
    const res = await interact("button", {
      button: quickSettings ? "quick-settings" : "notifications",
    });
    if (typeof res?.expanded === "boolean") {
      state.notifOpen = res.expanded;
    } else {
      state.notifOpen = !state.notifOpen;
    }
    syncNotifButton();
    showToast(
      state.notifOpen
        ? quickSettings
          ? "Quick Settings opened"
          : "Notification shade opened"
        : "Notification shade closed",
      1500
    );
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function triggerRotate(direction) {
  if (!state.activeDevice?.isRunning) return;
  try {
    const res = await interact("rotate", { direction });
    if (res?.display) {
      state.display = res.display;
      fitViewport();
      updateStreamMetaLabel(wsState.isActiveMotion ? wsState.displayedFps : null);
    }
    if (state.inspectorOpen) setTimeout(loadInspector, 350);
  } catch (e) {
    showToast(e.message, 2800);
  }
}

async function saveScreenshot() {
  if (!state.activeDevice?.isRunning) return;
  try {
    const res = await interact("save_screenshot");
    const folderLabel = state.settings?.screenshotDirDisplay || "~/Desktop";
    showToast(`Saved ${res.savedPath?.split("/").pop() || "screenshot"} to ${folderLabel}`);
  } catch (e) {
    showToast(e.message, 3000);
  }
}

const ANDROID_SHORTCUTS = [
  { group: "Hardware" },
  { label: "Power (sleep / wake)", kbd: "⌘P" },
  { label: "Volume Up", kbd: "⌘↑" },
  { label: "Volume Down", kbd: "⌘↓" },
  { label: "Mute / Unmute", kbd: "⌘⇧M" },
  { label: "Rotate Left", kbd: "⌘←" },
  { label: "Rotate Right", kbd: "⌘→" },
  { group: "Navigation" },
  { label: "Back", kbd: "⌘[" },
  { label: "Home", kbd: "⌘H" },
  { label: "Overview / Recents", kbd: "⌘⇧R" },
  { label: "Notification Shade", kbd: "⌘⇧D" },
  { label: "Quick Settings", kbd: "⌥⌘⇧D" },
  { group: "Studio Tools" },
  { label: "Dark / Light Mode", kbd: "⌘⇧A" },
  { label: "Layout Inspector", kbd: "⌘I" },
  { label: "Apps & Deep Links", kbd: "⌘⇧P" },
  { label: "Logcat Viewer", kbd: "⌘⇧L" },
  { label: "Network Inspector", kbd: "⌘⇧N" },
  { label: "Hardware Profiler", kbd: "⌘⇧O" },
  { label: "App Data (SQLite & Storage)", kbd: "⌘⇧Y" },
  { label: "Extended Controls", kbd: "⌘⇧E" },
  { label: "Take Screenshot", kbd: "⌘S" },
  { label: "Record Screen", kbd: "⌘⇧V" },
  { label: "Attach to Chat", kbd: "⌘⇧K" },
  { label: "Settings & Shortcuts", kbd: "⌘," },
  { label: "Expand / Collapse Rail", kbd: "⌘\\" },
  { group: "Visual Review (Inspector)" },
  { label: "Comment on selected element", kbd: "C" },
  { label: "Add selected element to chat", kbd: "⌘L" },
  { label: "Live WebView CSS tweak", kbd: "S" },
  { label: "Measure distance (Figma guides)", kbd: "Hold ⌥" },
  { label: "Region / area comment", kbd: "⇧ + Drag" },
];

let shortcutsRendered = false;
function renderShortcutsGrid() {
  if (!els.shortcutsGrid || shortcutsRendered) return;
  shortcutsRendered = true;
  els.shortcutsGrid.innerHTML = "";
  for (const item of ANDROID_SHORTCUTS) {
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
  const videoDisplay = settings.videoDirDisplay || settings.videoDir || "~/Desktop";
  if (els.settingShotDir && document.activeElement !== els.settingShotDir) {
    els.settingShotDir.value = shotDisplay;
  }
  if (els.settingVideoDir && document.activeElement !== els.settingVideoDir) {
    els.settingVideoDir.value = videoDisplay;
  }
  if (els.btnScreenshot) {
    els.btnScreenshot.dataset.tip = `Take Screenshot (${shotDisplay})`;
  }
  if (els.btnRecord) {
    els.btnRecord.dataset.tip = `Start / Stop Screen Recording (${videoDisplay})`;
  }
  updateCtrl?.applySettings(settings);
}

async function loadCaptureSettings() {
  try {
    const res = await callServer("app_interact", { action: "get_settings" });
    if (res?.settings) applySettingsState(res.settings);
  } catch {
    // ignore
  }
}

async function saveCaptureSettings(patch, toastMsg = "Capture folders saved") {
  try {
    const res = await callServer("app_interact", { action: "save_settings", payload: patch });
    if (res?.settings) applySettingsState(res.settings);
    if (toastMsg) showToast(toastMsg, 2000);
  } catch (e) {
    showToast(e.message, 3200);
  }
}

async function browseCaptureFolder(kind) {
  const isVideo = kind === "video";
  const currentPath = isVideo
    ? els.settingVideoDir?.value?.trim() || state.settings?.videoDir
    : els.settingShotDir?.value?.trim() || state.settings?.screenshotDir;
  try {
    const res = await callServer("app_interact", {
      action: "pick_folder",
      payload: {
        prompt: isVideo ? "Choose folder for Android screen recordings" : "Choose folder for Android screenshots",
        defaultDir: currentPath,
      },
    });
    if (res?.unsupported) {
      showToast("Folder picker unavailable on this OS — paste folder path directly", 3000);
      (isVideo ? els.settingVideoDir : els.settingShotDir)?.focus();
      return;
    }
    if (res?.cancelled || !res?.path) return;
    if (isVideo && els.settingVideoDir) els.settingVideoDir.value = res.displayPath || res.path;
    if (!isVideo && els.settingShotDir) els.settingShotDir.value = res.displayPath || res.path;
    await saveCaptureSettings(
      isVideo ? { videoDir: res.path } : { screenshotDir: res.path },
      `${isVideo ? "Recordings" : "Screenshots"} folder → ${res.displayPath || res.path}`
    );
  } catch (e) {
    showToast(e.message, 3200);
  }
}

async function openCaptureFolder(kind) {
  const isVideo = kind === "video";
  const target = isVideo
    ? els.settingVideoDir?.value?.trim() || state.settings?.videoDir
    : els.settingShotDir?.value?.trim() || state.settings?.screenshotDir;
  try {
    await callServer("app_interact", { action: "open_folder", payload: { path: target } });
  } catch (e) {
    showToast(e.message, 3000);
  }
}

async function bootActiveAvd(action = "boot") {
  const dev = state.activeDevice;
  if (!dev) return;
  state.booting = true;
  state.localBootInFlight = true;
  renderStageVisibility();
  els.bootingTitle.textContent = `Booting ${dev.name}…`;
  try {
    const res = await interact(action, { device: dev.avdName || dev.id });
    state.booting = false;
    state.localBootInFlight = false;
    if (res?.state) applyState(res.state);
    else await refreshState();
    showToast(`${state.activeDevice?.name || dev.name} is ready`);
  } catch (e) {
    state.booting = false;
    state.localBootInFlight = false;
    renderStageVisibility();
    showToast(e.message, 4000);
  }
}

async function stopActiveAvd() {
  const dev = state.activeDevice;
  if (!dev?.isRunning || !dev.isEmulator) return;
  stopAllStreams();
  closeInspector();
  // Immediately show Stopping state locally while QEMU saves Quick Boot snapshot
  state.activeDevice = {
    ...dev,
    id: dev.avdName ? `avd:${dev.avdName}` : dev.id,
    serial: null,
    isRunning: false,
    isBooting: false,
    isStopping: true,
    state: "Stopping",
  };
  renderStageVisibility();
  try {
    const res = await interact("shutdown", { device: dev.serial });
    if (res?.state) applyState(res.state);
    else await refreshState();
    showToast(`Stopped ${dev.name}`);
  } catch (e) {
    await refreshState();
    showToast(e.message, 3200);
  }
}

function renderStageVisibility() {
  renderDevicePickerButton();
  const dev = state.activeDevice;
  if (state.booting || dev?.isBooting) {
    els.emptyState.classList.add("hidden");
    els.deviceShell.classList.add("hidden");
    els.bootingState.classList.remove("hidden");
    if (dev?.name && !els.bootingTitle.textContent.includes(dev.name)) {
      els.bootingTitle.textContent = `Booting ${dev.name}…`;
    }
    els.streamMetaPill.textContent = "Booting…";
    if (!state.localBootInFlight) ensureBootPoll(2000);
    return;
  }
  els.bootingState.classList.add("hidden");
  if (!dev || !dev.isRunning) {
    els.deviceShell.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    if (dev?.isStopping) {
      els.emptyTitle.textContent = `Stopping ${dev.name}…`;
      els.emptySub.textContent = `${dev.runtime} · Saving Quick Boot snapshot and shutting down cleanly.`;
      els.btnBootEmbedded.disabled = true;
      els.btnBootCold.disabled = true;
      els.btnBootWindowed.disabled = true;
      els.streamMetaPill.textContent = "Stopping…";
      ensureBootPoll(1200);
      return;
    }
    clearBootPoll();
    if (dev) {
      els.emptyTitle.textContent = `${dev.name} is Stopped`;
      els.emptySub.textContent = `${dev.runtime} · Boot embedded directly in this side pane (no floating QEMU window).`;
    } else {
      els.emptyTitle.textContent = "No Android Devices Found";
      els.emptySub.textContent = "Create an AVD in Android Studio or plug in an Android device with USB Debugging enabled.";
    }
    els.btnBootEmbedded.disabled = !dev?.avdName;
    els.btnBootCold.disabled = !dev?.avdName;
    els.btnBootWindowed.disabled = !dev?.avdName;
    els.streamMetaPill.textContent = dev ? "Stopped" : "No Device";
    return;
  }

  clearBootPoll();
  els.emptyState.classList.add("hidden");
  els.deviceShell.classList.remove("hidden");
  fitViewport();
}

function applyState(next) {
  if (!next) return;
  const prevSerial = state.activeDevice?.serial;
  state.devices = next.devices || [];
  state.activeDevice = next.activeDevice || null;
  state.display = next.display || null;
  state.apps = next.apps || [];
  state.extended = next.extended || null;
  if (Array.isArray(next.gpsPresets)) state.gpsPresets = next.gpsPresets;
  if (next.settings) applySettingsState(next.settings);
  if (next.network) applyNetworkStatus(next.network);
  state.stream = next.stream || null;
  state.recording = Boolean(next.extended?.recording);
  if (prevSerial !== state.activeDevice?.serial) {
    state.notifOpen = false;
    syncNotifButton();
    profilerCtrl?.onDeviceChanged();
    dataCtrl?.onDeviceChanged();
  }

  if (state.stream?.wsOrigin) {
    connectEventBus(state.stream.wsOrigin);
  }
  if (!state.localBootInFlight) {
    state.booting = Boolean(state.activeDevice?.isBooting);
  }

  els.recordingBadge.classList.toggle("hidden", !state.recording);
  els.btnRecord.classList.toggle("recording", state.recording);
  els.recordLabel.textContent = state.recording ? "Stop Recording" : "Record Screen";

  renderStageVisibility();
  renderExtendedUI();
  if (state.activeDrawer === "apps") renderAppsList();

  if (state.activeDevice?.isRunning) {
    const wsClosed = !wsState.socket || wsState.socket.readyState >= WebSocket.CLOSING;
    if (wsClosed || prevSerial !== state.activeDevice.serial) {
      connectStream();
    }
  } else {
    stopAllStreams();
  }
}

async function refreshState(requestedDevice) {
  try {
    const next = await callServer("app_state", requestedDevice ? { device: requestedDevice } : {});
    applyState(next);
  } catch (e) {
    showToast(e.message, 3200);
  }
}

// ============================================================================
// Wire Up Controls
// ============================================================================
els.btnBootEmbedded.addEventListener("click", () => bootActiveAvd("boot"));
els.btnBootCold.addEventListener("click", () => bootActiveAvd("cold_boot"));
els.btnBootWindowed.addEventListener("click", () => bootActiveAvd("boot_windowed"));
els.btnMenuColdBoot.addEventListener("click", () => { setDeviceMenuOpen(false); bootActiveAvd("cold_boot"); });
els.btnMenuStopEmu.addEventListener("click", () => { setDeviceMenuOpen(false); stopActiveAvd(); });
els.btnRefresh.addEventListener("click", () => {
  stopAllStreams();
  refreshState(state.activeDevice?.id);
});

[els.btnFps60, els.btnFps120].forEach((btn) => {
  btn.addEventListener("click", () => {
    const fps = Number(btn.dataset.fps);
    state.targetFps = fps;
    els.btnFps60.classList.toggle("active", fps === 60);
    els.btnFps120.classList.toggle("active", fps === 120);
    wsSend({ type: "setFps", fps });
    showToast(`Stream target set to ${fps} FPS`);
  });
});

// Power button supports hold for Android Power Menu
(() => {
  let downAt = 0;
  els.btnPower.addEventListener("pointerdown", () => { downAt = performance.now(); });
  els.btnPower.addEventListener("pointerup", () => {
    const held = performance.now() - downAt;
    downAt = 0;
    triggerButton("power", { longPress: held >= 500 });
  });
})();

els.btnVolUp.addEventListener("click", () => triggerButton("volume-up"));
els.btnVolDown.addEventListener("click", () => triggerButton("volume-down"));
els.btnMute.addEventListener("click", () => triggerButton("mute"));
els.btnRotateLeft.addEventListener("click", () => triggerRotate("left"));
els.btnRotateRight.addEventListener("click", () => triggerRotate("right"));
els.btnBack.addEventListener("click", () => triggerButton("back"));
els.btnHome.addEventListener("click", () => triggerButton("home"));
els.btnRecents.addEventListener("click", () => triggerButton("recents"));
els.btnNotif.addEventListener("click", (e) => triggerNotificationToggle(e.shiftKey));

els.btnDarkMode.addEventListener("click", async () => {
  if (!state.activeDevice?.isRunning) return;
  const next = state.darkMode ? "light" : "dark";
  try {
    await interact("appearance", { mode: next });
    state.darkMode = next === "dark";
    els.btnDarkMode.classList.toggle("active", state.darkMode);
    showToast(`Android ${next === "dark" ? "Dark" : "Light"} Mode`);
  } catch (e) { showToast(e.message, 3000); }
});

els.btnInspect.addEventListener("click", toggleInspector);
els.btnApps.addEventListener("click", () => setActiveDrawer("apps"));
els.btnLogcat.addEventListener("click", () => setActiveDrawer("logcat"));
els.btnNetwork.addEventListener("click", () => setActiveDrawer("network"));
els.btnProfiler?.addEventListener("click", () => setActiveDrawer("profiler"));
els.btnData?.addEventListener("click", () => setActiveDrawer("data"));
els.profHudPill?.addEventListener("click", () => setActiveDrawer("profiler", { forceOpen: true }));
els.btnExtended.addEventListener("click", () => setActiveDrawer("extended"));

if (els.profilerDrawer) {
  profilerCtrl = createProfilerController({
    platform: "android",
    container: els.profilerDrawer,
    hudEl: els.profHudPill,
    createAgySelect,
    callProfiler: (action, payload = {}) =>
      callServer("app_profiler", {
        device: state.activeDevice?.serial || undefined,
        action,
        ...payload,
      }),
    getCorrelatedEvents: () => {
      const evts = [];
      for (const e of (netState.entries || []).slice(-60)) {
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
      const caps = app.getHostCapabilities?.();
      if (!caps?.updateModelContext) {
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
                  label: payload.label || "Android Profiler",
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
    onMacroRecordingChange: (active) => {
      els.deviceShell?.classList.toggle("macro-recording", Boolean(active));
    },
    showToast,
  });
}

if (els.dataDrawer) {
  dataCtrl = createDataInspectorController({
    platform: "android",
    container: els.dataDrawer,
    createAgySelect,
    callData: (action, payload = {}) =>
      callServer("app_data", {
        device: state.activeDevice?.serial || undefined,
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
      const caps = app.getHostCapabilities?.();
      if (!caps?.updateModelContext) {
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
                  label: payload.label || "Android Data",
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
els.btnSettings?.addEventListener("click", () => setActiveDrawer("settings"));
els.btnScreenshot.addEventListener("click", saveScreenshot);
els.btnRecord.addEventListener("click", async () => {
  if (!state.activeDevice?.isRunning) return;
  try {
    const res = await interact("toggle_record");
    state.recording = Boolean(res?.recording);
    els.recordingBadge.classList.toggle("hidden", !state.recording);
    els.btnRecord.classList.toggle("recording", state.recording);
    els.recordLabel.textContent = state.recording ? "Stop Recording" : "Record Screen";
    const folderLabel = state.settings?.videoDirDisplay || "~/Desktop";
    showToast(
      state.recording
        ? "Screen recording started (up to 3 min)"
        : `Saved ${res.savedPath?.split("/").pop() || "recording"} to ${folderLabel}`,
      3000
    );
  } catch (e) { showToast(e.message, 3200); }
});
els.btnAttachChat.addEventListener("click", attachCurrentScreenToChat);

// Settings Drawer Handlers
els.btnBrowseShotDir?.addEventListener("click", () => browseCaptureFolder("screenshot"));
els.btnOpenShotDir?.addEventListener("click", () => openCaptureFolder("screenshot"));
els.btnResetShotDir?.addEventListener("click", () => {
  const def = state.settings?.defaultDirDisplay || "~/Desktop";
  if (els.settingShotDir) els.settingShotDir.value = def;
  saveCaptureSettings({ screenshotDir: "" }, `Screenshots folder reset to ${def}`);
});
els.btnBrowseVideoDir?.addEventListener("click", () => browseCaptureFolder("video"));
els.btnOpenVideoDir?.addEventListener("click", () => openCaptureFolder("video"));
els.btnResetVideoDir?.addEventListener("click", () => {
  const def = state.settings?.defaultDirDisplay || "~/Desktop";
  if (els.settingVideoDir) els.settingVideoDir.value = def;
  saveCaptureSettings({ videoDir: "" }, `Recordings folder reset to ${def}`);
});
els.btnSaveSettings?.addEventListener("click", () => {
  saveCaptureSettings({
    screenshotDir: els.settingShotDir?.value?.trim() ?? "",
    videoDir: els.settingVideoDir?.value?.trim() ?? "",
  });
});
[els.settingShotDir, els.settingVideoDir].forEach((inp) => {
  inp?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      els.btnSaveSettings?.click();
      inp.blur();
    }
  });
});

els.btnInspAttach.addEventListener("click", () => attachSelectedComponent());
els.btnInspCopy.addEventListener("click", async () => {
  if (!state.selectedElement) return;
  const ok = await copyTextToClipboard(JSON.stringify(state.selectedElement, null, 2));
  showToast(ok ? "Copied view JSON" : "Failed to copy view JSON", ok ? 1800 : 2600);
});
els.btnInspClose.addEventListener("click", () => {
  state.selectedElement = null;
  els.inspectorSelected.classList.add("hidden");
  els.inspectorTip.classList.add("hidden");
});

// Extended Controls handlers (AGY Minimal GPS, Battery, Network, Phone, Snapshots, Dev)
renderGpsPresets();

// Allow pasting "lat, lng" directly into Latitude or Longitude input
[els.gpsLat, els.gpsLng].forEach((inp) => {
  inp.addEventListener("paste", (e) => {
    const pasted = e.clipboardData?.getData("text") || "";
    const m = pasted.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
    if (m) {
      e.preventDefault();
      els.gpsLat.value = m[1];
      els.gpsLng.value = m[2];
      state.activeGpsKey = null;
      state.gpsApplied = false;
      renderGpsPresets();
      updateGpsActiveBanner("Custom Location", m[1], m[2], els.gpsAlt.value, false);
      showToast(`Parsed coordinates: ${m[1]}, ${m[2]}`);
    }
  });
  inp.addEventListener("input", () => {
    state.activeGpsKey = null;
    state.gpsApplied = false;
    renderGpsPresets();
    updateGpsActiveBanner("Custom Location", els.gpsLat.value, els.gpsLng.value, els.gpsAlt.value, false);
  });
});

els.btnApplyGps.addEventListener("click", () => applyGpsLocation());
els.btnToggleCustomGps.addEventListener("click", () => toggleCustomGpsForm());
els.btnQuickSaveGps.addEventListener("click", () => toggleCustomGpsForm(true));
els.btnCancelCustomGps.addEventListener("click", () => toggleCustomGpsForm(false));
els.btnSaveCustomGps.addEventListener("click", saveCustomGpsFromInputs);
els.customGpsName.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); saveCustomGpsFromInputs(); }
  if (e.key === "Escape") toggleCustomGpsForm(false);
});

els.batLevel.addEventListener("input", () => syncBatterySlider(els.batLevel.value));
els.batQuickPills.querySelectorAll(".quick-pill").forEach((pill) => {
  pill.addEventListener("click", () => syncBatterySlider(pill.dataset.bat));
});
wireSwitchRow(els.batAcRow, els.batAc);

els.btnApplyBattery.addEventListener("click", async () => {
  try {
    const status = selects.batStatus.getValue();
    await interact("battery", {
      payload: {
        level: Number(els.batLevel.value),
        status,
        ac: getSwitch(els.batAc),
      },
    });
    showToast(`Battery set to ${els.batLevel.value}% (${status})`);
  } catch (e) { showToast(e.message, 3200); }
});

wireSwitchRow(els.netAirplaneRow, els.netAirplane);

els.btnApplyNetwork.addEventListener("click", async () => {
  try {
    const speed = selects.netSpeed.getValue();
    await interact("network", {
      payload: {
        speed,
        signal: Number(selects.netSignal.getValue()),
        data: selects.netData.getValue(),
        airplane: getSwitch(els.netAirplane),
      },
    });
    showToast(`Network updated (${speed.toUpperCase()})`);
  } catch (e) { showToast(e.message, 3200); }
});

els.btnPhoneCall.addEventListener("click", async () => {
  try {
    await interact("phone", { payload: { action: "call", number: els.phoneNum.value } });
    showToast(`Incoming call from ${els.phoneNum.value}`);
  } catch (e) { showToast(e.message, 3200); }
});
els.btnPhoneAccept.addEventListener("click", async () => {
  try {
    await interact("phone", { payload: { action: "accept", number: els.phoneNum.value } });
    showToast("Call accepted");
  } catch (e) { showToast(e.message, 3200); }
});
els.btnPhoneEnd.addEventListener("click", async () => {
  try {
    await interact("phone", { payload: { action: "cancel", number: els.phoneNum.value } });
    showToast("Call ended");
  } catch (e) { showToast(e.message, 3200); }
});

els.btnSendSms.addEventListener("click", async () => {
  const message = els.smsBody.value.trim();
  if (!message) return;
  try {
    await interact("sms", { payload: { number: els.phoneNum.value, message } });
    els.smsBody.value = "";
    showToast(`SMS sent from ${els.phoneNum.value}`);
  } catch (e) { showToast(e.message, 3200); }
});

document.querySelectorAll(".finger-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const id = Number(btn.dataset.finger);
    try {
      await interact("fingerprint", { payload: { fingerId: id } });
      showToast(`Touched Fingerprint #${id}`);
    } catch (e) { showToast(e.message, 3200); }
  });
});

els.btnSaveSnap.addEventListener("click", async () => {
  const name = els.snapNameInput.value.trim() || `snap_${Date.now().toString().slice(-4)}`;
  try {
    showToast(`Saving snapshot "${name}"…`);
    const res = await interact("snapshot", { payload: { action: "save", name } });
    els.snapNameInput.value = "";
    if (res.extended) {
      state.extended = res.extended;
      renderSnapshotsList(state.extended.snapshots || []);
    }
    showToast(`Saved snapshot "${name}"`);
  } catch (e) { showToast(e.message, 3400); }
});

wireSwitchRow(els.devLayoutBoundsRow, els.devLayoutBounds, async (enabled) => {
  try {
    await interact("layout_bounds", { payload: { enabled } });
    showToast(`Layout Bounds ${enabled ? "ON" : "OFF"}`);
  } catch (e) {
    setSwitch(els.devLayoutBounds, !enabled);
    showToast(e.message, 3000);
  }
});

wireSwitchRow(els.devDemoBarRow, els.devDemoBar, async (enabled) => {
  try {
    await interact("demo_status_bar", { mode: enabled ? "demo" : "clear" });
    showToast(`Demo Status Bar ${enabled ? "ON" : "OFF"}`);
  } catch (e) {
    setSwitch(els.devDemoBar, !enabled);
    showToast(e.message, 3000);
  }
});

els.animScaleGroup.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const scale = Number(btn.dataset.scale);
    try {
      await interact("animation_scale", { payload: { scale } });
      els.animScaleGroup.querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
      showToast(`Animation scale: ${scale === 0 ? "Off" : `${scale}×`}`);
    } catch (e) { showToast(e.message, 3000); }
  });
});

els.btnDevColdBoot.addEventListener("click", () => { setActiveDrawer(null); bootActiveAvd("cold_boot"); });
els.btnDevWipeBoot.addEventListener("click", () => { setActiveDrawer(null); bootActiveAvd("wipe_boot"); });
els.btnDevStop.addEventListener("click", () => { setActiveDrawer(null); stopActiveAvd(); });

// Apps Drawer handlers
els.btnOpenUrl.addEventListener("click", async () => {
  const url = els.urlInput.value.trim();
  if (!url) return;
  try {
    await interact("open_url", { url });
    els.urlInput.value = "";
    showToast(`Opened ${url}`);
  } catch (e) { showToast(e.message, 3200); }
});
els.btnInstallApk.addEventListener("click", async () => {
  const apkPath = els.apkInput.value.trim();
  if (!apkPath) return;
  try {
    showToast("Installing APK…", 4000);
    await interact("install_apk", { apkPath });
    els.apkInput.value = "";
    const res = await interact("list_apps");
    state.apps = res?.apps || state.apps;
    renderAppsList();
    showToast("APK installed");
  } catch (e) { showToast(e.message, 3800); }
});
els.appsFilterInput.addEventListener("input", renderAppsList);
els.btnRefreshApps.addEventListener("click", async () => {
  try {
    const res = await interact("list_apps");
    state.apps = res?.apps || [];
    renderAppsList();
    showToast(`Loaded ${state.apps.length} apps`);
  } catch (e) { showToast(e.message, 3000); }
});

// Logcat handlers (AGY Minimal)
els.btnLogRefresh.addEventListener("click", () => pullLogcat());
els.btnLogAppsRefresh.addEventListener("click", () => refreshLogApps({ silent: false }));
els.logFilter.addEventListener("input", () => renderLogcatList({ stickBottom: false }));
els.logFilter.addEventListener("keydown", (e) => {
  if (e.key === "Enter") pullLogcat();
  if (e.key === "Escape") {
    els.logFilter.value = "";
    renderLogcatList({ stickBottom: false });
  }
});
els.btnLogFilterClear.addEventListener("click", () => {
  els.logFilter.value = "";
  renderLogcatList({ stickBottom: false });
  els.logFilter.focus();
});
const LEVEL_RANK = { V: 0, D: 1, I: 2, W: 3, E: 4 };
els.logLevelPills.querySelectorAll(".lvl-chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    const targetLvl = chip.dataset.lvl;
    logState.quickLevel = targetLvl;
    syncLogLevelPills();

    if (targetLvl === "ALL") {
      // Switch back to an inclusive mode matching the lowest visible level
      const nextMode = ["E", "W", "I", "D", "V"].includes(logState.levelMode)
        ? (logState.levelMode === "V" ? "ALL" : logState.levelMode === "D" ? "D+" : "I+")
        : logState.levelMode;
      logState.levelMode = nextMode;
      selects.logLevel.setValue(nextMode);
      if (logState.fetchedExact) {
        pullLogcat();
      } else {
        renderLogcatList({ stickBottom: true });
      }
      return;
    }

    // Exact level chip clicked (E / W / I / D / V)
    logState.levelMode = targetLvl;
    selects.logLevel.setValue(targetLvl);
    const needRefetch =
      logState.fetchedExact ||
      (LEVEL_RANK[targetLvl] ?? 2) < (LEVEL_RANK[logState.fetchedMinLevel] ?? 2);
    if (needRefetch) {
      pullLogcat();
    } else {
      renderLogcatList({ stickBottom: true });
    }
  });
});
els.btnLogNoise.addEventListener("click", () => {
  logState.hideNoise = !logState.hideNoise;
  renderLogcatList({ stickBottom: true });
});
els.btnLogAuto.addEventListener("click", () => setLogAutoLive(!logState.autoLive));
els.btnLogWrap.addEventListener("click", () => {
  logState.wrap = !logState.wrap;
  els.btnLogWrap.classList.toggle("active", logState.wrap);
  els.logOutput.classList.toggle("wrap", logState.wrap);
});
els.btnLogCopy.addEventListener("click", async () => {
  const txt = logState.visibleEntries.map((e) => e.raw).join("\n");
  if (!txt) return;
  const ok = await copyTextToClipboard(txt);
  showToast(ok ? `Copied ${logState.visibleEntries.length} log lines` : "Failed to copy logs", ok ? 1800 : 2600);
});
els.btnLogClear.addEventListener("click", async () => {
  if (!state.activeDevice?.isRunning) return;
  await callServer("app_logs", { device: state.activeDevice.serial, clear: true }).catch(() => {});
  logState.entries = [];
  renderLogcatList({ stickBottom: false });
  showToast("Cleared device logcat buffer");
});
els.btnLogAttach.addEventListener("click", async () => {
  const txt = logState.visibleEntries.map((e) => e.raw).join("\n").trim();
  if (!txt) return;
  const caps = app.getHostCapabilities?.();
  const scope = logState.resolvedPackage ? ` · ${logState.resolvedPackage}` : "";
  const fullText = `Android Logcat (${state.activeDevice?.name || "Emulator"}${scope}, ${logState.visibleEntries.length} lines):\n\`\`\`\n${txt.slice(-16000)}\n\`\`\``;
  if (!caps?.updateModelContext) {
    const ok = await copyTextToClipboard(fullText);
    showToast(
      ok
        ? "Copied logs — open Android Emulator in chat side pane to attach directly"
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
          _meta: { "com.google.antigravity/ui": { label: "Android Logcat" } },
        },
      ],
    });
    showToast(`Attached ${logState.visibleEntries.length} log lines to chat`);
  } catch (e) {
    showToast(`Attach failed: ${e?.message || e}`, 3000);
  }
});

// Network Inspector handlers (AGY Minimal)
els.btnNetToggle.addEventListener("click", toggleNetworkCapture);
els.netSourceSeg.querySelectorAll(".net-src-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.src !== netState.source) switchNetworkSource(btn.dataset.src);
  });
});
els.netModeToggle.querySelectorAll(".net-mode-btn").forEach((btn) => {
  btn.addEventListener("click", () => setProxyCaptureMode(btn.dataset.mode));
});
const submitFocusInput = () => {
  const v = els.netFocusInput.value.trim();
  if (!v) return;
  els.netFocusInput.value = "";
  addFocusDomainPattern(v);
};
els.btnNetFocusAdd.addEventListener("click", submitFocusInput);
els.netFocusInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitFocusInput();
  }
});
els.btnNetCdpRefresh.addEventListener("click", () => refreshCdpTargets({ silent: false }));
els.btnNetDetailFocus.addEventListener("click", () => {
  const pat = netState.selectedDetail?.suggestedFocus || netState.selectedDetail?.host;
  if (pat) addFocusDomainPattern(pat);
});
els.btnNetMitm.addEventListener("click", async () => {
  const next = !netState.mitmEnabled;
  try {
    const res = await callServer("app_network", {
      device: state.activeDevice?.serial,
      action: "set_mitm",
      mitm: next,
    });
    applyNetworkStatus(res);
    showToast(next ? "HTTPS MITM decryption enabled" : "Tunnel-only mode enabled (no HTTPS decryption)");
  } catch (e) {
    showToast(e.message, 2800);
  }
});
els.btnNetCa.addEventListener("click", () => {
  netState.caBannerOpen = !netState.caBannerOpen;
  els.btnNetCa.classList.toggle("active", netState.caBannerOpen);
  els.netCaBanner.classList.toggle("hidden", !netState.caBannerOpen);
});
els.btnNetInstallCa.addEventListener("click", triggerInstallAndroidCa);
els.btnNetCopyXml.addEventListener("click", async () => {
  const xml =
    netState.networkSecurityConfigSnippet ||
    `<network-security-config>\n  <debug-overrides>\n    <trust-anchors>\n      <certificates src="user" />\n    </trust-anchors>\n  </debug-overrides>\n</network-security-config>`;
  const ok = await copyTextToClipboard(xml);
  showToast(ok ? "Copied network_security_config.xml snippet" : "Failed to copy XML snippet", ok ? 2000 : 2600);
});
els.btnNetClear.addEventListener("click", async () => {
  await callServer("app_network", {
    device: state.activeDevice?.serial,
    action: "clear",
    source: netState.source,
  }).catch(() => {});
  ++netState._detailReqSeq;
  netState._detailPromise = null;
  netState.entries = [];
  netState.visibleEntries = [];
  netState.selectedId = null;
  netState.selectedDetail = null;
  netState._lastRenderKey = "";
  renderNetworkList({ force: true });
  renderNetworkDetail();
  showToast("Cleared network capture");
});
els.btnNetAttach.addEventListener("click", async () => {
  const entry = netState.selectedId != null ? await getActiveNetworkDetail() : null;
  await attachNetworkToChat(entry);
});

// Instant 0ms client-side filter & sort handlers (immune to live-poll races)
els.netFilter.addEventListener("input", () => {
  renderNetworkList();
});
els.netFilter.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    els.netFilter.value = "";
    renderNetworkList();
  }
});
els.btnNetFilterClear.addEventListener("click", () => {
  els.netFilter.value = "";
  renderNetworkList();
  els.netFilter.focus();
});
els.btnNetRegex.addEventListener("click", () => {
  netState.regexMode = !netState.regexMode;
  renderNetworkList();
});
els.btnNetInvert.addEventListener("click", () => {
  netState.invertMode = !netState.invertMode;
  renderNetworkList();
});

els.netTypePills.querySelectorAll(".net-type-chip").forEach((chip) => {
  chip.addEventListener("click", (ev) => {
    const rt = chip.dataset.rtype;
    if (rt === "all") {
      netState.resourceTypes.clear();
    } else if (ev.metaKey || ev.ctrlKey) {
      if (netState.resourceTypes.has(rt)) netState.resourceTypes.delete(rt);
      else netState.resourceTypes.add(rt);
    } else if (netState.resourceTypes.size === 1 && netState.resourceTypes.has(rt)) {
      netState.resourceTypes.clear();
    } else {
      netState.resourceTypes = new Set([rt]);
    }
    renderNetworkList();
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
  netState.errorsOnly = !netState.errorsOnly;
  renderNetworkList();
});

els.btnNetNoise.addEventListener("click", () => {
  netState.hideNoise = !netState.hideNoise;
  renderNetworkList();
});

els.netDetail.querySelectorAll(".net-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    netState.detailTab = tab.dataset.ntab;
    renderNetworkDetail();
  });
});
els.btnNetDetailClose.addEventListener("click", () => {
  ++netState._detailReqSeq;
  netState._detailPromise = null;
  netState.selectedId = null;
  netState.selectedDetail = null;
  renderNetworkList();
  renderNetworkDetail();
});
els.btnNetDetailCurl.addEventListener("click", async () => {
  const entry = await getActiveNetworkDetail();
  if (!entry?.curl) {
    showToast("No cURL command available for this request", 2000);
    return;
  }
  const ok = await copyTextToClipboard(entry.curl);
  showToast(ok ? "Copied cURL command" : "Failed to copy cURL command", ok ? 1800 : 2800);
});
els.btnNetDetailBypass.addEventListener("click", () => {
  if (netState.selectedDetail?.host) bypassNetworkHost(netState.selectedDetail.host);
});
els.btnNetDetailAttach.addEventListener("click", async () => {
  const entry = await getActiveNetworkDetail();
  if (!entry) {
    showToast("Select a request first", 1800);
    return;
  }
  await attachNetworkToChat(entry);
});

// Bottom Composer Bar
async function sendComposerText(pressEnter = false) {
  const text = els.typeInput.value;
  if (!text && !pressEnter) return;
  els.typeInput.value = "";
  if (profilerCtrl?.isRecordingMacro?.()) {
    profilerCtrl.recordMacroStep({
      type: "type",
      ...(text ? { text } : { key: "enter" }),
      ...(text && pressEnter ? { pressEnter: true } : {}),
    });
  }
  if (text) {
    if (!wsSend({ type: "text", text })) {
      await interact("type", { text }).catch((e) => showToast(e.message, 2800));
    }
  }
  if (pressEnter) {
    if (!wsSend({ type: "key", keycode: 66 })) {
      await interact("key", { keycode: 66 }).catch(() => {});
    }
  }
}

els.btnSendText.addEventListener("click", () => sendComposerText(true));
els.typeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    sendComposerText(true);
  }
});
els.btnBackspace.addEventListener("click", () => {
  if (!wsSend({ type: "key", keycode: 67 })) interact("key", { keycode: 67 }).catch(() => {});
});
els.btnPasteClip.addEventListener("click", async () => {
  try {
    const txt = await navigator.clipboard.readText();
    if (!txt) return;
    if (!wsSend({ type: "text", text: txt })) {
      await interact("clipboard", { text: txt, payload: { paste: true } });
    }
    showToast("Pasted clipboard to Android");
  } catch {
    showToast("Clipboard read blocked; paste into input box instead", 2600);
    els.typeInput.focus();
  }
});

// ============================================================================
// MCP App SDK Initialization & Theming
// ============================================================================
function applyHostContext(ctx) {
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

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    applyState(result.structuredContent);
  }
};
app.onhostcontextchanged = (ctx) => applyHostContext(ctx);

const updateCtrl = createUpdateController({
  displayName: "Android Emulator",
  mountEl: els.updateSettingsMount,
  pillEl: els.updateNoticePill,
  tabDotEl: els.dockSettingsDot,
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

(async () => {
  await app.connect();
  applyHostContext(app.getHostContext());
  void updateCtrl.bootstrap();
  if (!state.activeDevice) {
    await refreshState();
  }
})();
