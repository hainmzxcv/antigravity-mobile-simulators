import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { AndroidManager, formatCompactUi } from "./android.mjs";
import { AndroidStreamServer } from "./stream_ws.mjs";
import { AndroidProfiler } from "./profiler.mjs";
import { AndroidDataInspector } from "./data_inspector.mjs";
import { AndroidLayoutInspector } from "./layout_inspector.mjs";
import { analyzePerfettoTrace } from "./perfetto_automation.mjs";
import { createPluginUpdateManager, normalizeUpdateChannel } from "./update_manager.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://android-emulator/app.html";
const APP_HTML_PATH =
  process.env.ANDROID_EMULATOR_APP_HTML || path.resolve(__dirname, "../ui/app.html");

function resolveDefaultDataDir() {
  if (process.env.MOBILE_SIM_DATA_DIR) {
    return path.resolve(process.env.MOBILE_SIM_DATA_DIR);
  }
  if (process.env.ORCA_PLUGIN_WORKER === "1") {
    return path.join(os.homedir(), ".orca-mobile-simulators", "android-emulator");
  }
  return path.resolve(__dirname, "../data");
}

let activeDataDir = resolveDefaultDataDir();
const getGpsPresetsPath = () => path.join(activeDataDir, "gps-presets.json");
const getSettingsPath = () => path.join(activeDataDir, "settings.json");
const DEFAULT_CAPTURE_DIR = path.join(os.homedir(), "Desktop");

const updateManager = createPluginUpdateManager({
  pluginId: "android-emulator",
  displayName: "Android Emulator",
  pluginRootDir: path.resolve(__dirname, ".."),
  getDataDir: () => activeDataDir,
  log: (msg) => process.stderr.write(`[android-emulator][updater] ${msg}\n`),
});

function resolveUserDir(rawPath, fallback = DEFAULT_CAPTURE_DIR) {
  let s = String(rawPath || "").trim();
  if (!s) return fallback;
  if (s === "~") return os.homedir();
  if (s.startsWith("~/") || s.startsWith("~\\")) {
    s = path.join(os.homedir(), s.slice(2));
  }
  const resolved = path.resolve(s);
  return resolved.length > 1 ? resolved.replace(/[\\/]+$/, "") : resolved;
}

function formatDisplayDir(absPath) {
  const home = os.homedir();
  if (absPath === home) return "~";
  if (absPath.startsWith(home + path.sep)) return `~${absPath.slice(home.length)}`;
  return absPath;
}

async function loadPluginSettings() {
  let saved = {};
  try {
    const raw = await fs.readFile(getSettingsPath(), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") saved = parsed;
  } catch {
    // default settings
  }
  const screenshotDir = resolveUserDir(saved.screenshotDir, DEFAULT_CAPTURE_DIR);
  const videoDir = resolveUserDir(saved.videoDir, DEFAULT_CAPTURE_DIR);
  const updateChannel = normalizeUpdateChannel(saved.updateChannel);
  const autoCheckUpdates = saved.autoCheckUpdates !== false;
  const dismissedUpdateVersion =
    typeof saved.dismissedUpdateVersion === "string" && saved.dismissedUpdateVersion.trim()
      ? saved.dismissedUpdateVersion.trim()
      : null;
  return {
    screenshotDir,
    videoDir,
    screenshotDirDisplay: formatDisplayDir(screenshotDir),
    videoDirDisplay: formatDisplayDir(videoDir),
    defaultDir: DEFAULT_CAPTURE_DIR,
    defaultDirDisplay: formatDisplayDir(DEFAULT_CAPTURE_DIR),
    updateChannel,
    autoCheckUpdates,
    dismissedUpdateVersion,
  };
}

async function savePluginSettings(patch = {}) {
  const current = await loadPluginSettings();
  const nextScreenshot =
    patch.screenshotDir !== undefined
      ? resolveUserDir(patch.screenshotDir, DEFAULT_CAPTURE_DIR)
      : current.screenshotDir;
  const nextVideo =
    patch.videoDir !== undefined ? resolveUserDir(patch.videoDir, DEFAULT_CAPTURE_DIR) : current.videoDir;
  const nextChannel =
    patch.updateChannel !== undefined ? normalizeUpdateChannel(patch.updateChannel) : current.updateChannel;
  const nextAutoCheck =
    patch.autoCheckUpdates !== undefined ? Boolean(patch.autoCheckUpdates) : current.autoCheckUpdates;
  const nextDismissed =
    patch.dismissedUpdateVersion !== undefined
      ? (typeof patch.dismissedUpdateVersion === "string" && patch.dismissedUpdateVersion.trim()
          ? patch.dismissedUpdateVersion.trim()
          : null)
      : current.dismissedUpdateVersion;

  for (const [label, dir] of [
    ["Screenshot folder", nextScreenshot],
    ["Video folder", nextVideo],
  ]) {
    try {
      const st = await fs.stat(dir);
      if (!st.isDirectory()) {
        throw new Error(`${label} path points to a file, not a folder: ${dir}`);
      }
    } catch (err) {
      if (err?.code !== "ENOENT") throw err;
    }
  }

  const settingsPath = getSettingsPath();
  await fs.mkdir(path.dirname(settingsPath), { recursive: true });
  await fs.writeFile(
    settingsPath,
    JSON.stringify(
      {
        screenshotDir: nextScreenshot,
        videoDir: nextVideo,
        updateChannel: nextChannel,
        autoCheckUpdates: nextAutoCheck,
        dismissedUpdateVersion: nextDismissed,
      },
      null,
      2
    ),
    "utf8"
  );
  return loadPluginSettings();
}

async function pickHostFolder({ prompt = "Choose save folder", defaultDir } = {}) {
  const def = resolveUserDir(defaultDir, DEFAULT_CAPTURE_DIR);
  let existingDef = "";
  try {
    const st = await fs.stat(def);
    if (st.isDirectory()) existingDef = def;
  } catch {
    // ignore
  }

  if (process.platform === "darwin") {
    const script = [
      "on run argv",
      "  set promptText to item 1 of argv",
      "  set defPath to item 2 of argv",
      '  if defPath is not "" then',
      "    try",
      "      return POSIX path of (choose folder with prompt promptText default location (POSIX file defPath))",
      "    on error errMsg number errNum",
      "      if errNum is -128 then error errMsg number errNum",
      "    end try",
      "  end if",
      "  return POSIX path of (choose folder with prompt promptText)",
      "end run",
    ].join("\n");
    try {
      const { stdout } = await execFileAsync("osascript", ["-e", script, prompt, existingDef], {
        timeout: 120_000,
      });
      const chosen = resolveUserDir(stdout.trim(), "");
      if (!chosen) return { ok: true, cancelled: true };
      return { ok: true, cancelled: false, path: chosen, displayPath: formatDisplayDir(chosen) };
    } catch (err) {
      const msg = `${err?.stderr || ""} ${err?.message || ""}`;
      if (/-128|User canceled|cancelled/i.test(msg)) {
        return { ok: true, cancelled: true };
      }
      throw new Error(`Folder picker failed: ${err?.message || err}`);
    }
  }

  if (process.platform === "linux") {
    try {
      const args = ["--file-selection", "--directory", `--title=${prompt}`];
      if (existingDef) args.push(`--filename=${existingDef}/`);
      const { stdout } = await execFileAsync("zenity", args, { timeout: 120_000 });
      const chosen = resolveUserDir(stdout.trim(), "");
      return chosen
        ? { ok: true, cancelled: false, path: chosen, displayPath: formatDisplayDir(chosen) }
        : { ok: true, cancelled: true };
    } catch {
      return { ok: true, cancelled: true, unsupported: true };
    }
  }

  return { ok: true, cancelled: true, unsupported: true };
}

async function openHostFolder(rawPath) {
  const dir = resolveUserDir(rawPath, DEFAULT_CAPTURE_DIR);
  await fs.mkdir(dir, { recursive: true });
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  await execFileAsync(cmd, [dir], { timeout: 10_000 });
  return { ok: true, path: dir };
}

async function loadGpsPresets() {
  try {
    const raw = await fs.readFile(getGpsPresetsPath(), "utf8");
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((p) => p && typeof p.name === "string" && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)))
      .map((p) => ({
        id: String(p.id || crypto.randomBytes(4).toString("hex")),
        name: String(p.name).trim().slice(0, 48),
        lat: Number(p.lat),
        lng: Number(p.lng),
        altitude: Number.isFinite(Number(p.altitude)) ? Number(p.altitude) : 15,
      }));
  } catch {
    return [];
  }
}

async function writeGpsPresets(list) {
  const presetsPath = getGpsPresetsPath();
  await fs.mkdir(path.dirname(presetsPath), { recursive: true });
  await fs.writeFile(presetsPath, JSON.stringify(list, null, 2), "utf8");
  return list;
}

async function saveGpsPreset(payload = {}) {
  const name = String(payload.name || "").trim().slice(0, 48);
  const lat = Number(payload.lat);
  const lng = Number(payload.lng);
  const altitude = Number.isFinite(Number(payload.altitude)) ? Number(payload.altitude) : 15;
  if (!name) throw new Error("Preset name is required.");
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new Error("Latitude must be between -90 and 90.");
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) throw new Error("Longitude must be between -180 and 180.");

  const list = await loadGpsPresets();
  const id = payload.id ? String(payload.id) : crypto.randomBytes(5).toString("hex");
  const existingIdx = list.findIndex((p) => p.id === id || p.name.toLowerCase() === name.toLowerCase());
  const item = {
    id: existingIdx >= 0 ? list[existingIdx].id : id,
    name,
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    altitude: Math.round(altitude),
  };
  if (existingIdx >= 0) list[existingIdx] = item;
  else list.unshift(item);
  await writeGpsPresets(list.slice(0, 32));
  return { item, gpsPresets: list.slice(0, 32) };
}

async function deleteGpsPreset(id) {
  const targetId = String(id || "");
  const list = await loadGpsPresets();
  const next = list.filter((p) => p.id !== targetId);
  await writeGpsPresets(next);
  return { gpsPresets: next };
}

const android = new AndroidManager();
const streamServer = new AndroidStreamServer(android);
android.streamServer = streamServer;
const profiler = new AndroidProfiler(android, activeDataDir);
const dataInspector = new AndroidDataInspector(android);
const layoutInspector = new AndroidLayoutInspector(android, {
  onEnriched: (evt) => {
    streamServer.broadcastEvent({
      type: "inspector_enriched",
      serial: evt.serial,
      enrichToken: evt.enrichToken,
      nativeSig: evt.nativeSig,
      source: evt.source,
      elementCount: evt.elementCount,
    });
  },
});
android.layoutInspector = layoutInspector;
const MAX_COMPONENT_SNAPSHOTS = 32;
const componentSnapshots = new Map();

function getComponentSnapshot(uriOrId) {
  const raw = String(uriOrId || "").trim();
  if (!raw) return null;
  if (componentSnapshots.has(raw)) return componentSnapshots.get(raw);
  const m = raw.match(/component\/([a-f0-9]+)\.(?:png|jpg|jpeg)$/i);
  if (m && componentSnapshots.has(m[1])) return componentSnapshots.get(m[1]);
  return null;
}

function saveComponentSnapshot({ base64, mimeType = "image/png", label = "Android Component" }) {
  const clean = String(base64 || "")
    .replace(/^data:image\/[a-z+]+;base64,/i, "")
    .trim();
  if (!clean) throw new Error("Empty component snapshot image data");
  const approxBytes = Math.floor((clean.length * 3) / 4);
  if (approxBytes > 2_500_000) throw new Error("Component snapshot exceeds 2.5 MB limit");

  const id = crypto.randomBytes(6).toString("hex");
  const uri = `android-emulator://component/${id}.png`;
  componentSnapshots.set(id, {
    id,
    uri,
    base64: clean,
    mimeType: mimeType === "image/jpeg" ? "image/jpeg" : "image/png",
    label: String(label || "Android Component").slice(0, 120),
    createdAt: Date.now(),
  });
  while (componentSnapshots.size > MAX_COMPONENT_SNAPSHOTS) {
    const oldestKey = componentSnapshots.keys().next().value;
    componentSnapshots.delete(oldestKey);
  }
  return componentSnapshots.get(id);
}

const server = new McpServer({
  name: "android-emulator",
  version: "1.2.0",
});

// Capture all registered tools (both server.registerTool and registerAppTool) so Orca's
// trusted-worker and Streamable HTTP MCP server reuse the exact same registry.
const registeredTools = new Map();
const _origRegisterTool = server.registerTool.bind(server);
server.registerTool = (name, config, handler) => {
  registeredTools.set(name, { config, handler });
  return _origRegisterTool(name, config, handler);
};

function getResourceMeta() {
  const conn = streamServer.getConnectionInfo();
  const uiMeta = { prefersBorder: false };
  if (conn) {
    uiMeta.csp = {
      connectDomains: [conn.wsOrigin, conn.wsOrigin.replace(/^ws:/, "http:")],
    };
  }
  return { ui: uiMeta };
}

function registerUiResource() {
  const meta = getResourceMeta();
  registerAppResource(
    server,
    "Android Emulator View",
    APP_URI,
    {
      description:
        "Live 60/120 FPS interactive Android Emulator & device viewer with Android Studio Extended Controls inside Antigravity",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: meta,
    },
    async () => {
      const html = await fs.readFile(APP_HTML_PATH, "utf8");
      const currentMeta = getResourceMeta();
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: currentMeta,
          },
        ],
      };
    }
  );
}

function registerComponentSnapshotResource(targetServer = server) {
  const template = new ResourceTemplate("android-emulator://component/{id}.png", {
    list: async () => ({
      resources: Array.from(componentSnapshots.values()).map((entry) => ({
        uri: entry.uri,
        name: `component-${entry.id}.png`,
        title: entry.label,
        description: `Cropped Android UI component snapshot: ${entry.label}`,
        mimeType: entry.mimeType,
      })),
    }),
  });

  targetServer.registerResource(
    "android-component-snapshot",
    template,
    {
      title: "Android UI Component Snapshot",
      description: "Cropped PNG screenshot of an inspected Android UI component attached to chat",
      mimeType: "image/png",
    },
    async (uri, variables) => {
      const id = String(variables?.id || "");
      const entry = componentSnapshots.get(id);
      if (!entry) {
        throw new Error(`Component snapshot '${id}' not found or expired.`);
      }
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: entry.mimeType,
            blob: entry.base64,
          },
        ],
      };
    }
  );
}

function jsonText(obj) {
  return JSON.stringify(obj, null, 2);
}

function errorResult(err) {
  return {
    isError: true,
    content: [{ type: "text", text: `Error: ${err?.message || String(err)}` }],
  };
}

async function buildUiState(requestedDevice) {
  const devices = await android.listDevices({ onlyRunning: false });
  const scrcpyReady = Boolean(await android.findScrcpyServer());

  let active = null;
  if (requestedDevice) {
    try {
      active = await android.resolveDevice(requestedDevice, { requireRunning: false });
    } catch {
      active = null;
    }
  }
  if (!active && android.activeId) {
    active = devices.find((d) => d.id === android.activeId) || null;
  }
  if (!active) {
    active =
      devices.find((d) => d.state === "Running") ||
      devices.find((d) => d.isRunning) ||
      devices[0] ||
      null;
  }

  let display = null;
  let apps = [];
  let extended = null;

  if (active && active.serial && active.isRunning) {
    android.activeId = active.id;
    try {
      display = await android.getDisplayInfo(active.serial);
    } catch {
      display = {
        width: active.chrome?.nativeWidth || 1080,
        height: active.chrome?.nativeHeight || 2400,
        density: active.chrome?.density || 420,
        scale: Number(((active.chrome?.density || 420) / 160).toFixed(2)),
        rotation: 0,
        orientation: "portrait",
      };
    }
    try {
      apps = await android.listApps(active.serial);
    } catch {
      apps = [];
    }
    try {
      extended = await android.getExtendedState(active.serial);
    } catch {
      extended = null;
    }
  } else if (active) {
    android.activeId = active.id;
    display = {
      width: active.chrome?.nativeWidth || 1080,
      height: active.chrome?.nativeHeight || 2400,
      density: active.chrome?.density || 420,
      scale: Number(((active.chrome?.density || 420) / 160).toFixed(2)),
      rotation: 0,
      orientation: "portrait",
    };
  }

  const conn = streamServer.getConnectionInfo();
  const gpsPresets = await loadGpsPresets();
  const settings = await loadPluginSettings();
  const network = android.getNetworkStatus(active?.serial || null);
  return {
    scrcpyReady,
    settings,
    stream: conn
      ? {
          wsOrigin: conn.wsOrigin,
          wsUrl:
            active && active.serial && active.isRunning
              ? `${conn.wsOrigin}/?serial=${encodeURIComponent(active.serial)}&fps=60&maxSize=1600`
              : null,
          mode: scrcpyReady ? "h264-ws" : "screencap",
        }
      : { wsOrigin: null, wsUrl: null, mode: "screencap" },
    devices,
    activeDevice: active,
    display,
    apps,
    extended,
    gpsPresets,
    network,
  };
}

// =============================================================================
// 1. Primary UI Entrypoint Tool: open_emulator (Side Pane + Global)
// =============================================================================
registerAppTool(
  server,
  "open_emulator",
  {
    title: "Android Emulator",
    description:
      "Open or focus the live interactive Android Emulator side pane inside Antigravity. Optionally boots an AVD (headless embedded by default) and launches a package or deep link URL. All arguments are optional.",
    inputSchema: {
      device: z
        .string()
        .optional()
        .describe("Optional device serial (e.g. 'emulator-5554') or AVD name (e.g. 'Pixel_8'). Defaults to active running device."),
      boot: z
        .boolean()
        .optional()
        .describe("If true and the target AVD is stopped, boot it automatically."),
      headless: z
        .boolean()
        .optional()
        .describe("When booting an AVD, run embedded without a separate QEMU window (default true)."),
      packageName: z
        .string()
        .optional()
        .describe("Optional Android package name to launch after opening."),
      url: z.string().optional().describe("Optional URL or deep link to open on the device."),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Android Emulator", hideFloatingComposer: true },
          { type: "global", title: "Android Emulator" },
        ],
      },
    },
  },
  async ({ device, boot, headless = true, packageName, url } = {}) => {
    try {
      let target = device || undefined;
      if (boot) {
        streamServer.broadcastEvent({ type: "booting", avd: device || "Android AVD" });
        try {
          const booted = await android.bootEmulator({ avd: device, headless, wait: true });
          if (booted?.serial) streamServer.stopForSerial(booted.serial, { notify: false, reason: "Fresh boot" });
          target = booted.serial || booted.id;
          streamServer.broadcastEvent({ type: "state_changed", reason: "booted", activeId: target });
        } catch (bootErr) {
          streamServer.broadcastEvent({ type: "state_changed", reason: "boot_failed" });
          throw bootErr;
        }
      }

      const uiState = await buildUiState(target);

      if (uiState.activeDevice?.serial && uiState.activeDevice.isRunning) {
        if (packageName) {
          await android.appControl(uiState.activeDevice.serial, { action: "launch", packageName });
        }
        if (url) {
          await android.appControl(uiState.activeDevice.serial, { action: "open_url", url });
        }
      }

      const dev = uiState.activeDevice;
      const summary = dev
        ? `Opened Android Emulator pane for ${dev.name} (${dev.runtime}, ${dev.state}${
            dev.serial ? `, ${dev.serial}` : ""
          })${
            uiState.display
              ? ` — screen ${uiState.display.width}x${uiState.display.height}px (${uiState.display.orientation})`
              : ""
          }.`
        : "Opened Android Emulator pane. No AVDs or connected Android devices were detected.";

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: uiState,
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

// =============================================================================
// 2. Agent-facing Tools (Device Lifecycle, Vision, Input, Extended Controls, Logs)
// =============================================================================
server.registerTool(
  "list_emulators",
  {
    title: "List Android Emulators & Devices",
    description:
      "List all running Android Emulators, connected physical Android devices, and available AVDs with API levels, resolutions, and states. Pass includeState=true for a multi-device runtime summary (screenOn, keyguardLocked, foregroundPackage, foregroundActivity) in one call.",
    inputSchema: {
      onlyRunning: z.boolean().optional().describe("If true, only return running/connected devices."),
      includeState: z
        .boolean()
        .optional()
        .describe("If true, also query screenOn, keyguardLocked, and foregroundActivity in parallel for every running device."),
    },
  },
  async ({ onlyRunning = false, includeState = false } = {}) => {
    try {
      const devices = await android.listDevices({ onlyRunning, includeState });
      return {
        content: [
          {
            type: "text",
            text: jsonText({ activeId: android.activeId, count: devices.length, devices }),
          },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "boot_emulator",
  {
    title: "Boot Android Emulator AVD",
    description:
      "Boot an Android Virtual Device (AVD) embedded headless (default) or windowed, and wait until Android finishes booting.",
    inputSchema: {
      avd: z
        .string()
        .optional()
        .describe("AVD name or display name (e.g. 'Pixel_8'). Defaults to first available Pixel/AVD."),
      headless: z
        .boolean()
        .optional()
        .describe("Run embedded with -no-window so it stays cleanly inside Antigravity (default true)."),
      coldBoot: z.boolean().optional().describe("Perform a fresh cold boot (-no-snapshot-load)."),
      wipeData: z.boolean().optional().describe("Wipe user data before booting (-wipe-data)."),
    },
  },
  async ({ avd, headless = true, coldBoot = false, wipeData = false } = {}) => {
    try {
      streamServer.broadcastEvent({ type: "booting", avd: avd || "Android AVD" });
      const booted = await android.bootEmulator({ avd, headless, coldBoot, wipeData, wait: true });
      if (booted?.serial) streamServer.stopForSerial(booted.serial, { notify: false, reason: "Fresh boot" });
      streamServer.broadcastEvent({ type: "state_changed", reason: "booted", activeId: booted?.serial || booted?.id });
      return { content: [{ type: "text", text: jsonText(booted) }] };
    } catch (err) {
      streamServer.broadcastEvent({ type: "state_changed", reason: "boot_failed" });
      return errorResult(err);
    }
  }
);

server.registerTool(
  "shutdown_emulator",
  {
    title: "Shutdown Android Emulator",
    description: "Stop a running Android Emulator by serial, AVD name, or 'all'.",
    inputSchema: {
      device: z.string().optional().describe("Emulator serial, AVD name, or 'all'. Defaults to active emulator."),
    },
  },
  async ({ device } = {}) => {
    try {
      const markedStopping = [];
      if (device && device.toLowerCase() === "all") {
        for (const s of [...streamServer.streams.keys()]) {
          android.stoppingSerials.add(s);
          markedStopping.push(s);
          streamServer.stopForSerial(s, { notify: true, reason: "Emulator stopped" });
        }
      } else {
        const target = await android.resolveDevice(device, { requireRunning: false }).catch(() => null);
        if (target?.serial) {
          android.stoppingSerials.add(target.serial);
          markedStopping.push(target.serial);
          streamServer.stopForSerial(target.serial, { notify: true, reason: "Emulator stopped" });
        }
      }
      let res;
      try {
        res = await android.shutdownEmulator(device);
      } finally {
        for (const s of markedStopping) android.stoppingSerials.delete(s);
      }
      streamServer.broadcastEvent({ type: "state_changed", reason: "shutdown", serial: res?.serial || null });
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "screenshot",
  {
    title: "Android Screenshot",
    description:
      "Capture a live screenshot from the active Android Emulator or device and return it inline with display dimensions and runtime state (screenOn, keyguardLocked, foregroundPackage, foregroundActivity). Defaults to JPEG scaled to maxWidth=640 (quality=70) so captures fit inline without disk offload; pass savePath to also save full-resolution capture.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      format: z.enum(["png", "jpeg"]).optional().describe("Image format (default 'jpeg' for compact inline payloads)."),
      maxWidth: z
        .number()
        .int()
        .min(0)
        .max(2400)
        .optional()
        .describe("Max longest-edge pixels for inline image (default 640; pass 0 for full native resolution)."),
      quality: z
        .number()
        .int()
        .min(10)
        .max(100)
        .optional()
        .describe("JPEG quality 10–100 (default 70)."),
      savePath: z.string().optional().describe("Optional absolute file path to also save full-resolution capture."),
    },
  },
  async ({ device, format = "jpeg", maxWidth = 640, quality = 70, savePath } = {}) => {
    try {
      const target = await android.resolveDevice(device);
      const shot = await android.captureScreenshot(target.serial, {
        format,
        maxWidth,
        quality,
        savePath,
        includeState: true,
      });
      return {
        content: [
          { type: "image", data: shot.base64, mimeType: shot.mimeType },
          {
            type: "text",
            text: jsonText({
              device: target.name,
              serial: target.serial,
              width: shot.display.width,
              height: shot.display.height,
              density: shot.display.density,
              orientation: shot.display.orientation,
              rotation: shot.display.rotation,
              byteLength: shot.byteLength,
              ...(shot.runtimeState
                ? {
                    screenOn: shot.runtimeState.screenOn,
                    keyguardLocked: shot.runtimeState.keyguardLocked,
                    wakefulness: shot.runtimeState.wakefulness,
                    foregroundPackage: shot.runtimeState.foregroundPackage,
                    foregroundActivity: shot.runtimeState.foregroundActivity,
                  }
                : {}),
              savedPath: shot.savedPath,
            }),
          },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "describe_ui",
  {
    title: "Inspect Android UI Hierarchy",
    description:
      "Inspect the Android UI hierarchy (Native + live WebView CDP DOM for hybrid apps) to discover views, HTML elements, resource-ids, text, content-desc, EditText hint/placeholder, states, and exact pixel coordinates. In 'compact' mode (default), prunes empty wrappers & false booleans and outputs a concise 1-line-per-node tree (<6 KB inline) by default.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      mode: z
        .enum(["compact", "full", "point", "raw"])
        .optional()
        .describe("'compact' (default): meaningful views; 'full': all nodes; 'point': deepest view at (x,y); 'raw': XML."),
      format: z
        .enum(["tree", "json"])
        .optional()
        .describe("Output format for mode='compact': 'tree' (default, 1 concise line per node) or 'json' (minimal JSON omitting false booleans)."),
      interactiveOnly: z
        .boolean()
        .optional()
        .describe("If true (in compact mode), only return clickable/editable/scrollable/checkable/focused elements."),
      query: z
        .string()
        .optional()
        .describe("Filter compact elements by regex/substring across id, text, desc, hint, role, and className."),
      maxNodes: z
        .number()
        .int()
        .min(10)
        .max(500)
        .optional()
        .describe("Max elements to return in compact mode (default 150)."),
      x: z.number().optional().describe("Pixel X coordinate (for mode='point')."),
      y: z.number().optional().describe("Pixel Y coordinate (for mode='point')."),
      fast: z
        .boolean()
        .optional()
        .describe("If true, returns instant hybrid dumpsys + WebView CDP hierarchy (~50ms) without blocking on uiautomator."),
    },
  },
  async ({
    device,
    mode = "compact",
    format,
    interactiveOnly = false,
    query,
    maxNodes = 150,
    x,
    y,
    fast = false,
  } = {}) => {
    try {
      const target = await android.resolveDevice(device);
      const inspectMode = mode === "compact" ? "full" : mode;
      const [res, runtimeState] = await Promise.all([
        layoutInspector.inspect(target.serial, {
          mode: inspectMode,
          strategy: fast ? "hybrid" : "full_wait",
          x,
          y,
        }),
        android.getDeviceRuntimeState(target.serial).catch(() => null),
      ]);

      if (mode === "compact") {
        const text = formatCompactUi(res, {
          deviceName: target.name,
          serial: target.serial,
          format: format || "tree",
          interactiveOnly,
          query,
          maxNodes,
          runtimeState,
        });
        return { content: [{ type: "text", text }] };
      }

      return {
        content: [
          {
            type: "text",
            text: jsonText({
              device: target.name,
              serial: target.serial,
              ...(runtimeState ? { runtimeState } : {}),
              ...res,
            }),
          },
        ],
      };
    } catch (err) {
      const target = await android.resolveDevice(device).catch(() => null);
      const st = target?.serial ? await android.getDeviceRuntimeState(target.serial).catch(() => null) : null;
      if (st) {
        return errorResult(
          new Error(
            `${err?.message || err} [screenOn=${st.screenOn}, keyguardLocked=${st.keyguardLocked}, foreground=${st.foregroundActivity || st.foregroundPackage || "unknown"}]`
          )
        );
      }
      return errorResult(err);
    }
  }
);

server.registerTool(
  "tap",
  {
    title: "Tap Android Screen",
    description:
      "Tap the Android screen by pixel coordinates (x, y) or by selector (id, text, desc, hint). Selector matching strictly prefers exact matches first (case-sensitive then case-insensitive), checks EditText hint/placeholder as fallback for text, and only falls back to substring when exact is not true. Returns full matched node details (id, text, desc, hint, bounds), matchCount, ambiguity candidates, and overlay occlusion warnings.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      x: z.number().optional().describe("Pixel X coordinate."),
      y: z.number().optional().describe("Pixel Y coordinate."),
      id: z.string().optional().describe("Android resource-id (full or short ID after ':id/'). Exact match preferred."),
      text: z.string().optional().describe("Visible text selector (exact preferred; falls back to EditText hint/placeholder if no text matches)."),
      desc: z.string().optional().describe("Accessibility content-desc selector (exact preferred)."),
      hint: z.string().optional().describe("Explicit EditText hint / WebView placeholder selector."),
      exact: z.boolean().optional().describe("If true, disable substring fallback and require an exact match."),
      index: z.number().int().min(0).optional().describe("0-based match index when multiple elements match (matchCount > 1)."),
      strict: z.boolean().optional().describe("If true, fail with candidates instead of tapping index 0 when matchCount > 1."),
      count: z.number().int().min(1).max(5).optional().describe("Tap count (e.g. 2 for double-tap)."),
      hold: z.number().min(0).max(5).optional().describe("Long-press duration in seconds."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.tap(target.serial, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "swipe",
  {
    title: "Swipe / Scroll Android Screen",
    description:
      "Perform a swipe or gesture between pixel coordinates (startX, startY) -> (endX, endY), or use a gesture preset ('up', 'down', 'left', 'right', 'back-edge', 'home-bar', 'notifications').",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      gesture: z
        .enum(["up", "down", "left", "right", "back-edge", "home-bar", "notifications"])
        .optional()
        .describe("High-level gesture preset."),
      startX: z.number().optional().describe("Start pixel X."),
      startY: z.number().optional().describe("Start pixel Y."),
      endX: z.number().optional().describe("End pixel X."),
      endY: z.number().optional().describe("End pixel Y."),
      duration: z.number().min(0.05).max(4).optional().describe("Duration in seconds (default 0.25)."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.swipe(target.serial, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "type_text",
  {
    title: "Type Text / Android Key",
    description:
      "Type text into the focused Android input and/or send an Android key name or keycode. By default (method='auto'), multi-character and Unicode strings use deterministic IME-bypass clipboard paste (scrcpy control channel / cmd clipboard) so Vietnamese Telex/VNI IMEs never corrupt ASCII or Unicode text.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      text: z.string().optional().describe("Text to input."),
      method: z
        .enum(["auto", "paste", "keys"])
        .optional()
        .describe("Input method: 'auto' (default, deterministic paste for multi-char/Unicode to bypass Telex/VNI IME), 'paste' (strict clipboard paste), or 'keys' (raw ASCII key events)."),
      key: z
        .string()
        .optional()
        .describe("Key name: enter, backspace, tab, escape, space, up, down, left, right, search, back, home."),
      keycode: z.number().int().min(0).max(400).optional().describe("Raw Android KEYCODE_* integer."),
      clearFirst: z.boolean().optional().describe("Select all and delete before typing."),
      pressEnter: z.boolean().optional().describe("Press Enter after typing."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.typeText(target.serial, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "press_button",
  {
    title: "Android Hardware Button / Rotate",
    description:
      "Press an Android hardware/navigation button (back, home, recents, power, wake, sleep, unlock, volume-up, volume-down, mute, camera, menu, notifications, quick-settings, collapse) or rotate device orientation. Prefer 'wake'/'unlock' over 'power' to wake screen idempotently without toggling it off.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      button: z
        .enum([
          "back",
          "home",
          "recents",
          "power",
          "wake",
          "sleep",
          "unlock",
          "volume-up",
          "volume-down",
          "mute",
          "camera",
          "menu",
          "notifications",
          "quick-settings",
          "collapse",
        ])
        .optional()
        .describe("Hardware or navigation button to press."),
      longPress: z.boolean().optional().describe("Long-press the button (e.g. power menu)."),
      rotate: z
        .enum(["left", "right", "portrait", "landscape"])
        .optional()
        .describe("Rotate screen orientation."),
    },
  },
  async ({ device, button, longPress = false, rotate } = {}) => {
    try {
      const target = await android.resolveDevice(device);
      const activeStream = streamServer.streams.get(target.serial);
      if (rotate) {
        const res = await android.rotate(target.serial, rotate);
        if (activeStream && res?.display) {
          activeStream.broadcastJson({
            type: "meta",
            serial: target.serial,
            display: res.display,
            videoWidth: activeStream.videoWidth,
            videoHeight: activeStream.videoHeight,
            fps: activeStream.fps,
          });
        }
        return { content: [{ type: "text", text: jsonText({ device: target.name, ...res }) }] };
      }
      if (button) {
        const b = String(button).toLowerCase();
        if (b === "notifications" || b === "quick-settings") {
          const res = await android.toggleNotificationShade(target.serial, {
            quickSettings: b === "quick-settings",
            stream: activeStream,
          });
          return { content: [{ type: "text", text: jsonText({ device: target.name, ...res }) }] };
        }
        if (
          activeStream &&
          !longPress &&
          !["wake", "sleep", "unlock"].includes(b) &&
          activeStream.sendHardwareButton(button)
        ) {
          return {
            content: [{ type: "text", text: jsonText({ ok: true, device: target.name, button, nativeScrcpy: true }) }],
          };
        }
        const res = await android.pressButton(target.serial, { button, longPress });
        return { content: [{ type: "text", text: jsonText({ device: target.name, ...res }) }] };
      }
      throw new Error("Specify either button or rotate.");
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_control",
  {
    title: "Manage Android Apps",
    description:
      "List installed packages, install an APK, uninstall, launch an app/activity, force-stop (sets STOPPED state), kill (am kill background process while preserving notifications & FCM wakeability), top_activity (fast foreground package/activity + screen state), clear app data, open a deep link URL, or grant/revoke runtime permissions.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      action: z.enum([
        "list",
        "install",
        "uninstall",
        "launch",
        "force-stop",
        "kill",
        "top_activity",
        "clear-data",
        "open_url",
        "grant-permission",
        "revoke-permission",
      ]),
      packageName: z.string().optional().describe("Android package name (e.g. 'com.android.chrome')."),
      activity: z.string().optional().describe("Optional activity class for launch."),
      apkPath: z.string().optional().describe("Path to .apk file for install."),
      url: z.string().optional().describe("URL or deep link for open_url."),
      permission: z.string().optional().describe("Android permission (e.g. 'android.permission.CAMERA')."),
      includeSystem: z.boolean().optional().describe("Include all system packages when action='list'."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.appControl(target.serial, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, serial: target.serial, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "device_settings",
  {
    title: "Android Studio Extended Controls",
    description:
      "Control Android Studio Extended Controls & device power state: dark/light theme, GPS location, battery level & charging, cellular/network speed & airplane mode, incoming phone call, simulated SMS, fingerprint touch, AVD snapshots, Show Layout Bounds, Demo status bar, clipboard, animation scale, idempotent wake, and stayAwake (svc power stayon).",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      appearance: z.enum(["dark", "light"]).optional().describe("Set Android Dark/Light mode."),
      location: z
        .object({
          lat: z.number(),
          lng: z.number(),
          altitude: z.number().optional(),
          speed: z.number().optional(),
        })
        .optional()
        .describe("Simulate GPS coordinates."),
      battery: z
        .object({
          level: z.number().min(0).max(100).optional(),
          status: z.enum(["charging", "discharging", "not-charging", "full", "unknown"]).optional(),
          ac: z.boolean().optional(),
        })
        .optional()
        .describe("Simulate battery charge level and AC/charging state."),
      network: z
        .object({
          speed: z.enum(["full", "lte", "hsdpa", "umts", "edge", "gprs", "gsm"]).optional(),
          delay: z.enum(["none", "umts", "edge", "gprs"]).optional(),
          signal: z.number().int().min(0).max(4).optional(),
          data: z.enum(["home", "roaming", "searching", "denied", "off", "unregistered"]).optional(),
          voice: z.enum(["home", "roaming", "searching", "denied", "off", "unregistered"]).optional(),
          airplane: z.boolean().optional(),
        })
        .optional()
        .describe("Simulate cellular speed, latency, signal bars, or airplane mode."),
      phone: z
        .object({
          action: z.enum(["call", "accept", "cancel", "hold"]),
          number: z.string(),
        })
        .optional()
        .describe("Simulate an incoming phone call or call state change."),
      sms: z
        .object({
          number: z.string(),
          message: z.string(),
        })
        .optional()
        .describe("Send a simulated SMS message to the emulator."),
      fingerprint: z
        .object({
          fingerId: z.number().int().min(1).max(10).optional(),
        })
        .optional()
        .describe("Touch the simulated fingerprint sensor (fingerId 1-10)."),
      snapshot: z
        .object({
          action: z.enum(["list", "save", "load", "delete"]),
          name: z.string().optional(),
        })
        .optional()
        .describe("List, save, load, or delete AVD snapshots."),
      layoutBounds: z.boolean().optional().describe("Toggle Android 'Show Layout Bounds' developer overlay."),
      demoStatusBar: z.enum(["demo", "clear"]).optional().describe("Clean 12:00 / 100% status bar for screenshots."),
      animationScale: z.number().min(0).max(5).optional().describe("Set system animation scale (0 disables animations)."),
      clipboardText: z.string().optional().describe("Set Android clipboard text."),
      wake: z.boolean().optional().describe("Idempotently wake the screen and dismiss keyguard without toggling screen off."),
      stayAwake: z
        .union([z.boolean(), z.enum(["usb", "ac", "wireless", "true", "false"])])
        .optional()
        .describe("Keep screen awake while plugged in via `svc power stayon` (true='usb', false='false', or explicit mode)."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.deviceSettings(target.serial, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, serial: target.serial, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "read_logs",
  {
    title: "Read Android Logcat",
    description:
      "Read Android logcat from any buffer (main, events, system, crash, radio, all). Filters across the FULL buffer first (by packageName via UID/PID tracking, tag, excludeTag, level/exactLevel, regex/literal grep, excludeGrep, sinceSeconds/since) before taking the last `lines` matches — preventing false negatives on high-volume OEM ROMs. Returns scan/match/truncation and PID metadata.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      buffer: z
        .enum(["main", "events", "system", "crash", "radio", "all"])
        .optional()
        .describe("Logcat ring buffer (default 'main'; use 'events' for notification_enqueue/wm_finish_activity, 'crash' for native/Java crashes, 'all' for all buffers)."),
      packageName: z
        .string()
        .optional()
        .describe("Filter by app UID (captures logs across PID restarts/crashes/FCM wakeups) or '__foreground__' for the active app. On 'events' buffer, filters lines referencing this package."),
      tag: z.string().optional().describe("Filter by exact Logcat tag(s), comma-separated (case-insensitive)."),
      excludeTag: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .describe("Exclude noisy tag(s) (e.g. ['Reanimated', 'InputMethodManager'] or comma-separated string)."),
      level: z.enum(["V", "D", "I", "W", "E", "F"]).optional().describe("Minimum log priority (default 'I' on main, 'V' on other buffers)."),
      exactLevel: z.boolean().optional().describe("If true, return ONLY entries matching 'level' instead of >= 'level'."),
      grep: z
        .string()
        .optional()
        .describe("Case-insensitive regex filter by default (e.g. 'FCM|firebase'); set regex=false for literal substring."),
      excludeGrep: z
        .string()
        .optional()
        .describe("Case-insensitive regex (or literal when regex=false) to exclude matching lines."),
      regex: z
        .boolean()
        .optional()
        .describe("Force regex (true, strict validation) or literal substring (false) for grep/excludeGrep. Defaults to smart regex."),
      sinceSeconds: z
        .number()
        .min(1)
        .max(86400)
        .optional()
        .describe("Only include logs from the last N seconds (relative to device clock)."),
      since: z
        .string()
        .optional()
        .describe("Only include logs at or after timestamp ('MM-DD HH:MM:SS.mmm' or 'HH:MM:SS')."),
      lines: z.number().int().min(1).max(1000).optional().describe("Max matched lines returned from the tail (default 120)."),
      clear: z.boolean().optional().describe("Clear the selected logcat buffer instead of reading."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.readLogs(target.serial, { ...args, lines: args.lines ?? 120 });
      if (res.cleared) {
        return { content: [{ type: "text", text: `Cleared logcat buffer '${res.buffer}' on ${target.name}.` }] };
      }
      const metaParts = [
        `buffer=${res.buffer}`,
        `matched=${res.totalMatched}/${res.totalScanned}`,
        `returned=${res.lineCount}`,
        res.truncated ? "truncated=true" : null,
        res.resolvedPackage ? `pkg=${res.resolvedPackage}` : null,
        res.resolvedUid ? `uid=${res.resolvedUid}` : null,
        res.matchedPids?.length ? `matchedPids=${res.matchedPids.join(",")}` : null,
        res.pidChanged ? "pidChanged=true" : null,
        res.appNotRunning ? "appNotRunning=true" : null,
      ].filter(Boolean);
      const noteLine = res.note ? `\nNote: ${res.note}` : "";
      return {
        content: [
          {
            type: "text",
            text: `Logcat for ${target.name} [${metaParts.join(", ")}]:${noteLine}\n\n${res.logs || "(no matching logs)"}`,
          },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "inspect_system",
  {
    title: "Inspect Android System State (Allowlisted dumpsys)",
    description:
      "Inspect structured Android system service diagnostics via allowlisted `dumpsys` commands (notification --noredact, systemui / SystemUIService buffers, activity, window, package, jobscheduler, alarm, connectivity, power, battery, input_method, deviceidle, usagestats) with block-preserving package filtering and regex/context grep.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      service: z
        .enum([
          "notification",
          "systemui",
          "activity",
          "window",
          "package",
          "jobscheduler",
          "alarm",
          "connectivity",
          "power",
          "battery",
          "input_method",
          "deviceidle",
          "usagestats",
        ])
        .describe("Android system service to inspect."),
      section: z
        .string()
        .optional()
        .describe("Optional section/sub-argument (e.g. 'buffers'/'bubbles'/'notifications' for systemui; 'bubbles'/'channels'/'records' for notification; 'activities'/'top'/'services'/'processes'/'service' for activity; 'displays'/'windows'/'policy' for window)."),
      component: z
        .string()
        .optional()
        .describe("Service component (pkg/cls) when service='activity' and section='service'."),
      noredact: z
        .boolean()
        .optional()
        .describe("For service='notification', pass --noredact to show full NotificationRecord metadata (default true)."),
      packageName: z
        .string()
        .optional()
        .describe("Filter output to blocks referencing this package (preserves indented NotificationRecord/Bubble fields; passed directly to `dumpsys package <pkg>`)."),
      grep: z.string().optional().describe("Case-insensitive regex filter (or literal with regex=false)."),
      regex: z.boolean().optional().describe("Force regex (true) or literal substring (false) for grep."),
      contextLines: z
        .number()
        .int()
        .min(0)
        .max(20)
        .optional()
        .describe("Include N lines before and after each grep match (default 0)."),
      maxLines: z.number().int().min(10).max(800).optional().describe("Max lines returned (default 200)."),
      tail: z.boolean().optional().describe("If true, return the last maxLines instead of the first maxLines."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.inspectSystem(target.serial, args);
      return {
        content: [
          {
            type: "text",
            text: jsonText({ device: target.name, serial: target.serial, ...res }),
          },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "wait_for_ui",
  {
    title: "Wait for Android UI Element",
    description:
      "Server-side polling until a UI element matching (id, text, desc, or hint) becomes 'present' (default) or 'gone', avoiding multi-turn screenshot/describe_ui loops during E2E flows.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      id: z.string().optional().describe("Resource-id (full or short ID)."),
      text: z.string().optional().describe("Visible text selector (falls back to EditText hint)."),
      desc: z.string().optional().describe("Accessibility content-desc selector."),
      hint: z.string().optional().describe("EditText hint / placeholder selector."),
      exact: z.boolean().optional().describe("Require exact match (disable substring fallback)."),
      state: z.enum(["present", "gone"]).optional().describe("Condition to wait for (default 'present')."),
      timeoutMs: z.number().int().min(500).max(60000).optional().describe("Timeout in milliseconds (default 10000)."),
      intervalMs: z.number().int().min(150).max(5000).optional().describe("Polling interval in milliseconds (default 500)."),
      fast: z.boolean().optional().describe("Use fast hybrid dumpsys+CDP strategy per poll tick (default false)."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.waitForUi(target.serial, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, serial: target.serial, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "wait_for_log",
  {
    title: "Wait for Android Logcat Match",
    description:
      "Server-side polling on any logcat buffer (main, events, system, crash, radio, all) until a log line matching grep/tag arrives within timeoutMs. Ideal for waiting on FCM push delivery, notification_enqueue, or activity transitions across devices.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      buffer: z
        .enum(["main", "events", "system", "crash", "radio", "all"])
        .optional()
        .describe("Logcat ring buffer (default 'main')."),
      packageName: z.string().optional().describe("Optional package filter (UID on main/system/crash, text on events)."),
      tag: z.string().optional().describe("Optional exact tag filter (comma-separated)."),
      level: z.enum(["V", "D", "I", "W", "E", "F"]).optional().describe("Minimum log priority (default 'V')."),
      exactLevel: z.boolean().optional().describe("Match only exact priority level."),
      grep: z.string().optional().describe("Regex filter by default (or literal with regex=false)."),
      regex: z.boolean().optional().describe("Force regex (true) or literal substring (false)."),
      excludeTag: z.union([z.string(), z.array(z.string())]).optional().describe("Exclude noisy tags."),
      excludeGrep: z.string().optional().describe("Exclude matching lines."),
      sinceSeconds: z
        .number()
        .min(1)
        .max(86400)
        .optional()
        .describe("Look back N seconds instead of only logs after wait starts."),
      fromNow: z
        .boolean()
        .optional()
        .describe("If true (default when sinceSeconds is omitted), only match logs emitted after wait_for_log begins."),
      timeoutMs: z.number().int().min(500).max(60000).optional().describe("Timeout in milliseconds (default 10000)."),
      intervalMs: z.number().int().min(200).max(5000).optional().describe("Polling interval in milliseconds (default 500)."),
      maxMatches: z.number().int().min(1).max(100).optional().describe("Max matched lines to return (default 20)."),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.waitForLog(target.serial, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, serial: target.serial, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "read_network",
  {
    title: "Android Network Inspector (App CDP & Focus Proxy)",
    description:
      "Inspect Android app HTTP/HTTPS traffic using either: (1) source='cdp' — Direct App CDP for React Native/Expo (Metro :8081) and Android WebView (0 proxy, 0 Root CA, 0 network_security_config.xml, 100% isolated to one app), or (2) source='proxy' — Local MITM Proxy with Focus Domains allowlist (only decrypts & records your app's API domains while silently passing all other apps untouched).",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      action: z
        .enum([
          "status",
          "start",
          "stop",
          "list",
          "detail",
          "clear",
          "install_ca",
          "bypass_host",
          "unbypass_host",
          "set_mitm",
          "set_source",
          "set_focus",
          "add_focus",
          "remove_focus",
          "set_capture_mode",
          "list_cdp_targets",
        ])
        .optional()
        .describe("Action to perform (default 'list')."),
      source: z
        .enum(["proxy", "cdp"])
        .optional()
        .describe("Capture source: 'proxy' (MITM Proxy with Focus Domains) or 'cdp' (Direct React Native/Expo & WebView CDP — no CA needed)."),
      captureMode: z
        .enum(["focus", "all"])
        .optional()
        .describe("Proxy scope mode: 'focus' (only capture focusDomains; silently passthrough all other apps) or 'all' (discover mode)."),
      focusDomains: z
        .array(z.string())
        .optional()
        .describe("Allowlist of domain patterns (e.g. ['*.myapp.com', '192.168.1.*']) for Focus mode."),
      pattern: z.string().optional().describe("Single domain pattern for action='add_focus' or 'remove_focus'."),
      switchToFocus: z.boolean().optional().describe("When action='add_focus', automatically switch captureMode to 'focus' (default true)."),
      targetId: z.string().optional().describe("CDP target ID or appId substring for action='start' with source='cdp'."),
      wsUrl: z.string().optional().describe("Explicit CDP webSocketDebuggerUrl override for source='cdp'."),
      metroPorts: z.array(z.number().int()).optional().describe("Custom Metro ports to probe (default [8081, 8082, 19000, 19001])."),
      id: z.number().int().optional().describe("Entry ID when action='detail'."),
      host: z.string().optional().describe("Host filter (action='list') or domain for bypass/focus actions."),
      method: z.string().optional().describe("HTTP method filter (e.g. 'GET', 'POST') when action='list'."),
      statusClass: z
        .enum(["ALL", "2xx", "3xx", "4xx", "5xx", "ERR"])
        .optional()
        .describe("Status class filter when action='list'."),
      resourceType: z
        .string()
        .optional()
        .describe("Resource type filter when action='list' (comma-separated: fetch,doc,css,js,font,img,media,manifest,ws,wasm,other)."),
      grep: z.string().optional().describe("Substring filter on URL/host/status/error when action='list'."),
      hideNoise: z.boolean().optional().describe("Hide Android/Google/Metro background noise when action='list'."),
      limit: z.number().int().min(1).max(500).optional().describe("Max entries returned when action='list' (default 80)."),
      mitm: z.boolean().optional().describe("Enable HTTPS MITM decryption in proxy mode (default true); false uses Tunnel mode."),
    },
  },
  async (args = {}) => {
    try {
      const action = args.action || "list";
      const effectiveSource = args.source || android.networkSource;
      let serial = null;
      if (action === "install_ca" || (action === "start" && effectiveSource !== "cdp")) {
        const target = await android.resolveDevice(args.device);
        serial = target.serial;
      } else if (action !== "detail") {
        const target = await android.resolveDevice(args.device, { requireRunning: false }).catch(() => null);
        serial = target?.serial || null;
      }
      const res = await android.networkAction(serial, {
        ...args,
        action,
        limit: args.limit ?? 80,
      });
      if (
        [
          "start",
          "stop",
          "clear",
          "set_mitm",
          "bypass_host",
          "unbypass_host",
          "install_ca",
          "set_source",
          "set_focus",
          "add_focus",
          "remove_focus",
          "set_capture_mode",
        ].includes(action)
      ) {
        streamServer.broadcastEvent({ type: "network_changed", status: android.getNetworkStatus(serial) });
      }
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

async function runProfilerAction(args = {}) {
  const action = args.action || "snapshot";
  switch (action) {
    case "stop":
      return profiler.stop();
    case "clear":
      return profiler.clear();
    case "poll":
    case "status":
      return profiler.poll({ sinceSeq: Number(args.sinceSeq) || 0 });
    case "cpu_trace_stop":
      return await profiler.stopCpuTrace();
    case "system_trace_stop":
      return await profiler.stopSystemTrace();
    case "open_trace":
      return await profiler.openCaptureExternally(args.filePath, { reveal: Boolean(args.reveal) });
    case "delete_capture":
      return profiler.deleteCapture(args.id);
    case "copy_clipboard":
      return await android.networkAction(null, { action: "copy_clipboard", text: args.text });
    case "auto_list":
      await profiler.automation.ensureLoaded();
      return { ok: true, ...profiler.automation.getPollState() };
    case "auto_save_scenario":
      return await profiler.automation.saveScenario(args.scenario);
    case "auto_delete_scenario":
      return await profiler.automation.deleteScenario(args.scenarioId || args.id);
    case "auto_cancel":
      return await profiler.automation.cancelRun();
    case "auto_analyze":
      return await analyzePerfettoTrace(args.filePath, {
        packageName: args.packageName || "",
        budgets: args.budgets || {},
      });
    case "auto_compare":
      await profiler.automation.ensureLoaded();
      return {
        ok: true,
        diff: profiler.automation.compareRuns(args.baselineId, args.candidateId),
      };
    case "auto_set_baseline":
      return await profiler.automation.setBaseline(args.scenarioId, args.runId || args.id);
    case "auto_delete_run":
      return await profiler.automation.deleteRun(args.runId || args.id);
    case "auto_trigger_config":
      return await profiler.automation.updateAutoTrigger(args.autoTrigger || {});
    default:
      break;
  }

  const target = await android.resolveDevice(args.device);
  const serial = target.serial;

  switch (action) {
    case "auto_run": {
      const runOpts = {
        scenarioId: args.scenarioId,
        scenario: args.scenario,
        packageName: args.packageName,
        iterations: args.iterations,
        warmup: Boolean(args.warmup),
        budgets: args.budgets,
        label: args.label,
        compareToBaseline: args.compareToBaseline !== false,
      };
      if (args.background) {
        await profiler.automation.ensureLoaded();
        if (profiler.automation.activeRun) {
          throw new Error(`Automation run "${profiler.automation.activeRun.scenarioName}" is already running.`);
        }
        profiler.automation.runScenario(serial, runOpts).catch((err) => {
          profiler.events.push({
            ts: Date.now(),
            kind: "error",
            code: "perfetto_auto_err",
            label: `Automation failed: ${err?.message || String(err)}`.slice(0, 96),
          });
        });
        await new Promise((r) => setTimeout(r, 80));
        return { ok: true, started: true, automation: profiler.automation.getPollState() };
      }
      return await profiler.automation.runScenario(serial, runOpts);
    }
    case "hardware":
      return { device: target.name, serial, hardware: await profiler.getHardwareInfo(serial) };
    case "processes":
      return { device: target.name, serial, processes: await profiler.listProcesses(serial) };
    case "start":
      return await profiler.start(serial, {
        packageName: args.packageName,
        intervalMs: args.intervalMs,
      });
    case "cpu_trace_start":
      return await profiler.startCpuTrace(serial, {
        packageName: args.packageName,
        engine: args.engine || "simpleperf",
        durationSec: args.durationSec || 6,
      });
    case "memory_snapshot":
      return await profiler.takeMemorySnapshot(serial, {
        packageName: args.packageName,
        includeHeap: args.includeHeap !== false,
      });
    case "force_gc":
      return await profiler.forceGc(serial, args.packageName);
    case "system_trace_start":
      return await profiler.startSystemTrace(serial, {
        packageName: args.packageName,
        preset: args.preset || "ui_jank",
        durationSec: args.durationSec || 8,
      });
    case "snapshot": {
      const wasRunning = profiler.running && profiler.serial === serial;
      if (!wasRunning) {
        await profiler.start(serial, { packageName: args.packageName || "__foreground__", intervalMs: 1000 });
        await new Promise((r) => setTimeout(r, 1300));
      }
      const data = profiler.poll({ sinceSeq: 0 });
      const latest = data.samples[data.samples.length - 1] || null;
      return {
        device: target.name,
        serial,
        hardware: data.hardware,
        resolvedPackage: data.resolvedPackage,
        resolvedPid: data.resolvedPid,
        latestSample: latest,
        anomalies: data.anomalies,
        recentCaptures: data.captures.slice(0, 5),
        sampleCount: data.samples.length,
      };
    }
    default:
      throw new Error(`Unknown profiler action: ${action}`);
  }
}

server.registerTool(
  "read_profiler",
  {
    title: "Android Hardware Monitor & Deep Profiler",
    description:
      "Inspect real-time Android hardware & app performance (CPU total/per-core/MHz, Memory PSS/Java/Native/Graphics/Views/Activities, Frame FPS/Jank/P50-P99, GPU busy %, Battery current/power mW, Thermal zones, Network & Disk I/O, React Native JS/Hermes thread spotlight) and run deep recordings (Simpleperf/ART CPU Flame Graph, HPROF Heap Dump & Leak Detection, Perfetto .perfetto-trace). Works on both Android Emulators and physical USB/Wi-Fi devices.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name."),
      action: z
        .enum([
          "snapshot",
          "start",
          "stop",
          "poll",
          "status",
          "clear",
          "hardware",
          "processes",
          "cpu_trace_start",
          "cpu_trace_stop",
          "memory_snapshot",
          "force_gc",
          "system_trace_start",
          "system_trace_stop",
          "open_trace",
          "delete_capture",
        ])
        .optional()
        .describe("Profiler action (default 'snapshot' returns full live hardware + app metrics + anomalies)."),
      packageName: z
        .string()
        .optional()
        .describe("Target package name, '__foreground__' (auto active app), or '__system__'."),
      intervalMs: z.number().int().min(500).max(5000).optional().describe("Live telemetry interval in ms (default 1000)."),
      sinceSeq: z.number().int().optional().describe("Return samples after sequence number when action='poll'."),
      engine: z.enum(["simpleperf", "art"]).optional().describe("CPU trace engine (default 'simpleperf')."),
      preset: z.enum(["ui_jank", "startup", "full", "memory"]).optional().describe("Perfetto trace preset (default 'ui_jank')."),
      durationSec: z.number().int().min(2).max(60).optional().describe("Recording duration in seconds."),
      includeHeap: z.boolean().optional().describe("Include HPROF heap dump & leak suspects in memory_snapshot (default true)."),
      filePath: z.string().optional().describe("Capture file path for action='open_trace'."),
      reveal: z.boolean().optional().describe("Reveal file in Finder instead of opening."),
      id: z.string().optional().describe("Capture ID for action='delete_capture'."),
    },
  },
  async (args = {}) => {
    try {
      const res = await runProfilerAction(args);
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "perfetto_automation",
  {
    title: "Android Perfetto Automation & SQL Analyzer",
    description:
      "Run repeatable automated Perfetto benchmark scenarios (built-in Cold Startup TTID, Scroll Jank Stress, Tab Churn, Full System Soak, saved user flows, or ad-hoc JSON steps), auto-analyze .perfetto-trace files via PerfettoSQL TraceProcessor (startup phases, FrameTimeline jank/P50-P99, worst janky frames correlated to Main/Render/RN JS slices, sync Binder IPC, ART lock contention, GC, CPU scheduling starvation, RSS memory, performance budgets), pin Baselines & run Before/After regression diffs, and configure live Anomaly Auto-Trigger.",
    inputSchema: {
      device: z.string().optional().describe("Device serial or AVD name (defaults to active device)."),
      action: z
        .enum([
          "list_scenarios",
          "save_scenario",
          "delete_scenario",
          "run",
          "cancel",
          "analyze_trace",
          "list_runs",
          "get_run",
          "compare",
          "set_baseline",
          "delete_run",
          "auto_trigger",
        ])
        .describe("Automation action to perform."),
      scenarioId: z
        .string()
        .optional()
        .describe("Built-in or custom scenario ID (e.g. 'cold_startup', 'scroll_jank', 'tab_nav_churn', 'full_system_soak')."),
      scenario: z
        .record(z.string(), z.any())
        .optional()
        .describe("Inline or saved Scenario Schema v1 JSON ({ name, tracePreset, defaultIterations, preSteps, steps, budgets })."),
      packageName: z.string().optional().describe("Target Android package name (defaults to foreground app)."),
      iterations: z.number().int().min(1).max(10).optional().describe("Number of benchmark iterations (median/P90 aggregated)."),
      warmup: z.boolean().optional().describe("Run one untraced warmup pass before measured iterations."),
      budgets: z
        .record(z.string(), z.number())
        .optional()
        .describe("Performance budgets override ({ maxStartupMs, maxP95Ms, maxJankPct, maxMainStallMs, maxRnJsStallMs, maxBinderMainMs, maxPeakRssMB })."),
      label: z.string().optional().describe("Optional human label for this run (e.g. 'Before fix' / 'After memoization')."),
      compareToBaseline: z.boolean().optional().describe("Automatically compare against the scenario's pinned baseline (default true)."),
      filePath: z.string().optional().describe("Absolute path to a .perfetto-trace file for action='analyze_trace'."),
      runId: z.string().optional().describe("Automation run ID for get_run, set_baseline, or delete_run."),
      baselineId: z.string().optional().describe("Baseline run ID for action='compare'."),
      candidateId: z.string().optional().describe("Candidate run ID for action='compare'."),
      autoTrigger: z
        .object({
          enabled: z.boolean().optional(),
          jankPctThreshold: z.number().optional(),
          p95MsThreshold: z.number().optional(),
          rnJsPctThreshold: z.number().optional(),
          durationSec: z.number().optional(),
          cooldownSec: z.number().optional(),
        })
        .optional()
        .describe("Auto-trigger Flight Recorder configuration for action='auto_trigger'."),
      limit: z.number().int().min(1).max(50).optional().describe("Max runs returned by action='list_runs'."),
    },
  },
  async (args = {}) => {
    try {
      await profiler.automation.ensureLoaded();
      const action = args.action;
      let res;
      switch (action) {
        case "list_scenarios":
          res = {
            scenarios: profiler.automation.listScenarios(),
            baselines: { ...profiler.automation.baselines },
            autoTrigger: { ...profiler.automation.autoTrigger },
          };
          break;
        case "save_scenario":
          res = await profiler.automation.saveScenario(args.scenario);
          break;
        case "delete_scenario":
          res = await profiler.automation.deleteScenario(args.scenarioId);
          break;
        case "cancel":
          res = await profiler.automation.cancelRun();
          break;
        case "analyze_trace":
          res = await analyzePerfettoTrace(args.filePath, {
            packageName: args.packageName || "",
            budgets: args.budgets || {},
          });
          break;
        case "list_runs":
          res = {
            runs: profiler.automation.listRuns({ scenarioId: args.scenarioId, limit: args.limit || 20 }),
            baselines: { ...profiler.automation.baselines },
          };
          break;
        case "get_run": {
          const run = profiler.automation.getRun(args.runId);
          if (!run) throw new Error(`Run "${args.runId}" not found.`);
          res = { run };
          break;
        }
        case "compare":
          res = { diff: profiler.automation.compareRuns(args.baselineId, args.candidateId) };
          break;
        case "set_baseline":
          res = await profiler.automation.setBaseline(args.scenarioId, args.runId);
          break;
        case "delete_run":
          res = await profiler.automation.deleteRun(args.runId);
          break;
        case "auto_trigger":
          res = args.autoTrigger
            ? await profiler.automation.updateAutoTrigger(args.autoTrigger)
            : { autoTrigger: { ...profiler.automation.autoTrigger } };
          break;
        case "run": {
          const target = await android.resolveDevice(args.device);
          res = await profiler.automation.runScenario(target.serial, {
            scenarioId: args.scenarioId,
            scenario: args.scenario,
            packageName: args.packageName,
            iterations: args.iterations,
            warmup: Boolean(args.warmup),
            budgets: args.budgets,
            label: args.label,
            compareToBaseline: args.compareToBaseline !== false,
          });
          break;
        }
        default:
          throw new Error(`Unknown perfetto_automation action: ${action}`);
      }
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "inspect_sqlite",
  {
    title: "Zero-Code Android SQLite Inspector",
    description:
      "Inspect, browse, query, edit, and export SQLite databases inside the foreground or specified Android app with zero SDK/code setup (auto-detects databases/, Expo SQLite, Room, WatermelonDB, RKStorage, WebView DBs via run-as or root; WAL-safe).",
    inputSchema: {
      device: z.string().optional().describe("Emulator serial or AVD name (optional; defaults to active running device)."),
      packageName: z.string().optional().describe("Target Android package name (omit or 'auto' for foreground app)."),
      action: z
        .enum([
          "discover",
          "inspect",
          "structure",
          "browse",
          "query",
          "update_row",
          "insert_row",
          "delete_row",
          "drop_entity",
          "drop_all",
          "export",
        ])
        .optional()
        .describe("SQLite action (default 'discover' lists all SQLite databases in the app sandbox)."),
      databaseId: z.string().optional().describe("Database ID (sandbox relative path from discover, e.g. 'databases/app.db')."),
      schema: z.string().optional().describe("SQLite schema name (default 'main')."),
      entity: z.string().optional().describe("Table or view name."),
      sql: z.string().optional().describe("SQL query or multi-statement script for action='query'."),
      readOnly: z.boolean().optional().describe("Force read-only query execution (default false)."),
      params: z.array(z.any()).optional().describe("Optional positional parameters for single-statement query."),
      limit: z.number().int().min(1).max(20000).optional(),
      offset: z.number().int().min(0).optional(),
      sortColumn: z.string().optional(),
      sortDirection: z.enum(["asc", "desc"]).optional(),
      whereClause: z.string().optional(),
      search: z.string().optional(),
      rowKey: z.record(z.string(), z.any()).optional().describe("Primary key map or { '__sqlite-hidden-rowid__': id } for update_row/delete_row."),
      changes: z.any().optional().describe("Column updates map or array of { column, value, kind } for update_row."),
      values: z.any().optional().describe("Column values map or array for insert_row."),
      disableForeignKeys: z.boolean().optional(),
      format: z.enum(["json", "csv"]).optional().describe("Export format for action='export'."),
      forceRefresh: z.boolean().optional(),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const act = args.action || "discover";
      const mapped = act === "discover" ? "discover" : `sqlite_${act}`;
      const res = await dataInspector.handleAction(target.serial, { ...args, action: mapped });
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "inspect_storage",
  {
    title: "Zero-Code Android Key-Value Storage Inspector",
    description:
      "Inspect, search, edit, unlock, and export/import (Rozenite Snapshot V1) key-value storage inside the foreground or specified Android app with zero SDK/code setup (AsyncStorage RKStorage, MMKV binary + optional AES key unlock, SharedPreferences XML, Jetpack Preferences DataStore .preferences_pb, and SecureStore metadata).",
    inputSchema: {
      device: z.string().optional().describe("Emulator serial or AVD name (optional; defaults to active running device)."),
      packageName: z.string().optional().describe("Target Android package name (omit or 'auto' for foreground app)."),
      action: z
        .enum([
          "discover",
          "list",
          "get",
          "set",
          "delete",
          "clear",
          "unlock",
          "lock",
          "export_snapshot",
          "import_snapshot",
        ])
        .optional()
        .describe("Storage action (default 'discover' lists all detected key-value storages)."),
      storageId: z.string().optional().describe("Storage ID from discover (e.g. 'async-storage:databases/RKStorage')."),
      key: z.string().optional().describe("Entry key for get/set/delete."),
      type: z.enum(["string", "number", "boolean", "buffer"]).optional().describe("Entry value type for set."),
      value: z.any().optional().describe("Entry value for set."),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      query: z.string().optional().describe("Filter string for list."),
      typeFilter: z.string().optional(),
      sortBy: z.enum(["key-asc", "key-desc", "size-desc", "type-asc"]).optional(),
      encryptionKey: z.string().optional().describe("Dev AES encryptionKey for unlocking encrypted MMKV files in memory."),
      snapshot: z.any().optional().describe("Rozenite StorageSnapshotV1 JSON object or string for import_snapshot."),
      mode: z.enum(["merge", "replace"]).optional().describe("Import mode (default 'merge')."),
      forceRefresh: z.boolean().optional(),
    },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const act = args.action || "discover";
      const mapped = act === "discover" ? "discover" : `storage_${act}`;
      const res = await dataInspector.handleAction(target.serial, { ...args, action: mapped });
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);
// =============================================================================
registerAppTool(
  server,
  "app_state",
  {
    title: "Get Emulator UI State",
    description: "App-only: fetch current Android devices/AVDs, active display, apps, extended state, and WS stream URL.",
    inputSchema: {
      device: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ device } = {}) => {
    try {
      const uiState = await buildUiState(device);
      return { content: [{ type: "text", text: "ok" }], structuredContent: uiState };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_frame",
  {
    title: "Capture Fallback Frame",
    description: "App-only: capture a single JPEG screenshot frame when WebSocket H.264 stream is unavailable.",
    inputSchema: {
      device: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ device } = {}) => {
    try {
      const target = await android.resolveDevice(device);
      const shot = await android.captureScreenshot(target.serial, { format: "jpeg", maxWidth: 720 });
      return {
        content: [{ type: "text", text: "frame" }],
        structuredContent: {
          dataUrl: `data:${shot.mimeType};base64,${shot.base64}`,
          display: shot.display,
        },
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_interact",
  {
    title: "Emulator UI Action",
    description: "App-only: dispatch UI actions (boot, cold_boot, wipe_boot, shutdown, tap, swipe, type, key, button, rotate, apps, screenshot, record, extended controls).",
    inputSchema: {
      device: z.string().optional(),
      action: z.enum([
        "boot",
        "cold_boot",
        "wipe_boot",
        "boot_windowed",
        "shutdown",
        "tap",
        "swipe",
        "type",
        "key",
        "button",
        "rotate",
        "appearance",
        "demo_status_bar",
        "layout_bounds",
        "animation_scale",
        "location",
        "battery",
        "network",
        "phone",
        "sms",
        "fingerprint",
        "snapshot",
        "clipboard",
        "launch_app",
        "force_stop_app",
        "clear_app_data",
        "install_apk",
        "open_url",
        "list_apps",
        "list_log_apps",
        "save_screenshot",
        "toggle_record",
        "save_gps_preset",
        "delete_gps_preset",
        "get_settings",
        "save_settings",
        "pick_folder",
        "open_folder",
        "get_update_info",
        "check_update",
        "install_update",
        "get_update_status",
      ]),
      x: z.number().optional(),
      y: z.number().optional(),
      startX: z.number().optional(),
      startY: z.number().optional(),
      endX: z.number().optional(),
      endY: z.number().optional(),
      duration: z.number().optional(),
      count: z.number().optional(),
      hold: z.number().optional(),
      text: z.string().optional(),
      key: z.string().optional(),
      keycode: z.number().optional(),
      button: z.string().optional(),
      longPress: z.boolean().optional(),
      direction: z.string().optional(),
      mode: z.string().optional(),
      packageName: z.string().optional(),
      apkPath: z.string().optional(),
      url: z.string().optional(),
      payload: z.record(z.string(), z.any()).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args = {}) => {
    try {
      const { action } = args;
      if (action === "boot" || action === "cold_boot" || action === "wipe_boot" || action === "boot_windowed") {
        // Clear any stale stream if cold-booting or wiping a running emulator
        if (action === "cold_boot" || action === "wipe_boot") {
          const prev = await android.resolveDevice(args.device, { requireRunning: false }).catch(() => null);
          if (prev?.serial) streamServer.stopForSerial(prev.serial, { notify: false, reason: "Rebooting AVD" });
        }
        streamServer.broadcastEvent({ type: "booting", avd: args.device || "Android AVD" });
        try {
          const booted = await android.bootEmulator({
            avd: args.device,
            headless: action !== "boot_windowed",
            coldBoot: action === "cold_boot",
            wipeData: action === "wipe_boot",
            wait: true,
          });
          // Ensure no stale ScrcpyH264Stream from a previous session blocks first keyframe
          if (booted?.serial) streamServer.stopForSerial(booted.serial, { notify: false, reason: "Fresh boot" });
          const uiState = await buildUiState(booted.serial || booted.id);
          streamServer.broadcastEvent({
            type: "state_changed",
            reason: "booted",
            activeId: booted.serial || booted.id,
          });
          return { content: [{ type: "text", text: "booted" }], structuredContent: { ok: true, state: uiState } };
        } catch (err) {
          streamServer.broadcastEvent({ type: "state_changed", reason: "boot_failed" });
          throw err;
        }
      }

      if (action === "shutdown") {
        const target = await android.resolveDevice(args.device, { requireRunning: false }).catch(() => null);
        if (target?.serial) {
          android.stoppingSerials.add(target.serial);
          streamServer.stopForSerial(target.serial, { notify: true, reason: "AVD stopped" });
        }
        try {
          await android.shutdownEmulator(args.device);
        } finally {
          if (target?.serial) android.stoppingSerials.delete(target.serial);
        }
        const uiState = await buildUiState();
        streamServer.broadcastEvent({
          type: "state_changed",
          reason: "shutdown",
          activeId: uiState.activeDevice?.id || null,
        });
        return { content: [{ type: "text", text: "stopped" }], structuredContent: { ok: true, state: uiState } };
      }

      if (action === "save_gps_preset") {
        const saved = await saveGpsPreset(args.payload || {});
        streamServer.broadcastEvent({ type: "gps_presets_changed", gpsPresets: saved.gpsPresets });
        return { content: [{ type: "text", text: "saved" }], structuredContent: { ok: true, ...saved } };
      }

      if (action === "delete_gps_preset") {
        const res = await deleteGpsPreset(args.payload?.id);
        streamServer.broadcastEvent({ type: "gps_presets_changed", gpsPresets: res.gpsPresets });
        return { content: [{ type: "text", text: "deleted" }], structuredContent: { ok: true, ...res } };
      }

      if (action === "get_settings") {
        const settings = await loadPluginSettings();
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, settings } };
      }

      if (action === "save_settings") {
        const settings = await savePluginSettings(args.payload || {});
        streamServer.broadcastEvent({ type: "settings_changed", settings });
        return { content: [{ type: "text", text: "saved" }], structuredContent: { ok: true, settings } };
      }

      if (action === "pick_folder") {
        const picked = await pickHostFolder(args.payload || {});
        return { content: [{ type: "text", text: "ok" }], structuredContent: picked };
      }

      if (action === "open_folder") {
        const opened = await openHostFolder(args.payload?.path);
        return { content: [{ type: "text", text: "ok" }], structuredContent: opened };
      }

      if (action === "get_update_info") {
        const [settings, installStatus] = await Promise.all([
          loadPluginSettings(),
          updateManager.getInstallStatus(),
        ]);
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            ok: true,
            info: updateManager.getInfo(),
            installStatus,
            settings,
          },
        };
      }

      if (action === "check_update") {
        const settings = await loadPluginSettings();
        const channel = normalizeUpdateChannel(args.payload?.channel ?? settings.updateChannel);
        const force = Boolean(args.payload?.force);
        const [update, installStatus] = await Promise.all([
          updateManager.checkForUpdates({ channel, force }),
          updateManager.getInstallStatus(),
        ]);
        return {
          content: [{ type: "text", text: update.status }],
          structuredContent: { ok: true, update, installStatus },
        };
      }

      if (action === "install_update") {
        const settings = await loadPluginSettings();
        const channel = normalizeUpdateChannel(args.payload?.channel ?? settings.updateChannel);
        const installStatus = await updateManager.startUpdate({ channel });
        return {
          content: [{ type: "text", text: installStatus.status }],
          structuredContent: { ok: true, installStatus },
        };
      }

      if (action === "get_update_status") {
        const installStatus = await updateManager.getInstallStatus();
        return {
          content: [{ type: "text", text: installStatus.status }],
          structuredContent: { ok: true, installStatus },
        };
      }

      const target = await android.resolveDevice(args.device);
      const serial = target.serial;
      const activeStream = streamServer.streams.get(serial);
      let result = { ok: true };

      switch (action) {
        case "tap":
          result = await android.tap(serial, args);
          break;
        case "swipe":
          result = await android.swipe(serial, args);
          break;
        case "type":
          if (activeStream && activeStream.sendText(args.text || "")) {
            result = { ok: true, nativeScrcpy: true };
          } else {
            result = await android.typeText(serial, { text: args.text });
          }
          break;
        case "key":
          result = await android.typeText(serial, { key: args.key, keycode: args.keycode });
          break;
        case "button": {
          const btnLower = String(args.button || "").toLowerCase();
          if (
            btnLower === "notifications" ||
            btnLower === "notification-shade" ||
            btnLower === "toggle-notifications" ||
            btnLower === "quick-settings" ||
            btnLower === "settings-panel" ||
            btnLower === "toggle-quick-settings"
          ) {
            const quickSettings =
              btnLower === "quick-settings" ||
              btnLower === "settings-panel" ||
              btnLower === "toggle-quick-settings";
            result = await android.toggleNotificationShade(serial, { quickSettings, stream: activeStream });
          } else if (activeStream && !args.longPress && activeStream.sendHardwareButton(args.button)) {
            result = { ok: true, button: args.button, nativeScrcpy: true };
          } else {
            result = await android.pressButton(serial, { button: args.button, longPress: Boolean(args.longPress) });
          }
          break;
        }
        case "rotate":
          result = await android.rotate(serial, args.direction || "left");
          if (activeStream && result?.display) {
            activeStream.broadcastJson({
              type: "meta",
              serial,
              display: result.display,
              videoWidth: activeStream.videoWidth,
              videoHeight: activeStream.videoHeight,
              fps: activeStream.fps,
            });
          }
          break;
        case "appearance":
          result = await android.deviceSettings(serial, { appearance: args.mode === "dark" ? "dark" : "light" });
          streamServer.broadcastEvent({ type: "state_changed", reason: "appearance" });
          break;
        case "demo_status_bar":
          result = await android.deviceSettings(serial, { demoStatusBar: args.mode === "clear" ? "clear" : "demo" });
          break;
        case "layout_bounds":
          result = await android.deviceSettings(serial, { layoutBounds: Boolean(args.payload?.enabled) });
          streamServer.broadcastEvent({ type: "state_changed", reason: "layout_bounds" });
          break;
        case "animation_scale":
          result = await android.deviceSettings(serial, { animationScale: Number(args.payload?.scale ?? 1) });
          streamServer.broadcastEvent({ type: "state_changed", reason: "animation_scale" });
          break;
        case "location":
          result = await android.deviceSettings(serial, { location: args.payload });
          break;
        case "battery":
          result = await android.deviceSettings(serial, { battery: args.payload });
          break;
        case "network":
          result = await android.deviceSettings(serial, { network: args.payload });
          break;
        case "phone":
          result = await android.deviceSettings(serial, { phone: args.payload });
          break;
        case "sms":
          result = await android.deviceSettings(serial, { sms: args.payload });
          break;
        case "fingerprint":
          result = await android.deviceSettings(serial, { fingerprint: args.payload || { fingerId: 1 } });
          break;
        case "snapshot":
          result = await android.deviceSettings(serial, { snapshot: args.payload });
          result.extended = await android.getExtendedState(serial);
          break;
        case "clipboard":
          if (activeStream) activeStream.setClipboard(String(args.text || ""), Boolean(args.payload?.paste));
          result = await android.deviceSettings(serial, { clipboardText: String(args.text || "") });
          break;
        case "launch_app":
          result = await android.appControl(serial, { action: "launch", packageName: args.packageName });
          break;
        case "force_stop_app":
          result = await android.appControl(serial, { action: "force-stop", packageName: args.packageName });
          break;
        case "clear_app_data":
          result = await android.appControl(serial, { action: "clear-data", packageName: args.packageName });
          break;
        case "install_apk":
          result = await android.appControl(serial, { action: "install", apkPath: args.apkPath });
          break;
        case "open_url":
          result = await android.appControl(serial, { action: "open_url", url: args.url });
          break;
        case "list_apps":
          result = await android.appControl(serial, { action: "list" });
          break;
        case "list_log_apps":
          result = await android.getLogApps(serial);
          break;
        case "save_screenshot": {
          const settings = await loadPluginSettings();
          await fs.mkdir(settings.screenshotDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
          const savePath = path.join(settings.screenshotDir, `Android-${target.name.replace(/\s+/g, "-")}-${stamp}.png`);
          const shot = await android.captureScreenshot(serial, { format: "png", savePath, maxWidth: 0 });
          result = { ok: true, savedPath: shot.savedPath };
          break;
        }
        case "toggle_record": {
          const settings = await loadPluginSettings();
          result = await android.toggleRecording(serial, { outputDir: settings.videoDir });
          streamServer.broadcastEvent({ type: "state_changed", reason: "recording" });
          break;
        }
        default:
          throw new Error(`Unsupported app_interact action: ${action}`);
      }

      return { content: [{ type: "text", text: "ok" }], structuredContent: result };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_inspect",
  {
    title: "Inspect UI Elements",
    description: "App-only: fast hybrid Native + WebView CDP view hierarchy inspection and live WebView CSS tweaks.",
    inputSchema: {
      device: z.string().optional(),
      action: z.enum(["inspect", "web_get_styles", "web_apply_css"]).optional(),
      strategy: z.enum(["hybrid", "cached_enriched", "full_wait"]).optional(),
      targetId: z.string().optional(),
      domRef: z.number().optional(),
      styles: z.record(z.string(), z.string()).optional(),
      reset: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ device, action = "inspect", strategy = "hybrid", targetId, domRef, styles, reset } = {}) => {
    try {
      const target = await android.resolveDevice(device);
      let res;
      if (action === "web_get_styles") {
        res = await layoutInspector.getWebViewStyles(target.serial, { targetId, domRef });
      } else if (action === "web_apply_css") {
        res = await layoutInspector.applyWebViewCss(target.serial, { targetId, domRef, styles, reset });
      } else {
        res = await layoutInspector.inspect(target.serial, { mode: "full", strategy });
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_logs",
  {
    title: "Read Live Logcat",
    description: "App-only: read filtered logcat lines for the side pane Logcat drawer.",
    inputSchema: {
      device: z.string().optional(),
      buffer: z.enum(["main", "events", "system", "crash", "radio", "all"]).optional(),
      packageName: z.string().optional(),
      tag: z.string().optional(),
      excludeTag: z.union([z.string(), z.array(z.string())]).optional(),
      level: z.enum(["V", "D", "I", "W", "E", "F"]).optional(),
      exactLevel: z.boolean().optional(),
      grep: z.string().optional(),
      excludeGrep: z.string().optional(),
      regex: z.boolean().optional(),
      sinceSeconds: z.number().optional(),
      lines: z.number().optional(),
      clear: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args = {}) => {
    try {
      const target = await android.resolveDevice(args.device);
      const res = await android.readLogs(target.serial, args);
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_network",
  {
    title: "Network Inspector UI Control",
    description:
      "App-only: control Focus-aware MITM proxy and Direct App CDP inspector for the side pane Network drawer.",
    inputSchema: {
      device: z.string().optional(),
      action: z
        .enum([
          "status",
          "start",
          "stop",
          "list",
          "detail",
          "clear",
          "install_ca",
          "bypass_host",
          "unbypass_host",
          "set_mitm",
          "set_source",
          "set_focus",
          "add_focus",
          "remove_focus",
          "set_capture_mode",
          "list_cdp_targets",
          "copy_clipboard",
        ])
        .optional(),
      text: z.string().optional(),
      source: z.enum(["proxy", "cdp"]).optional(),
      captureMode: z.enum(["focus", "all"]).optional(),
      focusDomains: z.array(z.string()).optional(),
      pattern: z.string().optional(),
      switchToFocus: z.boolean().optional(),
      targetId: z.string().optional(),
      wsUrl: z.string().optional(),
      metroPorts: z.array(z.number()).optional(),
      id: z.number().optional(),
      host: z.string().optional(),
      method: z.string().optional(),
      statusClass: z.string().optional(),
      resourceType: z.string().optional(),
      grep: z.string().optional(),
      hideNoise: z.boolean().optional(),
      limit: z.number().optional(),
      mitm: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args = {}) => {
    try {
      const action = args.action || "list";
      if (action === "copy_clipboard") {
        const res = await android.networkAction(null, { action, text: args.text });
        return { content: [{ type: "text", text: "ok" }], structuredContent: res };
      }
      const effectiveSource = args.source || android.networkSource;
      let serial = null;
      if (action === "install_ca" || (action === "start" && effectiveSource !== "cdp")) {
        const target = await android.resolveDevice(args.device);
        serial = target.serial;
      } else if (action !== "detail") {
        const target = await android.resolveDevice(args.device, { requireRunning: false }).catch(() => null);
        serial = target?.serial || null;
      }
      const res = await android.networkAction(serial, {
        ...args,
        action,
        includeMedia: action === "detail",
      });
      if (
        [
          "start",
          "stop",
          "clear",
          "set_mitm",
          "bypass_host",
          "unbypass_host",
          "install_ca",
          "set_source",
          "set_focus",
          "add_focus",
          "remove_focus",
          "set_capture_mode",
        ].includes(action)
      ) {
        streamServer.broadcastEvent({ type: "network_changed", status: android.getNetworkStatus(serial) });
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_profiler",
  {
    title: "Hardware Monitor & Profiler UI Control",
    description: "App-only: live telemetry stream, CPU flame graph, memory snapshots, Perfetto traces, and Perfetto Automation for the side pane Profiler tab.",
    inputSchema: {
      device: z.string().optional(),
      action: z
        .enum([
          "start",
          "stop",
          "poll",
          "status",
          "clear",
          "hardware",
          "processes",
          "cpu_trace_start",
          "cpu_trace_stop",
          "memory_snapshot",
          "force_gc",
          "system_trace_start",
          "system_trace_stop",
          "open_trace",
          "delete_capture",
          "copy_clipboard",
          "auto_list",
          "auto_save_scenario",
          "auto_delete_scenario",
          "auto_run",
          "auto_cancel",
          "auto_analyze",
          "auto_compare",
          "auto_set_baseline",
          "auto_delete_run",
          "auto_trigger_config",
        ])
        .optional(),
      packageName: z.string().optional(),
      intervalMs: z.number().optional(),
      sinceSeq: z.number().optional(),
      engine: z.enum(["simpleperf", "art"]).optional(),
      preset: z.enum(["ui_jank", "startup", "full", "memory"]).optional(),
      durationSec: z.number().optional(),
      includeHeap: z.boolean().optional(),
      filePath: z.string().optional(),
      reveal: z.boolean().optional(),
      id: z.string().optional(),
      text: z.string().optional(),
      scenarioId: z.string().optional(),
      scenario: z.record(z.string(), z.any()).optional(),
      iterations: z.number().optional(),
      warmup: z.boolean().optional(),
      budgets: z.record(z.string(), z.number()).optional(),
      label: z.string().optional(),
      compareToBaseline: z.boolean().optional(),
      background: z.boolean().optional(),
      runId: z.string().optional(),
      baselineId: z.string().optional(),
      candidateId: z.string().optional(),
      autoTrigger: z.record(z.string(), z.any()).optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args = {}) => {
    try {
      const res = await runProfilerAction(args);
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_data",
  {
    title: "Data Inspector UI Control (SQLite & Storage)",
    description:
      "App-only: zero-code SQLite database & Key-Value Storage (AsyncStorage, MMKV, SharedPreferences, DataStore, SecureStore) inspector for the side pane Data tab.",
    inputSchema: {
      device: z.string().optional(),
      packageName: z.string().optional(),
      action: z
        .enum([
          "discover",
          "list_apps",
          "restart_app",
          "copy_clipboard",
          "sqlite_inspect",
          "sqlite_structure",
          "sqlite_browse",
          "sqlite_query",
          "sqlite_update_row",
          "sqlite_insert_row",
          "sqlite_delete_row",
          "sqlite_drop_entity",
          "sqlite_drop_all",
          "sqlite_export",
          "storage_list",
          "storage_get",
          "storage_set",
          "storage_delete",
          "storage_clear",
          "storage_unlock",
          "storage_lock",
          "storage_export_snapshot",
          "storage_import_snapshot",
        ])
        .optional(),
      databaseId: z.string().optional(),
      storageId: z.string().optional(),
      schema: z.string().optional(),
      entity: z.string().optional(),
      sql: z.string().optional(),
      readOnly: z.boolean().optional(),
      params: z.array(z.any()).optional(),
      maxRows: z.number().optional(),
      limit: z.number().optional(),
      offset: z.number().optional(),
      sortColumn: z.string().optional(),
      sortDirection: z.string().optional(),
      whereClause: z.string().optional(),
      search: z.string().optional(),
      rowKey: z.record(z.string(), z.any()).optional(),
      changes: z.any().optional(),
      values: z.any().optional(),
      disableForeignKeys: z.boolean().optional(),
      format: z.enum(["json", "csv"]).optional(),
      includeRowCounts: z.boolean().optional(),
      key: z.string().optional(),
      type: z.string().optional(),
      value: z.any().optional(),
      meta: z.record(z.string(), z.any()).optional(),
      query: z.string().optional(),
      typeFilter: z.string().optional(),
      sortBy: z.string().optional(),
      encryptionKey: z.string().optional(),
      snapshot: z.any().optional(),
      mode: z.enum(["merge", "replace"]).optional(),
      forceRefresh: z.boolean().optional(),
      text: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (args = {}) => {
    try {
      if (args.action === "copy_clipboard") {
        const res = await dataInspector.handleAction(null, args);
        return { content: [{ type: "text", text: "ok" }], structuredContent: res };
      }
      const target = await android.resolveDevice(args.device);
      const res = await dataInspector.handleAction(target.serial, args);
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

registerAppTool(
  server,
  "app_attach_component",
  {
    title: "Store Inspected Android Component Snapshot",
    description: "App-only: save a cropped Android UI component PNG and return its android-emulator://component URI.",
    inputSchema: {
      imageBase64: z.string(),
      mimeType: z.enum(["image/png", "image/jpeg"]).optional(),
      label: z.string().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ imageBase64, mimeType = "image/png", label } = {}) => {
    try {
      const saved = saveComponentSnapshot({ base64: imageBase64, mimeType, label });
      return {
        content: [{ type: "text", text: `Saved component snapshot ${saved.uri}` }],
        structuredContent: { id: saved.id, uri: saved.uri, mimeType: saved.mimeType, label: saved.label },
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

function isDirectCliEntry() {
  if (process.env.ORCA_PLUGIN_WORKER === "1") return false;
  if (!process.argv[1]) return false;
  try {
    const selfPath = fsSync.realpathSync(fileURLToPath(import.meta.url));
    const entryPath = fsSync.realpathSync(path.resolve(process.argv[1]));
    return selfPath === entryPath && path.basename(selfPath) === "index.mjs";
  } catch {
    return false;
  }
}

export const pluginRuntime = {
  name: "android-emulator",
  version: "1.2.0",
  manager: android,
  streamServer,
  profiler,
  dataInspector,
  getDataDir: () => activeDataDir,
  setDataDir(dir) {
    if (!dir) return activeDataDir;
    activeDataDir = path.resolve(dir);
    profiler.setDataDir(activeDataDir);
    return activeDataDir;
  },
  getToolNames: () => Array.from(registeredTools.keys()),
  getToolSchemas: () => {
    const out = {};
    for (const [name, entry] of registeredTools.entries()) {
      const vis = entry.config?._meta?.ui?.visibility;
      const isAppOnly = Array.isArray(vis) && vis.length > 0 && !vis.includes("model");
      const raw = entry.config?.inputSchema;
      const keys = raw && typeof raw === "object" ? Object.keys(raw.shape || raw) : [];
      out[name] = { isAppOnly, params: keys };
    }
    return out;
  },
  async invokeTool(name, rawArgs = {}) {
    const entry = registeredTools.get(String(name || ""));
    if (!entry) {
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown tool: ${name}` }],
      };
    }
    let parsedArgs = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
    if (entry.config?.inputSchema) {
      const schema =
        typeof entry.config.inputSchema.safeParse === "function"
          ? entry.config.inputSchema
          : z.object(entry.config.inputSchema);
      const parsed = schema.safeParse(parsedArgs);
      if (!parsed.success) {
        const msg = parsed.error.issues
          .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
          .join("; ");
        return {
          isError: true,
          content: [{ type: "text", text: `Invalid arguments for ${name}: ${msg}` }],
        };
      }
      parsedArgs = parsed.data;
    }
    return entry.handler(parsedArgs);
  },
  createMcpServer({ includeAppTools = false } = {}) {
    const mcp = new McpServer({
      name: "android-emulator",
      version: "1.2.0",
    });
    for (const [name, entry] of registeredTools.entries()) {
      const vis = entry.config?._meta?.ui?.visibility;
      const isAppOnly = Array.isArray(vis) && vis.length > 0 && !vis.includes("model");
      if (isAppOnly && !includeAppTools) continue;
      const { _meta, ...restConfig } = entry.config || {};
      mcp.registerTool(name, restConfig, entry.handler);
    }
    registerComponentSnapshotResource(mcp);
    return mcp;
  },
  getComponentSnapshot,
  loadPluginSettings,
  savePluginSettings,
  updateManager,
  dispose() {
    dataInspector.dispose();
    profiler.dispose();
    streamServer.dispose();
    android.stopNetworkCaptureSync();
    android._cleanupWebViewForwardsSync();
  },
};

function recordServerError(kind, err) {
  const detail = err?.stack || err?.message || String(err);
  const line = `[${new Date().toISOString()}] [${kind}] ${detail}\n`;
  try {
    process.stderr.write(`[android-emulator] ${line}`);
  } catch {}
  try {
    fsSync.mkdirSync(activeDataDir, { recursive: true });
    const logPath = path.join(activeDataDir, "server-error.log");
    // Cap diagnostic log at ~256 KB so it never grows unbounded
    try {
      const st = fsSync.statSync(logPath);
      if (st.size > 256 * 1024) {
        fsSync.writeFileSync(logPath, line, "utf8");
        return;
      }
    } catch {}
    fsSync.appendFileSync(logPath, line, "utf8");
  } catch {}
}

async function main() {
  // Prevent transient background socket/WebSocket/stream errors from terminating the MCP server process
  process.on("uncaughtException", (err) => {
    recordServerError("uncaughtException", err);
    if (err?.code === "EPIPE" && err?.syscall === "write" && err?.fd === 1) {
      // Host closed MCP stdio pipe — exit cleanly
      process.exit(0);
    }
  });
  process.on("unhandledRejection", (reason) => {
    recordServerError("unhandledRejection", reason);
  });

  try {
    await streamServer.ensureRunning();
  } catch (err) {
    process.stderr.write(`[android-emulator] WS stream server failed: ${err.message}\n`);
  }

  registerUiResource();
  registerComponentSnapshotResource(server);

  const cleanupNetwork = () => {
    layoutInspector.disposeSync();
    dataInspector.dispose();
    profiler.dispose();
    android.stopNetworkCaptureSync();
    android._cleanupWebViewForwardsSync();
  };
  process.once("SIGINT", () => {
    cleanupNetwork();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    cleanupNetwork();
    process.exit(0);
  });
  process.once("exit", cleanupNetwork);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (isDirectCliEntry()) {
  main().catch((err) => {
    recordServerError("fatal", err);
    process.exit(1);
  });
}
