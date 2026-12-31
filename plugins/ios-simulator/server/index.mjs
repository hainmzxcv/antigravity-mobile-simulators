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
import { SimulatorManager } from "./simulator.mjs";
import { LocalStreamServer } from "./stream_ws.mjs";
import { IosProfiler } from "./profiler.mjs";
import { IosDataInspector } from "./data_inspector.mjs";
import { ensureNativeHelpers, setNativeBinDir } from "./native_bins.mjs";
import { createPluginUpdateManager, normalizeUpdateChannel } from "./update_manager.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = "ui://ios-simulator/app.html";
const APP_HTML_PATH = process.env.IOS_SIMULATOR_APP_HTML || path.resolve(__dirname, "../ui/app.html");

function resolveDefaultDataDir() {
  if (process.env.MOBILE_SIM_DATA_DIR) {
    return path.resolve(process.env.MOBILE_SIM_DATA_DIR);
  }
  if (process.env.ORCA_PLUGIN_WORKER === "1") {
    return path.join(os.homedir(), ".orca-mobile-simulators", "ios-simulator");
  }
  return path.resolve(__dirname, "../data");
}

let activeDataDir = resolveDefaultDataDir();
const getSettingsPath = () => path.join(activeDataDir, "settings.json");
const DEFAULT_CAPTURE_DIR = path.join(os.homedir(), "Desktop");

const updateManager = createPluginUpdateManager({
  pluginId: "ios-simulator",
  displayName: "iOS Simulator",
  pluginRootDir: path.resolve(__dirname, ".."),
  getDataDir: () => activeDataDir,
  log: (msg) => console.error(`[ios-simulator][updater] ${msg}`),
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

async function openHostFolder(rawPath) {
  const dir = resolveUserDir(rawPath, DEFAULT_CAPTURE_DIR);
  await fs.mkdir(dir, { recursive: true });
  await execFileAsync("open", [dir], { timeout: 10_000 });
  return { ok: true, path: dir };
}

const sim = new SimulatorManager();
const streamServer = new LocalStreamServer(sim);
const profiler = new IosProfiler(sim, activeDataDir);
const dataInspector = new IosDataInspector(sim);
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

function saveComponentSnapshot({ base64, mimeType = "image/png", label = "iOS Component" }) {
  const clean = String(base64 || "").replace(/^data:image\/[a-z+]+;base64,/i, "").trim();
  if (!clean) {
    throw new Error("Empty component snapshot image data");
  }
  const approxBytes = Math.floor((clean.length * 3) / 4);
  if (approxBytes > 2_500_000) {
    throw new Error("Component snapshot exceeds 2.5 MB limit");
  }
  const id = crypto.randomBytes(6).toString("hex");
  const uri = `ios-simulator://component/${id}.png`;
  componentSnapshots.set(id, {
    id,
    uri,
    base64: clean,
    mimeType: mimeType === "image/jpeg" ? "image/jpeg" : "image/png",
    label: String(label || "iOS Component").slice(0, 120),
    createdAt: Date.now(),
  });
  while (componentSnapshots.size > MAX_COMPONENT_SNAPSHOTS) {
    const oldestKey = componentSnapshots.keys().next().value;
    componentSnapshots.delete(oldestKey);
  }
  return componentSnapshots.get(id);
}

const server = new McpServer({
  name: "ios-simulator",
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
      connectDomains: [
        conn.wsOrigin,
        conn.wsOrigin.replace(/^ws:/, "http:"),
      ],
    };
  }
  return { ui: uiMeta };
}

function registerUiResource() {
  const meta = getResourceMeta();
  registerAppResource(
    server,
    "iOS Simulator View",
    APP_URI,
    {
      description: "Live 60/120 FPS interactive iOS Simulator viewer and controller inside Antigravity",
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
  const template = new ResourceTemplate("ios-simulator://component/{id}.png", {
    list: async () => ({
      resources: Array.from(componentSnapshots.values()).map((entry) => ({
        uri: entry.uri,
        name: `component-${entry.id}.png`,
        title: entry.label,
        description: `Cropped iOS Simulator UI component snapshot: ${entry.label}`,
        mimeType: entry.mimeType,
      })),
    }),
  });

  targetServer.registerResource(
    "ios-component-snapshot",
    template,
    {
      title: "iOS UI Component Snapshot",
      description: "Cropped PNG screenshot of an inspected iOS Simulator UI component attached to chat",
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
  const devices = await sim.listSimulators();
  const axeReady = await sim.hasAxe();
  let active = null;

  if (requestedDevice) {
    try {
      active = await sim.resolveUdid(requestedDevice, { requireBooted: false });
    } catch {
      active = null;
    }
  }
  if (!active && sim.activeUdid) {
    active = devices.find((d) => d.udid === sim.activeUdid) || null;
  }
  if (!active) {
    active = devices.find((d) => d.state === "Booted") || devices[0] || null;
  }

  let display = null;
  let apps = [];
  let chrome = null;
  if (active) {
    chrome = await sim.getDeviceChrome(active.deviceTypeIdentifier, active.name).catch(() => null);
  }
  if (active && active.state === "Booted") {
    sim.activeUdid = active.udid;
    [display, apps] = await Promise.all([
      sim.getDisplayInfo(active.udid).catch(() => null),
      sim.listApps(active.udid).catch(() => []),
    ]);
  }

  const settings = await loadPluginSettings();
  return {
    axeReady,
    settings,
    activeDevice: active ? { ...active, chrome } : null,
    display,
    devices,
    apps,
    bootedCount: devices.filter((d) => d.state === "Booted").length,
    stream: streamServer.getConnectionInfo(),
    network: sim.getNetworkStatus(active?.udid || null),
  };
}

// =============================================================================
// 1. Primary MCP App Entrypoint Tool (Side Pane + Sidebar + Model Callable)
// =============================================================================
registerAppTool(
  server,
  "open_simulator",
  {
    title: "iOS Simulator",
    description:
      "Open or focus the live interactive iOS Simulator side pane inside Antigravity. Optionally boots a simulator by UDID/name and launches an app bundle ID or deep link URL. All arguments are optional.",
    inputSchema: {
      device: z
        .string()
        .optional()
        .describe("Optional simulator UDID or device name (e.g., 'iPhone 17 Pro'). Defaults to active booted simulator."),
      boot: z
        .boolean()
        .optional()
        .describe("If true and target simulator is shutdown, boot it automatically."),
      bundleId: z.string().optional().describe("Optional app bundle ID to launch after opening."),
      url: z.string().optional().describe("Optional URL or deep link to open on the simulator."),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "iOS Simulator", hideFloatingComposer: true },
          { type: "global", title: "iOS Simulator" },
        ],
      },
    },
  },
  async (args = {}) => {
    try {
      const { device, boot, bundleId, url } = args || {};
      if (boot) {
        await sim.bootSimulator(device);
      } else if (device) {
        const found = await sim.resolveUdid(device, { requireBooted: false });
        if (found.state === "Booted") sim.activeUdid = found.udid;
      }

      const state = await buildUiState(device);

      if (state.activeDevice?.state === "Booted") {
        if (bundleId) {
          await sim.appControl(state.activeDevice.udid, { action: "launch", bundleId });
        }
        if (url) {
          await sim.appControl(state.activeDevice.udid, { action: "open_url", url });
        }
      }

      const summary = state.activeDevice
        ? `Opened iOS Simulator pane for ${state.activeDevice.name} (${state.activeDevice.runtime}, ${state.activeDevice.state}, UDID: ${state.activeDevice.udid})` +
          (state.display
            ? ` — screen ${state.display.width}x${state.display.height}pt (${state.display.orientation}).`
            : ".")
        : "Opened iOS Simulator pane. No available simulators detected.";

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: state,
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

// =============================================================================
// 2. Model-Callable iOS Simulator Control Tools
// =============================================================================

server.registerTool(
  "list_simulators",
  {
    title: "List iOS Simulators",
    description: "List available macOS iOS Simulators with UDID, name, runtime, and boot state.",
    inputSchema: {
      onlyBooted: z.boolean().optional().describe("Return only currently booted simulators."),
    },
  },
  async ({ onlyBooted } = {}) => {
    try {
      const devices = await sim.listSimulators({ onlyBooted });
      const activeUdid = sim.activeUdid;
      return {
        content: [{ type: "text", text: jsonText({ activeUdid, count: devices.length, devices }) }],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "boot_simulator",
  {
    title: "Boot iOS Simulator",
    description: "Boot an iOS Simulator by UDID or name (e.g. 'iPhone 17 Pro') and wait until it is ready.",
    inputSchema: {
      device: z
        .string()
        .optional()
        .describe("Simulator UDID or name. If omitted, boots the default newest available iPhone."),
    },
  },
  async ({ device } = {}) => {
    try {
      const booted = await sim.bootSimulator(device);
      return {
        content: [{ type: "text", text: jsonText(booted) }],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "shutdown_simulator",
  {
    title: "Shutdown iOS Simulator",
    description: "Shut down a running iOS Simulator by UDID, name, or 'all'.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID, name, or 'all'. Defaults to active simulator."),
    },
  },
  async ({ device } = {}) => {
    try {
      if (device && device.toLowerCase() === "all") {
        for (const udid of streamServer.streams.keys()) streamServer.stopForUdid(udid);
      } else {
        const target = await sim.resolveUdid(device, { requireBooted: false }).catch(() => null);
        if (target) streamServer.stopForUdid(target.udid);
      }
      const result = await sim.shutdownSimulator(device);
      return {
        content: [{ type: "text", text: jsonText(result) }],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "screenshot",
  {
    title: "Simulator Screenshot",
    description:
      "Capture a live screenshot from the booted iOS Simulator and return it as an image along with logical screen point dimensions (use logical points for tap/swipe).",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name. Defaults to active booted simulator."),
      format: z.enum(["jpeg", "png"]).optional().describe("Image format (default 'jpeg' for smaller payloads)."),
      savePath: z.string().optional().describe("Optional absolute file path to also save the full-resolution capture."),
    },
  },
  async ({ device, format, savePath } = {}) => {
    try {
      const target = await sim.resolveUdid(device);
      const shot = await sim.captureScreenshot(target.udid, { format: format || "jpeg", savePath });
      return {
        content: [
          {
            type: "image",
            data: shot.base64,
            mimeType: shot.mimeType,
          },
          {
            type: "text",
            text: jsonText({
              device: target.name,
              udid: target.udid,
              logicalWidth: shot.display.width,
              logicalHeight: shot.display.height,
              scale: shot.display.scale,
              orientation: shot.display.orientation,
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
    title: "Describe Simulator UI",
    description:
      "Inspect the iOS Simulator Accessibility UI tree to discover buttons, labels, text fields, identifiers, values, and exact logical coordinates (x, y, width, height, cx, cy).",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      mode: z
        .enum(["compact", "full", "point", "agent"])
        .optional()
        .describe("'compact' (default): flattened meaningful elements with centers; 'full': raw AX tree; 'point': element at (x,y); 'agent': AXe compact snapshot refs."),
      x: z.number().optional().describe("Logical X coordinate (for mode='point')."),
      y: z.number().optional().describe("Logical Y coordinate (for mode='point')."),
      view: z
        .enum(["reading", "navigation", "full"])
        .optional()
        .describe("Detail level when mode='agent' (default 'reading')."),
      web: z.boolean().optional().describe("Include WebView / Safari DOM controls when mode='agent'."),
      fast: z
        .boolean()
        .optional()
        .describe("If true, uses AXe --minimal-keys for faster capture on large native/WKWebView screens."),
    },
  },
  async ({ device, mode, x, y, view, web, fast } = {}) => {
    try {
      const target = await sim.resolveUdid(device);
      const result = await sim.describeUI(target.udid, {
        mode: mode || "compact",
        x,
        y,
        view,
        web,
        minimalKeys: Boolean(fast),
      });
      return {
        content: [{ type: "text", text: jsonText({ device: target.name, udid: target.udid, ...result }) }],
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "tap",
  {
    title: "Tap Simulator",
    description:
      "Tap a UI element on the iOS Simulator by accessibility label, id, or value, OR at logical point coordinates (x, y). Supports double tap (count=2), long press (hold seconds), and waiting for elements to appear.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      x: z.number().optional().describe("Logical X coordinate in points."),
      y: z.number().optional().describe("Logical Y coordinate in points."),
      label: z.string().optional().describe("Accessibility label of element to tap."),
      id: z.string().optional().describe("Accessibility identifier (AXUniqueId) of element to tap."),
      value: z.string().optional().describe("Accessibility value of element to tap."),
      elementType: z.string().optional().describe("Optional element type filter (e.g., 'Button', 'TextField')."),
      waitTimeout: z.number().optional().describe("Seconds to wait for label/id/value to appear (0-30)."),
      count: z.number().int().min(1).max(3).optional().describe("Tap count (2 for double-tap)."),
      hold: z.number().optional().describe("Hold duration in seconds for long press."),
      touches: z.number().int().min(1).max(2).optional().describe("Finger count (1 or 2)."),
    },
  },
  async (args = {}) => {
    try {
      const target = await sim.resolveUdid(args.device);
      const res = await sim.tap(target.udid, args);
      return { content: [{ type: "text", text: jsonText({ ok: true, device: target.name, result: res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "swipe",
  {
    title: "Swipe / Gesture",
    description:
      "Perform a coordinate swipe or preset gesture on the iOS Simulator (scroll-up, scroll-down, scroll-left, scroll-right, swipe-from-left-edge, swipe-from-bottom-edge, swipe-from-top-right-corner, pinch, double-tap). Supports auto-scrolling until a label/id appears.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      gesture: z
        .enum([
          "scroll-up",
          "scroll-down",
          "scroll-left",
          "scroll-right",
          "swipe-from-left-edge",
          "swipe-from-right-edge",
          "swipe-from-top-edge",
          "swipe-from-bottom-edge",
          "swipe-from-top-right-corner",
          "pinch",
          "double-tap",
        ])
        .optional()
        .describe("Preset gesture name. Omit to swipe using explicit start/end coordinates."),
      startX: z.number().optional().describe("Start X in logical points."),
      startY: z.number().optional().describe("Start Y in logical points."),
      endX: z.number().optional().describe("End X in logical points."),
      endY: z.number().optional().describe("End Y in logical points."),
      duration: z.number().optional().describe("Gesture duration in seconds."),
      distance: z.number().optional().describe("Scroll preset distance as fraction of screen (0.05-0.95)."),
      scale: z.number().optional().describe("Pinch scale factor (>1 zooms in, <1 zooms out)."),
      x: z.number().optional().describe("Center X for pinch/double-tap."),
      y: z.number().optional().describe("Center Y for pinch/double-tap."),
      untilLabel: z.string().optional().describe("Repeat scroll until element with this label is visible."),
      untilId: z.string().optional().describe("Repeat scroll until element with this ID is visible."),
      maxSwipes: z.number().int().min(1).max(30).optional().describe("Max scroll attempts with untilLabel/untilId."),
    },
  },
  async (args = {}) => {
    try {
      const target = await sim.resolveUdid(args.device);
      const res = await sim.swipe(target.udid, args);
      return { content: [{ type: "text", text: jsonText({ ok: true, device: target.name, result: res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "type_text",
  {
    title: "Type Text / Key",
    description:
      "Type text into the focused input on the iOS Simulator, and/or send special keys (return, backspace, escape, tab, space, up, down, left, right, or HID keycode). Supports clearing existing text first.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      text: z.string().optional().describe("Text to type."),
      key: z
        .string()
        .optional()
        .describe("Special key name: return, backspace, escape, tab, space, up, down, left, right."),
      keycode: z.number().int().min(0).max(255).optional().describe("Raw USB HID keycode (0-255)."),
      modifiers: z.array(z.number().int()).optional().describe("HID modifier keycodes (e.g. [227] for Command)."),
      layout: z.string().optional().describe("Keyboard layout override ('auto', 'us', etc.)."),
      clearFirst: z.boolean().optional().describe("Select all (Cmd+A) and delete before typing."),
      pressReturn: z.boolean().optional().describe("Press Return after typing text."),
    },
  },
  async (args = {}) => {
    try {
      const target = await sim.resolveUdid(args.device);
      const res = await sim.typeText(target.udid, args);
      return { content: [{ type: "text", text: jsonText({ ok: true, device: target.name, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "press_button",
  {
    title: "Hardware Button / Rotate",
    description:
      "Press a hardware button (home, lock, siri, side-button, apple-pay, volume-up, volume-down, action, mute) or rotate the iOS Simulator left/right.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      button: z
        .enum([
          "home",
          "lock",
          "siri",
          "side-button",
          "apple-pay",
          "volume-up",
          "volume-down",
          "action",
          "mute",
        ])
        .optional()
        .describe("Hardware button to press."),
      duration: z.number().optional().describe("Hold duration in seconds (optional)."),
      rotate: z.enum(["left", "right"]).optional().describe("Rotate device orientation left or right."),
    },
  },
  async ({ device, button, duration, rotate } = {}) => {
    try {
      const target = await sim.resolveUdid(device);
      if (rotate) {
        const res = await sim.rotate(target.udid, rotate);
        const activeStream = streamServer.streams.get(target.udid);
        if (activeStream && res?.display) {
          activeStream.broadcastMeta({
            udid: target.udid,
            display: res.display,
            fps: activeStream.fps,
            scale: activeStream.scale,
          });
          activeStream.requestKeyframe();
        }
        return { content: [{ type: "text", text: jsonText({ device: target.name, ...res }) }] };
      }
      if (button) {
        const activeStream = streamServer.streams.get(target.udid);
        const holdMs = duration ? Math.round(duration * 1000) : undefined;
        if (activeStream && activeStream.sendHardwareButton(button, holdMs)) {
          return {
            content: [{ type: "text", text: jsonText({ device: target.name, ok: true, button, nativeHid: true }) }],
          };
        }
        const res = await sim.pressButton(target.udid, { button, duration });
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
    title: "Manage Simulator Apps",
    description:
      "List installed apps, install an .app bundle, uninstall, launch or terminate an app by bundle ID, or open a URL / deep link on the iOS Simulator.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      action: z.enum(["list", "install", "uninstall", "launch", "terminate", "open_url"]),
      bundleId: z.string().optional().describe("App bundle identifier (e.g., com.apple.mobilesafari)."),
      appPath: z.string().optional().describe("Path to .app bundle for action='install'."),
      url: z.string().optional().describe("URL or deep link for action='open_url'."),
      args: z.array(z.string()).optional().describe("Launch arguments for action='launch'."),
      includeSystem: z.boolean().optional().describe("Include all system apps when action='list'."),
    },
  },
  async (args = {}) => {
    try {
      const target = await sim.resolveUdid(args.device);
      const res = await sim.appControl(target.udid, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, udid: target.udid, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "device_settings",
  {
    title: "Simulator Settings",
    description:
      "Change iOS Simulator appearance (dark/light), simulated GPS location, clean screenshot status bar (9:41 / 100%), clipboard text, privacy permissions, or send simulated push notifications.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      appearance: z.enum(["dark", "light"]).optional().describe("Set system appearance."),
      latitude: z.number().optional().describe("Simulated GPS latitude."),
      longitude: z.number().optional().describe("Simulated GPS longitude."),
      clearLocation: z.boolean().optional().describe("Clear simulated GPS location."),
      statusBarPreset: z
        .enum(["screenshot", "clear"])
        .optional()
        .describe("'screenshot' sets 9:41 + full signal + 100% battery; 'clear' resets."),
      clipboardText: z.string().optional().describe("Text to copy into the simulator's pasteboard."),
      privacyAction: z.enum(["grant", "revoke", "reset"]).optional().describe("Privacy permission action."),
      privacyService: z
        .string()
        .optional()
        .describe("Privacy service: all, camera, photos, location, location-always, microphone, contacts, calendar, notifications."),
      bundleId: z.string().optional().describe("Target app bundle ID for privacy or push."),
      pushPayload: z
        .union([z.string(), z.record(z.any())])
        .optional()
        .describe("APNs JSON payload object or string to push to bundleId."),
    },
  },
  async (args = {}) => {
    try {
      const target = await sim.resolveUdid(args.device);
      const res = await sim.deviceSettings(target.udid, args);
      return { content: [{ type: "text", text: jsonText({ device: target.name, udid: target.udid, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "read_logs",
  {
    title: "Read Simulator Logs",
    description: "Read recent unified logs from the booted iOS Simulator, optionally filtered by app/process name, bundleId, level, grep, or NSPredicate.",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
      lastSeconds: z.number().int().min(1).max(600).optional().describe("Lookback window in seconds (default 30)."),
      startTime: z.string().optional().describe("Local timestamp 'YYYY-MM-DD HH:MM:SS' to read logs after."),
      processName: z.string().optional().describe("Filter logs by process/executable name."),
      bundleId: z.string().optional().describe("Filter logs by app bundle ID subsystem."),
      predicate: z.string().optional().describe("Additional macOS unified logging NSPredicate."),
      level: z.enum(["fault", "error", "default", "info", "debug"]).optional().describe("Log level (default 'default')."),
      exactLevel: z.boolean().optional().describe("If true, return ONLY entries matching 'level'."),
      grep: z.string().optional().describe("Case-insensitive substring filter."),
      maxLines: z.number().int().min(10).max(600).optional().describe("Maximum trailing log entries to return (default 120)."),
    },
  },
  async ({ device, lastSeconds, startTime, processName, bundleId, predicate, level, exactLevel, grep, maxLines } = {}) => {
    try {
      const target = await sim.resolveUdid(device);
      const res = await sim.readLogs(target.udid, {
        lastSeconds,
        startTime,
        processName,
        bundleId,
        predicate,
        level,
        exactLevel,
        grep,
        maxLines,
      });
      return { content: [{ type: "text", text: jsonText({ device: target.name, udid: target.udid, ...res }) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "read_network",
  {
    title: "iOS Simulator Network Inspector (App CDP & Focus Proxy)",
    description:
      "Inspect iOS Simulator app HTTP/HTTPS traffic using either: (1) source='cdp' — Direct App CDP for React Native/Expo (Metro :8081, zero macOS proxy toggle, zero Root CA, 100% isolated to one app), or (2) source='proxy' — Local MITM Proxy with Focus Domains allowlist (only decrypts & records your app's API domains while silently passing all other traffic untouched; 1-click simctl keychain Root CA + safe macOS proxy restore).",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name. Defaults to active booted simulator."),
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
        .describe("Capture source: 'proxy' (MITM Proxy with Focus Domains) or 'cdp' (Direct React Native/Expo Metro CDP — no proxy/CA)."),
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
      hideNoise: z.boolean().optional().describe("Hide Apple/macOS/Metro background noise when action='list'."),
      limit: z.number().int().min(1).max(500).optional().describe("Max entries returned when action='list' (default 80)."),
      mitm: z.boolean().optional().describe("Enable HTTPS MITM decryption in proxy mode (default true); false uses Tunnel mode."),
    },
  },
  async (args = {}) => {
    try {
      const action = args.action || "list";
      let udid = null;
      if (action === "install_ca") {
        const target = await sim.resolveUdid(args.device, { requireBooted: true });
        udid = target.udid;
      } else {
        const target = await sim.resolveUdid(args.device, { requireBooted: false }).catch(() => null);
        udid = target?.udid || sim.activeUdid || null;
      }
      const res = await sim.networkAction(udid, {
        ...args,
        action,
        limit: args.limit ?? 80,
      });
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

async function runIosProfilerAction(args = {}) {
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
    default:
      break;
  }

  const target = await sim.resolveUdid(args.udid || args.device, { requireBooted: true });
  const udid = target.udid;

  switch (action) {
    case "hardware":
      return { device: target.name, udid, hardware: await profiler.getHardwareInfo(udid) };
    case "processes":
      return { device: target.name, udid, processes: await profiler.listProcesses(udid) };
    case "start":
      return await profiler.start(udid, {
        packageName: args.packageName,
        intervalMs: args.intervalMs,
      });
    case "cpu_trace_start":
      return await profiler.startCpuTrace(udid, {
        packageName: args.packageName,
        engine: args.engine || "sample",
        durationSec: args.durationSec || 5,
      });
    case "memory_snapshot":
      return await profiler.takeMemorySnapshot(udid, {
        packageName: args.packageName,
        includeHeap: args.includeHeap !== false,
      });
    case "force_gc":
      return await profiler.forceGc(udid);
    case "system_trace_start":
      return await profiler.startSystemTrace(udid, {
        packageName: args.packageName,
        preset: args.preset || "Animation Hitches",
        durationSec: args.durationSec || 8,
      });
    case "snapshot": {
      const wasRunning = profiler.running && profiler.udid === udid;
      if (!wasRunning) {
        await profiler.start(udid, { packageName: args.packageName || "__foreground__", intervalMs: 1000 });
        await new Promise((r) => setTimeout(r, 1300));
      }
      const data = profiler.poll({ sinceSeq: 0 });
      const latest = data.samples[data.samples.length - 1] || null;
      return {
        device: target.name,
        udid,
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
    title: "iOS Simulator Hardware Monitor & Xcode Instruments Profiler",
    description:
      "Inspect real-time iOS Simulator hardware & app performance via native macOS Mach/libproc telemetry (CPU %, per-thread breakdown with React Native JS/Hermes spotlight, Xcode Memory Gauge ri_phys_footprint & RSS, Disk Read/Write KB/s, Network RX/TX, Energy Impact & Wakeups/s) and run deep recordings (1kHz Callstack Flame Graph via /usr/bin/sample or xctrace Time Profiler, vmmap/leaks/heap Memory Snapshot & Diff, and Xcode Instruments .trace bundles via xcrun xctrace).",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name."),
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
        .describe("Profiler action (default 'snapshot' returns full live metrics + anomalies)."),
      packageName: z
        .string()
        .optional()
        .describe("Target process PID, '__foreground__' (auto active iOS app), or '__system__'."),
      intervalMs: z.number().int().min(500).max(5000).optional().describe("Live telemetry interval in ms (default 1000)."),
      sinceSeq: z.number().int().optional().describe("Return samples after sequence number when action='poll'."),
      engine: z.enum(["sample", "xctrace"]).optional().describe("CPU trace engine (default 'sample')."),
      preset: z
        .string()
        .optional()
        .describe("Xcode Instruments template (Animation Hitches, SwiftUI, App Launch, Allocations, Leaks, Metal System Trace, System Trace)."),
      durationSec: z.number().int().min(2).max(60).optional().describe("Recording duration in seconds."),
      includeHeap: z.boolean().optional().describe("Include leaks + heap top classes in memory_snapshot (default true)."),
      filePath: z.string().optional().describe("Capture .trace file path for action='open_trace'."),
      reveal: z.boolean().optional().describe("Reveal file in Finder instead of opening in Instruments."),
      id: z.string().optional().describe("Capture ID for action='delete_capture'."),
    },
  },
  async (args = {}) => {
    try {
      const res = await runIosProfilerAction(args);
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "inspect_sqlite",
  {
    title: "Zero-Code iOS SQLite Inspector",
    description:
      "Inspect, browse, query, edit, and export SQLite databases directly inside the active or specified iOS Simulator app container & App Groups with zero SDK/code setup (CoreData, Expo SQLite, WatermelonDB, WebKit DBs, WAL-safe).",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name (optional; defaults to booted simulator)."),
      packageName: z.string().optional().describe("Target iOS app bundleId (omit or 'auto' for running/active user app)."),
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
        .describe("SQLite action (default 'discover' lists all SQLite databases in the app container)."),
      databaseId: z.string().optional().describe("Database ID from discover (relative container path)."),
      schema: z.string().optional().describe("SQLite schema name (default 'main')."),
      entity: z.string().optional().describe("Table or view name."),
      sql: z.string().optional().describe("SQL query or multi-statement script for action='query'."),
      readOnly: z.boolean().optional(),
      params: z.array(z.any()).optional(),
      limit: z.number().int().min(1).max(20000).optional(),
      offset: z.number().int().min(0).optional(),
      sortColumn: z.string().optional(),
      sortDirection: z.enum(["asc", "desc"]).optional(),
      whereClause: z.string().optional(),
      search: z.string().optional(),
      rowKey: z.record(z.string(), z.any()).optional(),
      changes: z.any().optional(),
      values: z.any().optional(),
      disableForeignKeys: z.boolean().optional(),
      format: z.enum(["json", "csv"]).optional(),
      forceRefresh: z.boolean().optional(),
    },
  },
  async (args = {}) => {
    try {
      const target = await sim.resolveSimulator(args.device);
      const act = args.action || "discover";
      const mapped = act === "discover" ? "discover" : `sqlite_${act}`;
      const res = await dataInspector.handleAction(target.udid, { ...args, action: mapped });
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "inspect_storage",
  {
    title: "Zero-Code iOS Key-Value Storage Inspector",
    description:
      "Inspect, search, edit, unlock, and export/import (Rozenite Snapshot V1) key-value storage inside the active or specified iOS Simulator app container with zero SDK/code setup (AsyncStorage RCTAsyncLocalStorage_V1, UserDefaults live via cfprefsd/plutil + App Groups, MMKV binary + optional AES unlock, and iOS Keychain metadata).",
    inputSchema: {
      device: z.string().optional().describe("Simulator UDID or name (optional; defaults to booted simulator)."),
      packageName: z.string().optional().describe("Target iOS app bundleId (omit or 'auto' for running/active user app)."),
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
      storageId: z.string().optional().describe("Storage ID from discover."),
      key: z.string().optional(),
      type: z.enum(["string", "number", "boolean", "buffer"]).optional(),
      value: z.any().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      query: z.string().optional(),
      typeFilter: z.string().optional(),
      sortBy: z.enum(["key-asc", "key-desc", "size-desc", "type-asc"]).optional(),
      encryptionKey: z.string().optional(),
      snapshot: z.any().optional(),
      mode: z.enum(["merge", "replace"]).optional(),
      forceRefresh: z.boolean().optional(),
    },
  },
  async (args = {}) => {
    try {
      const target = await sim.resolveSimulator(args.device);
      const act = args.action || "discover";
      const mapped = act === "discover" ? "discover" : `storage_${act}`;
      const res = await dataInspector.handleAction(target.udid, { ...args, action: mapped });
      return { content: [{ type: "text", text: jsonText(res) }] };
    } catch (err) {
      return errorResult(err);
    }
  }
);

// =============================================================================
// 3. App-Only Tools (Hidden from model; called exclusively by the Side Pane UI)
// =============================================================================
const APP_ONLY_META = { ui: { visibility: ["app"] } };

server.registerTool(
  "app_get_state",
  {
    title: "App State",
    description: "Fetch simulator list, active device, display info, and installed apps for the UI pane.",
    inputSchema: {
      udid: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ udid } = {}) => {
    try {
      const state = await buildUiState(udid);
      return { content: [{ type: "text", text: "ok" }], structuredContent: state };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_get_frame",
  {
    title: "App Live Frame",
    description: "Fetch next live video frame from the booted simulator.",
    inputSchema: {
      udid: z.string(),
      sinceSeq: z.number().int().optional(),
      fps: z.number().int().min(1).max(24).optional(),
      quality: z.number().int().min(20).max(95).optional(),
      scale: z.number().min(0.2).max(1).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ udid, sinceSeq = 0, fps = 12, quality = 72, scale = 0.48 }) => {
    try {
      const frame = await sim.getLiveFrame(udid, { sinceSeq, fps, quality, scale, timeoutMs: 400 });
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: frame,
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_save_component_snapshot",
  {
    title: "Save Component Snapshot",
    description: "Store a cropped UI component PNG in memory and return its MCP resource URI for chat attachment.",
    inputSchema: {
      base64: z.string(),
      mimeType: z.enum(["image/png", "image/jpeg"]).optional(),
      label: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async ({ base64, mimeType, label }) => {
    try {
      const entry = saveComponentSnapshot({ base64, mimeType, label });
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: {
          id: entry.id,
          uri: entry.uri,
          mimeType: entry.mimeType,
          label: entry.label,
        },
      };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_stop_stream",
  {
    title: "Stop Stream",
    description: "Stop active background stream when user pauses.",
    inputSchema: { udid: z.string().optional() },
    _meta: APP_ONLY_META,
  },
  async ({ udid } = {}) => {
    sim.stopStream(udid);
    if (udid) {
      streamServer.stopForUdid(udid);
    } else {
      for (const id of streamServer.streams.keys()) streamServer.stopForUdid(id);
    }
    return { content: [{ type: "text", text: "ok" }], structuredContent: { stopped: true } };
  }
);

server.registerTool(
  "app_interact",
  {
    title: "App Direct Interaction",
    description: "Execute low-latency touch, swipe, keyboard, button, rotate, or UI inspection from the side pane.",
    inputSchema: {
      udid: z.string().optional(),
      action: z.enum([
        "tap",
        "swipe",
        "gesture",
        "type",
        "key",
        "button",
        "rotate",
        "describe_ui",
        "boot",
        "shutdown",
        "appearance",
        "launch_app",
        "terminate_app",
        "open_url",
        "list_log_apps",
        "clipboard",
        "status_bar_screenshot",
        "status_bar_clear",
        "save_screenshot",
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
      gesture: z.string().optional(),
      text: z.string().optional(),
      key: z.string().optional(),
      keycode: z.number().optional(),
      modifiers: z.array(z.number()).optional(),
      button: z.string().optional(),
      direction: z.enum(["left", "right"]).optional(),
      appearance: z.enum(["dark", "light"]).optional(),
      bundleId: z.string().optional(),
      url: z.string().optional(),
      payload: z.record(z.string(), z.any()).optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args) => {
    try {
      const { udid, action } = args;
      if (action === "get_settings") {
        const settings = await loadPluginSettings();
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, action, result: { settings } } };
      }
      if (action === "save_settings") {
        const settings = await savePluginSettings(args.payload || {});
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, action, result: { settings } } };
      }
      if (action === "pick_folder") {
        const picked = await pickHostFolder(args.payload || {});
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, action, result: picked } };
      }
      if (action === "open_folder") {
        const opened = await openHostFolder(args.payload?.path);
        return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, action, result: opened } };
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
            action,
            result: {
              info: updateManager.getInfo(),
              installStatus,
              settings,
            },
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
          structuredContent: { ok: true, action, result: { update, installStatus } },
        };
      }
      if (action === "install_update") {
        const settings = await loadPluginSettings();
        const channel = normalizeUpdateChannel(args.payload?.channel ?? settings.updateChannel);
        const installStatus = await updateManager.startUpdate({ channel });
        return {
          content: [{ type: "text", text: installStatus.status }],
          structuredContent: { ok: true, action, result: { installStatus } },
        };
      }
      if (action === "get_update_status") {
        const installStatus = await updateManager.getInstallStatus();
        return {
          content: [{ type: "text", text: installStatus.status }],
          structuredContent: { ok: true, action, result: { installStatus } },
        };
      }
      let result = {};
      switch (action) {
        case "tap":
          result = await sim.tap(udid, { x: args.x, y: args.y, count: args.count, hold: args.hold });
          break;
        case "swipe":
          result = await sim.swipe(udid, {
            startX: args.startX,
            startY: args.startY,
            endX: args.endX,
            endY: args.endY,
            duration: args.duration ?? 0.25,
          });
          break;
        case "gesture":
          result = await sim.swipe(udid, { gesture: args.gesture, duration: args.duration });
          break;
        case "type":
          result = await sim.typeText(udid, { text: args.text });
          break;
        case "key":
          result = await sim.typeText(udid, {
            key: args.key,
            keycode: args.keycode,
            modifiers: args.modifiers,
          });
          break;
        case "button": {
          const activeStream = streamServer.streams.get(udid);
          const holdMs = args.duration ? Math.round(args.duration * 1000) : undefined;
          if (activeStream && activeStream.sendHardwareButton(args.button, holdMs)) {
            result = { ok: true, button: args.button, nativeHid: true };
          } else {
            result = await sim.pressButton(udid, { button: args.button, duration: args.duration });
          }
          break;
        }
        case "rotate": {
          result = await sim.rotate(udid, args.direction || "left");
          const activeStream = streamServer.streams.get(udid);
          if (activeStream && result?.display) {
            activeStream.broadcastMeta({
              udid,
              display: result.display,
              fps: activeStream.fps,
              scale: activeStream.scale,
            });
            activeStream.requestKeyframe();
          }
          break;
        }
        case "describe_ui":
          result = await sim.describeUI(udid, { mode: "compact", includeFull: true, minimalKeys: true });
          break;
        case "boot":
          result = await sim.bootSimulator(udid);
          break;
        case "shutdown":
          streamServer.stopForUdid(udid);
          result = await sim.shutdownSimulator(udid);
          break;
        case "appearance":
          result = await sim.deviceSettings(udid, { appearance: args.appearance || "dark" });
          break;
        case "launch_app":
          result = await sim.appControl(udid, { action: "launch", bundleId: args.bundleId });
          break;
        case "terminate_app":
          result = await sim.appControl(udid, { action: "terminate", bundleId: args.bundleId });
          break;
        case "open_url":
          result = await sim.appControl(udid, { action: "open_url", url: args.url });
          break;
        case "list_log_apps":
          result = await sim.getLogApps(udid);
          break;
        case "clipboard":
          result = await sim.deviceSettings(udid, { clipboardText: args.text || "" });
          break;
        case "status_bar_screenshot":
          result = await sim.deviceSettings(udid, { statusBarPreset: "screenshot" });
          break;
        case "status_bar_clear":
          result = await sim.deviceSettings(udid, { statusBarPreset: "clear" });
          break;
        case "save_screenshot": {
          const settings = await loadPluginSettings();
          await fs.mkdir(settings.screenshotDir, { recursive: true });
          const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
          const outPath = path.join(settings.screenshotDir, `iOS-Simulator-${stamp}.png`);
          const shot = await sim.captureScreenshot(udid, { format: "png", savePath: outPath, maxWidth: 0 });
          result = { savedPath: shot.savedPath, byteLength: shot.byteLength };
          break;
        }
      }
      return { content: [{ type: "text", text: "ok" }], structuredContent: { ok: true, action, result } };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_logs",
  {
    title: "App Simulator Logs",
    description: "App-only: fetch filtered iOS Simulator unified logs for the Side Pane Logs drawer.",
    inputSchema: {
      udid: z.string(),
      lastSeconds: z.number().optional(),
      startTime: z.string().optional(),
      processName: z.string().optional(),
      bundleId: z.string().optional(),
      predicate: z.string().optional(),
      level: z.enum(["fault", "error", "default", "info", "debug"]).optional(),
      exactLevel: z.boolean().optional(),
      grep: z.string().optional(),
      maxLines: z.number().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      const res = await sim.readLogs(args.udid, args);
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_network",
  {
    title: "App Network Inspector",
    description:
      "App-only: control Focus-aware MITM proxy and Direct App CDP inspector for the Side Pane Network drawer.",
    inputSchema: {
      udid: z.string().optional(),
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
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      const action = args.action || "list";
      const res = await sim.networkAction(args.udid || sim.activeUdid || null, {
        ...args,
        action,
        includeMedia: action === "detail",
      });
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_profiler",
  {
    title: "App Hardware Monitor & Profiler",
    description: "App-only: live Mach/libproc telemetry, CPU flame graph, memory snapshots, and Xcode Instruments traces for the side pane Profiler tab.",
    inputSchema: {
      udid: z.string().optional(),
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
        ])
        .optional(),
      packageName: z.string().optional(),
      intervalMs: z.number().optional(),
      sinceSeq: z.number().optional(),
      engine: z.enum(["sample", "xctrace"]).optional(),
      preset: z.string().optional(),
      durationSec: z.number().optional(),
      includeHeap: z.boolean().optional(),
      filePath: z.string().optional(),
      reveal: z.boolean().optional(),
      id: z.string().optional(),
    },
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      const res = await runIosProfilerAction(args);
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  "app_data",
  {
    title: "App Data Inspector (SQLite & Storage)",
    description:
      "App-only: zero-code SQLite database & Key-Value Storage (AsyncStorage, UserDefaults, MMKV, Keychain) inspector for the side pane Data tab.",
    inputSchema: {
      udid: z.string().optional(),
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
    _meta: APP_ONLY_META,
  },
  async (args = {}) => {
    try {
      if (args.action === "copy_clipboard") {
        const res = await dataInspector.handleAction(null, args);
        return { content: [{ type: "text", text: "ok" }], structuredContent: res };
      }
      const target = await sim.resolveSimulator(args.udid || args.device);
      const res = await dataInspector.handleAction(target.udid, args);
      return { content: [{ type: "text", text: "ok" }], structuredContent: res };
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
  name: "ios-simulator",
  version: "1.2.0",
  manager: sim,
  streamServer,
  profiler,
  dataInspector,
  ensureNativeHelpers: () => ensureNativeHelpers(activeDataDir),
  getDataDir: () => activeDataDir,
  setDataDir(dir) {
    if (!dir) return activeDataDir;
    activeDataDir = path.resolve(dir);
    profiler.setDataDir(activeDataDir);
    setNativeBinDir(path.join(activeDataDir, "bin"));
    return activeDataDir;
  },
  getToolNames: () => Array.from(registeredTools.keys()),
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
      name: "ios-simulator",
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
    if (typeof sim.stopNetworkCaptureSync === "function") {
      sim.stopNetworkCaptureSync();
    }
  },
};

function recordServerError(kind, err) {
  const detail = err?.stack || err?.message || String(err);
  const line = `[${new Date().toISOString()}] [${kind}] ${detail}\n`;
  try {
    process.stderr.write(`[ios-simulator-mcp] ${line}`);
  } catch {}
  try {
    fsSync.mkdirSync(activeDataDir, { recursive: true });
    const logPath = path.join(activeDataDir, "server-error.log");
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
      process.exit(0);
    }
  });
  process.on("unhandledRejection", (reason) => {
    recordServerError("unhandledRejection", reason);
  });

  try {
    await streamServer.start();
  } catch (err) {
    console.error("[ios-simulator-mcp] WS stream server failed to start (falling back to MCP polling):", err?.message || err);
  }
  registerUiResource();
  registerComponentSnapshotResource(server);

  const cleanup = () => {
    dataInspector.dispose();
    profiler.dispose();
  };
  process.once("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.once("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
  process.once("exit", cleanup);

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

if (isDirectCliEntry()) {
  main().catch((err) => {
    recordServerError("fatal", err);
    process.exit(1);
  });
}
