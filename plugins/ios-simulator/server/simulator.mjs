import { execFile, execFileSync, spawn } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { NetworkProxyServer, writeHostClipboard } from "./network_proxy.mjs";
import { CdpNetworkInspector, discoverMetroTargets } from "./cdp_network.mjs";
import { resolveNativeBin } from "./native_bins.mjs";

const execFileAsync = promisify(execFile);
const getSimStreamerBin = () => resolveNativeBin("sim-streamer");
const MAC_PROXY_BACKUP_PATH = path.join(os.homedir(), ".gemini", "antigravity-mobile-ca", "macos-proxy-backup.json");

const IOS_DEFAULT_PASSTHROUGH = [
  "*.icloud.com",
  "*.mzstatic.com",
  "*.apple-cloudkit.com",
  "*.push.apple.com",
  "ocsp.apple.com",
  "ocsp2.apple.com",
  "gsp-ssl.ls.apple.com",
  "mesu.apple.com",
  "configuration.apple.com",
  "xp.apple.com",
  "init.itunes.apple.com",
  "gs-loc.apple.com",
  "*.apple-dns.net",
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.sandbox.googleapis.com",
  "generativelanguage.googleapis.com",
  "oauth2.googleapis.com",
  "accounts.google.com",
];

const IOS_MAC_BYPASS_DOMAINS = [
  "localhost",
  "127.0.0.1",
  "::1",
  "*.local",
  "*.icloud.com",
  "*.apple.com",
  "*.mzstatic.com",
  "*.apple-cloudkit.com",
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.sandbox.googleapis.com",
  "generativelanguage.googleapis.com",
  "oauth2.googleapis.com",
  "accounts.google.com",
];

const IOS_NOISE_HOST_RE =
  /(^|\.)(apple\.com|icloud\.com|mzstatic\.com|apple-dns\.net|apple-cloudkit\.com|cdn-apple\.com|digicert\.com|symcb\.com|safebrowsing\.googleapis\.com|clients\d*\.google\.com|ocsp\..+)$/i;

const EXEC_ENV = {
  ...process.env,
  PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
};

export const HID_KEYCODES = {
  return: 40,
  enter: 40,
  escape: 41,
  esc: 41,
  backspace: 42,
  delete: 42,
  tab: 43,
  space: 44,
  right: 79,
  arrowright: 79,
  left: 80,
  arrowleft: 80,
  down: 81,
  arrowdown: 81,
  up: 82,
  arrowup: 82,
  a: 4,
  c: 6,
  v: 25,
  x: 27,
  z: 29,
};

function runCmd(cmd, args, opts = {}) {
  const { stdin, timeout = 30000, maxBuffer = 20 * 1024 * 1024 } = opts;
  if (stdin !== undefined) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { env: EXEC_ENV, stdio: ["pipe", "pipe", "pipe"] });
      const stdoutChunks = [];
      const stderrChunks = [];
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
        reject(new Error(`Command timed out after ${timeout}ms: ${cmd} ${args.join(" ")}`));
      }, timeout);
      child.stdout.on("data", (d) => stdoutChunks.push(d));
      child.stderr.on("data", (d) => stderrChunks.push(d));
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (timedOut) return;
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        if (code !== 0) {
          reject(new Error(stderr.trim() || stdout.trim() || `${cmd} exited with code ${code}`));
        } else {
          resolve({ stdout, stderr });
        }
      });
      child.stdin.end(stdin);
    });
  }
  return execFileAsync(cmd, args, { env: EXEC_ENV, timeout, maxBuffer });
}

function shellQuote(arg) {
  const s = String(arg);
  if (/^[A-Za-z0-9_./:@,=-]+$/.test(s)) return s;
  return "'" + s.replace(/'/g, "'\\''") + "'";
}

/**
 * Maintains a persistent `axe serve --udid <udid>` process per booted simulator
 * so tap, swipe, describe-ui, displays, and button commands execute in milliseconds.
 */
class AxeServeClient {
  constructor(udid) {
    this.udid = udid;
    this.proc = null;
    this.readyPromise = null;
    this.queue = [];
    this.buf = "";
    this.idleTimer = null;
    this.closed = false;
  }

  touchIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), 120_000);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  ensureStarted() {
    if (this.readyPromise && this.proc && !this.proc.killed && !this.closed) {
      this.touchIdle();
      return this.readyPromise;
    }
    this.closed = false;
    this.buf = "";
    this.queue = [];

    this.readyPromise = new Promise((resolve, reject) => {
      const proc = spawn("axe", ["serve", "--udid", this.udid], {
        env: EXEC_ENV,
        stdio: ["pipe", "pipe", "pipe"],
      });
      proc.stdin.on("error", () => {});
      this.proc = proc;
      let isReady = false;
      let stderrTail = "";

      const startupTimer = setTimeout(() => {
        if (!isReady) {
          this.close();
          reject(new Error(`axe serve startup timed out for ${this.udid}: ${stderrTail}`));
        }
      }, 15_000);

      proc.stderr.on("data", (d) => {
        stderrTail = (stderrTail + d.toString("utf8")).slice(-1000);
      });

      proc.stdout.on("data", (chunk) => {
        this.buf += chunk.toString("utf8");
        let idx;
        while ((idx = this.buf.indexOf("\n")) !== -1) {
          const line = this.buf.slice(0, idx).trim();
          this.buf = this.buf.slice(idx + 1);
          if (!line) continue;
          let parsed;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue;
          }
          if (!isReady && parsed.command === "serve") {
            clearTimeout(startupTimer);
            if (parsed.didError) {
              this.close();
              reject(new Error(parsed.error?.message || "axe serve failed to start"));
            } else {
              isReady = true;
              this.touchIdle();
              resolve();
            }
            continue;
          }
          const pending = this.queue.shift();
          if (pending) {
            clearTimeout(pending.timer);
            if (parsed.didError) {
              pending.reject(new Error(parsed.error?.message || JSON.stringify(parsed)));
            } else {
              pending.resolve(parsed);
            }
          }
        }
      });

      proc.on("error", (err) => {
        clearTimeout(startupTimer);
        this.failAll(err);
        if (!isReady) reject(err);
      });

      proc.on("close", (code) => {
        clearTimeout(startupTimer);
        const err = new Error(`axe serve closed (code ${code})${stderrTail ? `: ${stderrTail.trim()}` : ""}`);
        this.proc = null;
        this.readyPromise = null;
        this.failAll(err);
        if (!isReady) reject(err);
      });
    });

    return this.readyPromise;
  }

  failAll(err) {
    while (this.queue.length > 0) {
      const pending = this.queue.shift();
      clearTimeout(pending.timer);
      pending.reject(err);
    }
  }

  async send(commandLine, timeoutMs = 20_000) {
    await this.ensureStarted();
    this.touchIdle();
    return new Promise((resolve, reject) => {
      if (!this.proc || !this.proc.stdin.writable) {
        reject(new Error("axe serve stdin is not writable"));
        return;
      }
      const timer = setTimeout(() => {
        const idx = this.queue.findIndex((q) => q.timer === timer);
        if (idx !== -1) this.queue.splice(idx, 1);
        this.close();
        reject(new Error(`axe serve command timed out: ${commandLine}`));
      }, timeoutMs);
      this.queue.push({ resolve, reject, timer });
      this.proc.stdin.write(commandLine + "\n");
    });
  }

  close() {
    this.closed = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const proc = this.proc;
    this.proc = null;
    this.readyPromise = null;
    this.failAll(new Error("axe serve closed"));
    if (!proc || proc.exitCode !== null) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        done();
      }, 1500);
      proc.once("close", done);
      proc.once("exit", done);
      try {
        proc.stdin?.end();
      } catch {
        // ignore
      }
      try {
        proc.kill("SIGTERM");
      } catch {
        done();
      }
    });
  }
}

/**
 * Streams raw length-prefixed JPEG frames from `axe stream-video --format raw`
 * and keeps only the latest frame in memory. Automatically shuts down after
 * idle timeout so there is zero background CPU cost when the UI pane is closed.
 */
class FrameStream {
  constructor(udid, { fps = 12, quality = 72, scale = 0.5 } = {}) {
    this.udid = udid;
    this.fps = fps;
    this.quality = quality;
    this.scale = scale;
    this.proc = null;
    this.buf = Buffer.alloc(0);
    this.seq = 0;
    this.latestFrame = null;
    this.waiters = [];
    this.lastAccessed = Date.now();
    this.idleTimer = null;
    this.frameTimestamps = [];
    this.lastError = null;
  }

  matchesConfig({ fps, quality, scale }) {
    return this.fps === fps && this.quality === quality && this.scale === scale;
  }

  touch() {
    this.lastAccessed = Date.now();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), 6500);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  start() {
    this.touch();
    if (this.proc && !this.proc.killed) return;
    this.buf = Buffer.alloc(0);
    this.lastError = null;

    const args = [
      "stream-video",
      "--udid",
      this.udid,
      "--format",
      "raw",
      "--fps",
      String(this.fps),
      "--quality",
      String(this.quality),
      "--scale",
      String(this.scale),
    ];

    const proc = spawn("axe", args, {
      env: EXEC_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = proc;

    proc.stderr.on("data", (d) => {
      const msg = d.toString("utf8").trim();
      if (msg && /error/i.test(msg)) {
        this.lastError = msg;
      }
    });

    proc.stdout.on("data", (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      // Guard against corrupt buffer growth
      if (this.buf.length > 16 * 1024 * 1024) {
        this.buf = Buffer.alloc(0);
        return;
      }
      while (this.buf.length >= 4) {
        const len = this.buf.readUInt32BE(0);
        if (len === 0 || len > 10 * 1024 * 1024) {
          this.buf = Buffer.alloc(0);
          break;
        }
        if (this.buf.length < 4 + len) break;
        const jpeg = Buffer.from(this.buf.subarray(4, 4 + len));
        this.buf = this.buf.subarray(4 + len);
        const now = Date.now();
        this.seq += 1;
        this.frameTimestamps.push(now);
        while (this.frameTimestamps.length > 0 && now - this.frameTimestamps[0] > 2000) {
          this.frameTimestamps.shift();
        }
        const measuredFps =
          this.frameTimestamps.length >= 2
            ? Math.round(
                ((this.frameTimestamps.length - 1) * 1000) /
                  Math.max(1, now - this.frameTimestamps[0])
              )
            : this.fps;

        this.latestFrame = {
          seq: this.seq,
          base64: jpeg.toString("base64"),
          mimeType: "image/jpeg",
          byteLength: len,
          timestamp: now,
          fps: measuredFps,
        };
        this.flushWaiters();
      }
    });

    proc.on("error", (err) => {
      this.lastError = err.message;
      this.proc = null;
      this.flushWaiters();
    });

    proc.on("close", () => {
      this.proc = null;
      this.flushWaiters();
    });
  }

  flushWaiters() {
    while (this.waiters.length > 0) {
      const w = this.waiters.shift();
      clearTimeout(w.timer);
      w.resolve(this.latestFrame);
    }
  }

  async nextFrame(sinceSeq = 0, timeoutMs = 450) {
    this.start();
    if (this.latestFrame && this.latestFrame.seq > sinceSeq) {
      return this.latestFrame;
    }
    return new Promise((resolve) => {
      const waiter = {
        resolve,
        timer: setTimeout(() => {
          const idx = this.waiters.indexOf(waiter);
          if (idx !== -1) this.waiters.splice(idx, 1);
          resolve(this.latestFrame);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  stop() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.proc) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.buf = Buffer.alloc(0);
    this.flushWaiters();
  }
}

export class SimulatorManager {
  constructor() {
    this.servePool = new Map();
    this.axeLocks = new Map();
    this.describeInFlight = new Map();
    this.describeCache = new Map();
    this.streams = new Map();
    this.displayCache = new Map();
    this.deviceTypeBundleCache = null;
    this.chromeCache = new Map();
    this.activeUdid = null;
    this.axeAvailable = null;
    this.muteSwitchState = new Map();
    this.networkProxy = new NetworkProxyServer({
      defaultPassthroughHosts: IOS_DEFAULT_PASSTHROUGH,
      noiseHostRegex: IOS_NOISE_HOST_RE,
    });
    this.cdpNetwork = new CdpNetworkInspector();
    this.networkSource = "proxy"; // "proxy" | "cdp"
    this.cdpTargets = [];
    this.cdpActiveMetroPorts = [];
    this.cdpMetroPorts = [8081, 8082, 19000, 19001];
    this.networkServiceName = null;
    this.macProxyBackup = null;
    this.networkCaInstalledUdids = new Set();

    // Crash recovery: if a previous server process was killed unexpectedly while macOS proxy was active, restore it immediately
    this._recoverStaleMacProxySync();

    const cleanup = () => this.dispose();
    process.once("SIGINT", () => {
      cleanup();
      process.exit(0);
    });
    process.once("SIGTERM", () => {
      cleanup();
      process.exit(0);
    });
    process.once("exit", cleanup);
  }

  withAxeLock(udid, fn) {
    const prev = this.axeLocks.get(udid) || Promise.resolve();
    const next = prev.catch(() => {}).then(() => fn());
    this.axeLocks.set(udid, next);
    next
      .finally(() => {
        if (this.axeLocks.get(udid) === next) {
          this.axeLocks.delete(udid);
        }
      })
      .catch(() => {});
    return next;
  }

  async closeServe(udid) {
    const client = this.servePool.get(udid);
    if (!client) return;
    this.servePool.delete(udid);
    await client.close();
  }

  async runStandaloneAxe(udid, args, opts = {}) {
    return this.withAxeLock(udid, async () => {
      // AXe holds an exclusive per-simulator lock while `axe serve` is running.
      // Close the persistent serve daemon first so standalone `axe` never collides.
      await this.closeServe(udid);
      return runCmd("axe", args, opts);
    });
  }

  dispose() {
    this.stopNetworkCaptureSync();
    if (this.cdpNetwork?.ws) {
      try {
        this.cdpNetwork.ws.close();
      } catch {}
    }
    for (const client of this.servePool.values()) client.close();
    this.servePool.clear();
    for (const stream of this.streams.values()) stream.stop();
    this.streams.clear();
  }

  async hasAxe() {
    if (this.axeAvailable !== null) return this.axeAvailable;
    try {
      await runCmd("axe", ["--version"], { timeout: 5000 });
      this.axeAvailable = true;
    } catch {
      this.axeAvailable = false;
    }
    return this.axeAvailable;
  }

  getServe(udid) {
    let client = this.servePool.get(udid);
    if (!client) {
      client = new AxeServeClient(udid);
      this.servePool.set(udid, client);
    }
    return client;
  }

  stopForUdid(udid) {
    const client = this.servePool.get(udid);
    if (client) {
      client.close();
      this.servePool.delete(udid);
    }
    const stream = this.streams.get(udid);
    if (stream) {
      stream.stop();
      this.streams.delete(udid);
    }
    this.displayCache.delete(udid);
  }

  async listSimulators({ onlyBooted = false } = {}) {
    const { stdout } = await runCmd("xcrun", ["simctl", "list", "devices", "available", "-j"]);
    const raw = JSON.parse(stdout);
    const devices = [];
    for (const [runtimeId, list] of Object.entries(raw.devices || {})) {
      const runtimeMatch = runtimeId.match(/SimRuntime\.([A-Za-z]+)-([\d-]+)/);
      const platform = runtimeMatch ? runtimeMatch[1] : "iOS";
      const osVersion = runtimeMatch ? runtimeMatch[2].replace(/-/g, ".") : runtimeId;
      // Focus on iOS / iPadOS / tvOS / visionOS runtimes
      for (const dev of list) {
        if (!dev.isAvailable) continue;
        if (onlyBooted && dev.state !== "Booted") continue;
        devices.push({
          udid: dev.udid,
          name: dev.name,
          state: dev.state,
          platform,
          osVersion,
          runtime: `${platform} ${osVersion}`,
          deviceType: (dev.deviceTypeIdentifier || "").split(".").pop() || "",
          deviceTypeIdentifier: dev.deviceTypeIdentifier || "",
        });
      }
    }

    // Sort: Booted first, iOS before others, higher OS version first, iPhone before iPad
    devices.sort((a, b) => {
      if (a.state !== b.state) return a.state === "Booted" ? -1 : 1;
      if (a.platform !== b.platform) return a.platform === "iOS" ? -1 : b.platform === "iOS" ? 1 : a.platform.localeCompare(b.platform);
      const vCmp = b.osVersion.localeCompare(a.osVersion, undefined, { numeric: true });
      if (vCmp !== 0) return vCmp;
      const aPhone = a.name.startsWith("iPhone") ? 0 : 1;
      const bPhone = b.name.startsWith("iPhone") ? 0 : 1;
      if (aPhone !== bPhone) return aPhone - bPhone;
      return a.name.localeCompare(b.name);
    });

    return devices;
  }

  async getDeviceTypeBundles() {
    if (this.deviceTypeBundleCache) return this.deviceTypeBundleCache;
    try {
      const { stdout } = await runCmd("xcrun", ["simctl", "list", "devicetypes", "-j"], { timeout: 10_000 });
      const parsed = JSON.parse(stdout);
      const map = new Map();
      for (const dt of parsed.devicetypes || []) {
        if (dt.identifier && dt.bundlePath) {
          map.set(dt.identifier, dt.bundlePath);
        }
        if (dt.name && dt.bundlePath) {
          map.set(dt.name.toLowerCase(), dt.bundlePath);
        }
      }
      this.deviceTypeBundleCache = map;
      return map;
    } catch {
      return new Map();
    }
  }

  async getDeviceChrome(deviceTypeIdentifier, fallbackName = "") {
    const cacheKey = deviceTypeIdentifier || fallbackName || "default";
    if (this.chromeCache.has(cacheKey)) {
      return this.chromeCache.get(cacheKey);
    }

    const bundles = await this.getDeviceTypeBundles();
    const bundlePath =
      (deviceTypeIdentifier && bundles.get(deviceTypeIdentifier)) ||
      (fallbackName && bundles.get(fallbackName.toLowerCase())) ||
      null;

    let chrome = null;
    if (bundlePath) {
      try {
        const capPath = path.join(bundlePath, "Contents", "Resources", "capabilities.plist");
        const profPath = path.join(bundlePath, "Contents", "Resources", "profile.plist");
        const [capRes, profRes] = await Promise.all([
          runCmd("plutil", ["-convert", "json", "-o", "-", capPath], { timeout: 4000 }).catch(() => null),
          runCmd("plutil", ["-convert", "json", "-o", "-", profPath], { timeout: 4000 }).catch(() => null),
        ]);
        const caps = capRes ? JSON.parse(capRes.stdout)?.capabilities || {} : {};
        const prof = profRes ? JSON.parse(profRes.stdout) || {} : {};
        const scale = Number(prof.mainScreenScale) || 3;
        const nativeWidth = prof.mainScreenWidth ? Math.round(Number(prof.mainScreenWidth) / scale) : null;
        const nativeHeight = prof.mainScreenHeight ? Math.round(Number(prof.mainScreenHeight) / scale) : null;
        chrome = {
          cornerRadius: typeof caps.DeviceCornerRadius === "number" ? caps.DeviceCornerRadius : null,
          dynamicIsland: Boolean(caps.DeviceSupportsDynamicIsland),
          thinBezel: caps.HasThinBezel !== false,
          homeButtonType: typeof caps.HomeButtonType === "number" ? caps.HomeButtonType : 2,
          ringerSwitch: Boolean(caps["ringer-switch"]),
          actionButton: Boolean(caps.RingerButtonCapability),
          idiom: caps.idiom || (/iPad/i.test(fallbackName) ? "pad" : "phone"),
          nativeWidth,
          nativeHeight,
        };
      } catch {
        chrome = null;
      }
    }

    if (!chrome) {
      const name = String(fallbackName || deviceTypeIdentifier || "");
      const isPad = /iPad/i.test(name);
      const isSE = /\bSE\b|iPhone\s*[678]\b/i.test(name);
      chrome = {
        cornerRadius: isPad ? 24 : isSE ? 0 : /17|Air/i.test(name) ? 62 : /15|16\s*Pro/i.test(name) ? 55 : 47.33,
        dynamicIsland: !isPad && !isSE && !/16e|14\b|13\b|12\b|11\b|X/i.test(name),
        thinBezel: !isSE,
        homeButtonType: isSE ? 1 : 2,
        idiom: isPad ? "pad" : "phone",
        nativeWidth: null,
        nativeHeight: null,
      };
    }

    this.chromeCache.set(cacheKey, chrome);
    return chrome;
  }

  async resolveUdid(udidOrName, { requireBooted = true } = {}) {
    const devices = await this.listSimulators();
    const uuidRe = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

    if (udidOrName) {
      if (uuidRe.test(udidOrName)) {
        const match = devices.find((d) => d.udid.toUpperCase() === udidOrName.toUpperCase());
        if (!match) throw new Error(`Simulator UDID not found: ${udidOrName}`);
        if (requireBooted && match.state !== "Booted") {
          throw new Error(`Simulator "${match.name}" (${match.udid}) is ${match.state}. Call boot_simulator first.`);
        }
        this.activeUdid = match.udid;
        return match;
      }
      const q = udidOrName.toLowerCase();
      const exactBooted = devices.find((d) => d.state === "Booted" && d.name.toLowerCase() === q);
      if (exactBooted) {
        this.activeUdid = exactBooted.udid;
        return exactBooted;
      }
      const partialBooted = devices.find((d) => d.state === "Booted" && d.name.toLowerCase().includes(q));
      if (partialBooted) {
        this.activeUdid = partialBooted.udid;
        return partialBooted;
      }
      const anyMatch =
        devices.find((d) => d.name.toLowerCase() === q) ||
        devices.find((d) => d.name.toLowerCase().includes(q));
      if (!anyMatch) {
        throw new Error(`No simulator matching "${udidOrName}". Available: ${devices.slice(0, 8).map((d) => d.name).join(", ")}`);
      }
      if (requireBooted && anyMatch.state !== "Booted") {
        throw new Error(`Simulator "${anyMatch.name}" (${anyMatch.udid}) is ${anyMatch.state}. Call boot_simulator first.`);
      }
      this.activeUdid = anyMatch.udid;
      return anyMatch;
    }

    // Prefer remembered activeUdid if still booted
    if (this.activeUdid) {
      const current = devices.find((d) => d.udid === this.activeUdid && d.state === "Booted");
      if (current) return current;
    }

    const booted = devices.find((d) => d.state === "Booted");
    if (booted) {
      this.activeUdid = booted.udid;
      return booted;
    }

    if (!requireBooted && devices.length > 0) {
      return devices[0];
    }

    const sample = devices
      .slice(0, 5)
      .map((d) => `${d.name} (${d.runtime}) [${d.udid}]`)
      .join("; ");
    throw new Error(`No booted iOS Simulator found. Call boot_simulator first. Available devices: ${sample}`);
  }

  async bootSimulator(udidOrName) {
    const target = await this.resolveUdid(udidOrName, { requireBooted: false });
    if (target.state !== "Booted") {
      try {
        await runCmd("xcrun", ["simctl", "boot", target.udid], { timeout: 60_000 });
      } catch (err) {
        if (!/Unable to boot device in current state: Booted/i.test(err.message)) {
          throw err;
        }
      }
      // Wait for simulator boot to finish
      await runCmd("xcrun", ["simctl", "bootstatus", target.udid, "-b"], { timeout: 90_000 });
    }
    this.activeUdid = target.udid;
    this.displayCache.delete(target.udid);
    const display = await this.getDisplayInfo(target.udid).catch(() => null);
    return {
      ...target,
      state: "Booted",
      display,
    };
  }

  async shutdownSimulator(udidOrName) {
    if (udidOrName && udidOrName.toLowerCase() === "all") {
      this.dispose();
      await runCmd("xcrun", ["simctl", "shutdown", "all"], { timeout: 30_000 });
      this.activeUdid = null;
      return { shutDown: "all" };
    }
    const target = await this.resolveUdid(udidOrName, { requireBooted: false });
    this.stopForUdid(target.udid);
    if (target.state === "Booted") {
      await runCmd("xcrun", ["simctl", "shutdown", target.udid], { timeout: 30_000 });
    }
    if (this.activeUdid === target.udid) this.activeUdid = null;
    return { ...target, state: "Shutdown" };
  }

  async getDisplayInfo(udid, { forceRefresh = false } = {}) {
    const cached = this.displayCache.get(udid);
    if (!forceRefresh && cached && Date.now() - cached.ts < 3000) {
      return cached.data;
    }
    if (await this.hasAxe()) {
      try {
        const res = await this.getServe(udid).send("displays", 10_000);
        const screen = res.data?.result?.activeScreen;
        if (screen) {
          const info = {
            width: screen.width,
            height: screen.height,
            scale: screen.scale || 3,
            orientation: screen.orientation || (screen.width > screen.height ? "landscape" : "portrait"),
            rotation: screen.rotation || 0,
            name: res.data?.result?.name || "",
          };
          this.displayCache.set(udid, { ts: Date.now(), data: info });
          return info;
        }
      } catch {
        // Fallback to direct axe displays (closing axe serve first to avoid lock contention)
        try {
          const { stdout } = await this.runStandaloneAxe(udid, ["--output", "json", "displays", "--udid", udid], { timeout: 10_000 });
          const parsed = JSON.parse(stdout);
          const screen = parsed.data?.result?.activeScreen;
          if (screen) {
            const info = {
              width: screen.width,
              height: screen.height,
              scale: screen.scale || 3,
              orientation: screen.orientation || "portrait",
              rotation: screen.rotation || 0,
              name: parsed.data?.result?.name || "",
            };
            this.displayCache.set(udid, { ts: Date.now(), data: info });
            return info;
          }
        } catch {
          // ignore
        }
      }
    }
    return { width: 393, height: 852, scale: 3, orientation: "portrait", rotation: 0, name: "" };
  }

  async getLiveFrame(udid, { sinceSeq = 0, fps = 12, quality = 72, scale = 0.48, timeoutMs = 450 } = {}) {
    const display = await this.getDisplayInfo(udid);

    if (await this.hasAxe()) {
      let stream = this.streams.get(udid);
      if (stream && !stream.matchesConfig({ fps, quality, scale })) {
        stream.stop();
        stream = null;
      }
      if (!stream) {
        // Stop streams for other UDIDs to avoid unnecessary CPU load
        for (const [otherUdid, otherStream] of this.streams.entries()) {
          if (otherUdid !== udid) {
            otherStream.stop();
            this.streams.delete(otherUdid);
          }
        }
        stream = new FrameStream(udid, { fps, quality, scale });
        this.streams.set(udid, stream);
      }

      const frame = await stream.nextFrame(sinceSeq, timeoutMs);
      if (frame) {
        return {
          unchanged: frame.seq === sinceSeq,
          seq: frame.seq,
          dataUrl: frame.seq === sinceSeq ? undefined : `data:${frame.mimeType};base64,${frame.base64}`,
          byteLength: frame.byteLength,
          fps: frame.fps,
          display,
        };
      }
    }

    // Fallback: single simctl screenshot
    const shot = await this.captureScreenshot(udid, { format: "jpeg" });
    return {
      unchanged: false,
      seq: sinceSeq + 1,
      dataUrl: `data:${shot.mimeType};base64,${shot.base64}`,
      byteLength: shot.byteLength,
      fps: 2,
      display,
    };
  }

  stopStream(udid) {
    if (udid) {
      const s = this.streams.get(udid);
      if (s) {
        s.stop();
        this.streams.delete(udid);
      }
    } else {
      for (const s of this.streams.values()) s.stop();
      this.streams.clear();
    }
  }

  async captureScreenshot(udid, { format = "jpeg", savePath, maxWidth = 760 } = {}) {
    const display = await this.getDisplayInfo(udid);
    const fmt = format === "png" ? "png" : "jpeg";
    const tmpFile = path.join(os.tmpdir(), `agy-sim-shot-${Date.now()}-${Math.random().toString(36).slice(2)}.${fmt}`);

    try {
      await runCmd("xcrun", ["simctl", "io", udid, "screenshot", `--type=${fmt}`, tmpFile], { timeout: 15_000 });
      const rot = (((Number(display?.rotation) || 0) % 360) + 360) % 360;
      if (rot === 90 || rot === 180 || rot === 270) {
        try {
          let shouldRotate = rot === 180;
          if (!shouldRotate) {
            const { stdout: dimsOut } = await runCmd("sips", ["-g", "pixelWidth", "-g", "pixelHeight", tmpFile], {
              timeout: 5_000,
            });
            const pw = Number(dimsOut.match(/pixelWidth:\s*(\d+)/)?.[1] || 0);
            const ph = Number(dimsOut.match(/pixelHeight:\s*(\d+)/)?.[1] || 0);
            // simctl io screenshot emits the raw physical portrait framebuffer when rotated 90/270
            shouldRotate = pw > 0 && ph > 0 && pw < ph;
          }
          if (shouldRotate) {
            await runCmd("sips", ["-r", String(rot), tmpFile], { timeout: 10_000 });
          }
        } catch {
          // keep original if sips rotation fails
        }
      }
      if (savePath) {
        await fs.mkdir(path.dirname(savePath), { recursive: true });
        await fs.copyFile(tmpFile, savePath);
      }
      // Resize copy for model efficiency so image payload stays crisp and fast (< 250KB)
      let readPath = tmpFile;
      const resizedFile = `${tmpFile}.resized.${fmt}`;
      if (maxWidth && maxWidth > 0) {
        try {
          await runCmd("sips", ["-Z", String(maxWidth), tmpFile, "--out", resizedFile], { timeout: 10_000 });
          readPath = resizedFile;
        } catch {
          readPath = tmpFile;
        }
      }
      const data = await fs.readFile(readPath);
      await fs.rm(resizedFile, { force: true }).catch(() => {});
      return {
        base64: data.toString("base64"),
        mimeType: fmt === "png" ? "image/png" : "image/jpeg",
        byteLength: data.length,
        display,
        savedPath: savePath || null,
      };
    } finally {
      await fs.rm(tmpFile, { force: true }).catch(() => {});
    }
  }

  _isScrollBarNode(node, boundsW, boundsH) {
    const role = node.role || node.type || "";
    const roleDesc = node.role_description || "";
    const label = String(node.AXLabel || node.title || "");
    const id = node.AXUniqueId;
    const frame = node.frame || {};
    const x = Math.round(frame.x || 0);
    const y = Math.round(frame.y || 0);
    const w = Math.round(frame.width || 0);
    const h = Math.round(frame.height || 0);

    if (/ScrollBar|ScrollIndicator/i.test(role)) return true;
    if (/scroll\s*bar|scroll\s*indicator|thanh\s*cuộn/i.test(roleDesc)) return true;
    if (/scroll\s*bar|scroll\s*indicator|thanh\s*cuộn/i.test(label)) return true;

    // iOS UIKit/SwiftUI exposes ScrollView indicators as AXSlider strips along right/bottom edges
    if (/Slider/i.test(role) && !id) {
      if (w <= 36 && h > boundsH * 0.25 && x >= boundsW - 44) return true;
      if (h <= 36 && w > boundsW * 0.25 && y >= boundsH - 160 && /%$/.test(String(node.AXValue || ""))) return true;
    }

    if (!label && !id && !node.AXValue) {
      if (w <= 22 && h > boundsH * 0.22 && x >= boundsW - 30) return true;
      if (h <= 16 && w > boundsW * 0.22 && y >= boundsH - 26) return true;
    }
    return false;
  }

  /**
   * Single O(N) bottom-up pass collecting up to `limit` unique descendant text snippets per node.
   * Replaces repeated top-down `_collectDescendantTexts` walks that were O(N * depth) on deep WebView trees.
   */
  _buildDescendantTextsMap(nodes, limit = 6) {
    const map = new WeakMap();
    const visit = (node) => {
      if (!node || typeof node !== "object") return [];
      const collected = [];
      const seen = new Set();
      const children = Array.isArray(node.children) ? node.children : [];
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!child || typeof child !== "object") continue;
        const childDesc = visit(child);
        if (collected.length >= limit) continue;

        const rawLabel = String(child.AXLabel || child.title || "");
        if (!/scroll\s*bar|scroll\s*indicator|thanh\s*cuộn/i.test(rawLabel)) {
          const txt = rawLabel || (typeof child.AXValue === "string" ? child.AXValue : null);
          if (txt) {
            const clean = String(txt).replace(/\s+/g, " ").trim();
            if (clean) {
              const snippet = clean.length > 60 ? clean.slice(0, 57) + "…" : clean;
              if (!seen.has(snippet)) {
                seen.add(snippet);
                collected.push(snippet);
              }
            }
          }
        }

        for (let j = 0; j < childDesc.length && collected.length < limit; j++) {
          const s = childDesc[j];
          if (!seen.has(s)) {
            seen.add(s);
            collected.push(s);
          }
        }
      }
      map.set(node, collected);
      return collected;
    };
    if (Array.isArray(nodes)) {
      for (let i = 0; i < nodes.length; i++) visit(nodes[i]);
    }
    return map;
  }

  _collectDescendantTexts(node, out = [], limit = 6) {
    if (!node || out.length >= limit) return out;
    const children = Array.isArray(node.children) ? node.children : [];
    for (const child of children) {
      if (out.length >= limit) break;
      if (!child || typeof child !== "object") continue;
      const rawLabel = String(child.AXLabel || child.title || "");
      if (/scroll\s*bar|scroll\s*indicator|thanh\s*cuộn/i.test(rawLabel)) continue;
      const txt = rawLabel || (typeof child.AXValue === "string" ? child.AXValue : null);
      if (txt) {
        const clean = String(txt).replace(/\s+/g, " ").trim();
        if (clean && !out.includes(clean)) {
          out.push(clean.length > 60 ? clean.slice(0, 57) + "…" : clean);
        }
      }
      if (out.length < limit && Array.isArray(child.children) && child.children.length > 0) {
        this._collectDescendantTexts(child, out, limit);
      }
    }
    return out;
  }

  _nodeCrumb(node) {
    const role = (node.role || node.type || "Element").replace(/^AX/, "");
    const rawId = node.AXUniqueId ? String(node.AXUniqueId).split("?")[0] : "";
    const label = node.AXLabel || node.title;
    if (rawId) return `${role}#${rawId.length > 28 ? rawId.slice(0, 25) + "…" : rawId}`;
    if (label) {
      const short = String(label).replace(/\s+/g, " ").trim();
      return `${role} "${short.length > 26 ? short.slice(0, 23) + "…" : short}"`;
    }
    return role;
  }

  flattenAccessibilityTree(nodes, display = null, { includePaths = true } = {}) {
    const out = [];
    if (!Array.isArray(nodes)) {
      return { elements: out, appName: null, screenTitle: null, treeBounds: null, webNodeCount: 0 };
    }

    let appName = null;
    let screenTitle = null;
    let treeBounds = null;
    let webNodeCount = 0;

    // Infer root bounds and appName from top-level AXApplication node(s)
    for (const root of nodes) {
      if (!root || typeof root !== "object") continue;
      if (!appName && (/Application/i.test(root.role || root.type || ""))) {
        appName = root.AXLabel || root.title || null;
      }
      if (!treeBounds && root.frame?.width > 0 && root.frame?.height > 0) {
        treeBounds = {
          width: Math.round(root.frame.width),
          height: Math.round(root.frame.height),
        };
      }
    }

    const boundsW = treeBounds?.width || display?.width || 402;
    const boundsH = treeBounds?.height || display?.height || 874;
    const screenArea = Math.max(1, boundsW * boundsH);

    // Precompute descendant texts in a single O(N) bottom-up pass
    const descTextsMap = this._buildDescendantTextsMap(nodes, 6);

    const interactiveRoleRe =
      /Button|TextField|SecureTextField|TextArea|SearchField|Switch|Slider|Link|Tab|TabGroup|Cell|CheckBox|RadioButton|SegmentedControl|Alert|Sheet|PopUpButton|MenuButton|Picker|Stepper|WebArea/i;
    const containerRoleRe =
      /Cell|Row|Card|Group|List|Table|Collection|ScrollArea|NavigationBar|Toolbar|TabBar|TabGroup|SegmentedControl|Alert|Sheet|Dialog|Form|Section|Header|Footer/i;
    const webAreaRoleRe = /WebArea/i;

    const seenExact = new Set();

    const walk = (list, depth, parentIndex, crumbPath, inWebArea) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const node = list[i];
        if (!node || typeof node !== "object") continue;
        const role = node.role || node.type || "";
        const isWebArea = webAreaRoleRe.test(role);
        const childInWeb = inWebArea || isWebArea;
        const roleDesc = node.role_description || "";
        const subrole = node.subrole || "";
        const rawLabel = node.AXLabel || node.title || null;
        const label = rawLabel !== null && rawLabel !== undefined ? String(rawLabel).trim() || null : null;
        const id = node.AXUniqueId ? String(node.AXUniqueId).trim() || null : null;
        const value =
          node.AXValue !== undefined && node.AXValue !== null && node.AXValue !== ""
            ? String(node.AXValue)
            : null;
        const help = node.help ? String(node.help).trim() || null : null;
        const traits = Array.isArray(node.traits)
          ? node.traits.filter((t) => typeof t === "string" && t.trim())
          : [];
        const customActions = Array.isArray(node.custom_actions)
          ? node.custom_actions.filter((a) => typeof a === "string" && a.trim())
          : [];

        const frame = node.frame || {};
        const x = Math.round(frame.x || 0);
        const y = Math.round(frame.y || 0);
        const w = Math.round(frame.width || 0);
        const h = Math.round(frame.height || 0);
        const area = w * h;

        const isVisible =
          w >= 4 &&
          h >= 4 &&
          x + w > 1 &&
          y + h > 1 &&
          x < boundsW - 1 &&
          y < boundsH - 1;

        // Filter out noisy iOS scrollbars & edge scroll indicators (including AXSlider scrollbars)
        const isScrollBar = this._isScrollBarNode(node, boundsW, boundsH);

        if (
          !screenTitle &&
          label &&
          isVisible &&
          !isScrollBar &&
          y < boundsH * 0.28 &&
          (/Heading/i.test(role) || traits.some((t) => /header/i.test(t)))
        ) {
          screenTitle = label;
        }

        const isRootFullScreen =
          /Application|Window|Group|ScrollArea|WebArea/i.test(role) &&
          area >= screenArea * 0.92;

        const hasDirectInfo = Boolean(label || id || value || help || customActions.length > 0);
        const isInteractiveRole = interactiveRoleRe.test(role);
        const childTexts = !label && !value ? descTextsMap.get(node) || [] : [];

        // Keep meaningful visual containers (rows/cards/sections) so "↑ Parent" works cleanly
        const isMeaningfulContainer =
          !isRootFullScreen &&
          containerRoleRe.test(role) &&
          area < screenArea * 0.85 &&
          area >= 400 &&
          childTexts.length >= 2;

        const shouldEmit =
          isVisible &&
          !isScrollBar &&
          !isRootFullScreen &&
          (hasDirectInfo || isInteractiveRole || isMeaningfulContainer);

        let nextParentIndex = parentIndex;
        let nextCrumbs = crumbPath;

        if (shouldEmit) {
          // Deduplicate redundant wrappers with identical bounds + identical identity
          const parentEl = parentIndex !== null ? out[parentIndex] : null;
          const sameFrameAsParent =
            parentEl &&
            Math.abs(parentEl.frame.x - x) <= 1 &&
            Math.abs(parentEl.frame.y - y) <= 1 &&
            Math.abs(parentEl.frame.width - w) <= 2 &&
            Math.abs(parentEl.frame.height - h) <= 2;

          const dedupKey = `${x},${y},${w},${h}|${role}|${label || ""}|${id || ""}|${value || ""}`;
          const isRedundantWrapper =
            seenExact.has(dedupKey) ||
            (sameFrameAsParent && !id && !label && !value && !isInteractiveRole);

          if (!isRedundantWrapper) {
            seenExact.add(dedupKey);
            const visLeft = Math.max(0, x);
            const visTop = Math.max(0, y);
            const visRight = Math.min(boundsW, x + w);
            const visBottom = Math.min(boundsH, y + h);
            const cx = Math.round((visLeft + visRight) / 2);
            const cy = Math.round((visTop + visBottom) / 2);

            let compactPath;
            if (includePaths) {
              const crumb = this._nodeCrumb(node);
              const fullPath = [...crumbPath, crumb];
              compactPath = fullPath.length > 5 ? fullPath.slice(fullPath.length - 5) : fullPath;
              nextCrumbs = fullPath;
            }

            const index = out.length;
            if (inWebArea) webNodeCount++;
            out.push({
              index,
              parentIndex,
              role,
              source: inWebArea ? "webview" : "native",
              ...(isWebArea ? { hasWebViewDom: true } : {}),
              subrole: subrole || undefined,
              roleDescription: roleDesc || undefined,
              label: label || undefined,
              id: id || undefined,
              value: value || undefined,
              help: help || undefined,
              traits: traits.length > 0 ? traits : undefined,
              customActions: customActions.length > 0 ? customActions : undefined,
              childTexts: !label && !value && childTexts.length > 0 ? childTexts : undefined,
              enabled: node.enabled !== false,
              frame: { x, y, width: w, height: h },
              cx,
              cy,
              depth,
              ...(compactPath ? { path: compactPath } : {}),
            });
            nextParentIndex = index;
          }
        } else if (includePaths && (label || id || /Application|NavigationBar|TabBar|ScrollArea|Alert|Sheet/i.test(role))) {
          nextCrumbs = [...crumbPath, this._nodeCrumb(node)];
        }

        if (Array.isArray(node.children) && node.children.length > 0) {
          walk(node.children, depth + 1, nextParentIndex, nextCrumbs, childInWeb);
        }
      }
    };

    walk(nodes, 0, null, [], false);

    // O(N) collapse of empty unlabeled wrapper containers that share the exact same frame
    // as a real emitted child (e.g. SwiftUI AXGroup wrapping a single AXButton of identical size).
    const sameFrame = (a, b) =>
      Math.abs(a.frame.x - b.frame.x) <= 2 &&
      Math.abs(a.frame.y - b.frame.y) <= 2 &&
      Math.abs(a.frame.width - b.frame.width) <= 3 &&
      Math.abs(a.frame.height - b.frame.height) <= 3;

    const childrenByParent = new Map();
    for (let i = 0; i < out.length; i++) {
      const p = out[i].parentIndex;
      if (p !== null && p !== undefined) {
        let arr = childrenByParent.get(p);
        if (!arr) {
          arr = [];
          childrenByParent.set(p, arr);
        }
        arr.push(out[i]);
      }
    }

    const meaningfulChildRe = /Button|TextField|Heading|StaticText|TabGroup|SegmentedControl/i;
    const plainWrapperRe = /^AX?(Group|Heading)$/i;
    const dropSet = new Set();

    for (let i = 0; i < out.length; i++) {
      const el = out[i];
      if (el.label || el.id || el.value || el.help || !plainWrapperRe.test(el.role || "")) continue;
      const kids = childrenByParent.get(i);
      if (!kids || kids.length === 0) continue;
      for (let j = 0; j < kids.length; j++) {
        const child = kids[j];
        if (
          sameFrame(el, child) &&
          Boolean(child.label || child.id || child.value || meaningfulChildRe.test(child.role || ""))
        ) {
          dropSet.add(i);
          break;
        }
      }
    }

    if (dropSet.size > 0) {
      const remap = new Map();
      const filtered = [];
      for (let i = 0; i < out.length; i++) {
        if (dropSet.has(i)) continue;
        remap.set(i, filtered.length);
        filtered.push(out[i]);
      }
      for (let i = 0; i < filtered.length; i++) {
        const el = filtered[i];
        let p = el.parentIndex;
        while (p !== null && p !== undefined && dropSet.has(p)) {
          p = out[p]?.parentIndex ?? null;
        }
        el.parentIndex = p !== null && p !== undefined && remap.has(p) ? remap.get(p) : null;
        el.index = remap.get(el.index);
      }
      return { elements: filtered, appName, screenTitle, treeBounds, webNodeCount };
    }

    return { elements: out, appName, screenTitle, treeBounds, webNodeCount };
  }

  flattenFullAccessibilityTree(nodes, display = null, { includePaths = false } = {}) {
    const out = [];
    if (!Array.isArray(nodes)) return out;
    let boundsW = display?.width || 402;
    let boundsH = display?.height || 874;
    for (const root of nodes) {
      if (root?.frame?.width > 0 && root?.frame?.height > 0) {
        boundsW = Math.round(root.frame.width);
        boundsH = Math.round(root.frame.height);
        break;
      }
    }

    const webAreaRoleRe = /WebArea/i;

    const walk = (list, depth, parentIndex, crumbPath, inWebArea) => {
      if (!Array.isArray(list)) return;
      for (let i = 0; i < list.length; i++) {
        const node = list[i];
        if (!node || typeof node !== "object") continue;
        const role = node.role || node.type || "AXElement";
        const isWebArea = webAreaRoleRe.test(role);
        const childInWeb = inWebArea || isWebArea;
        const roleDesc = node.role_description || "";
        const subrole = node.subrole || "";
        const rawLabel = node.AXLabel || node.title || null;
        const label = rawLabel !== null && rawLabel !== undefined ? String(rawLabel).trim() || null : null;
        const id = node.AXUniqueId ? String(node.AXUniqueId).trim() || null : null;
        const value =
          node.AXValue !== undefined && node.AXValue !== null && node.AXValue !== ""
            ? String(node.AXValue)
            : null;
        const help = node.help ? String(node.help).trim() || null : null;
        const traits = Array.isArray(node.traits)
          ? node.traits.filter((t) => typeof t === "string" && t.trim())
          : [];
        const customActions = Array.isArray(node.custom_actions)
          ? node.custom_actions.filter((a) => typeof a === "string" && a.trim())
          : [];
        const frame = node.frame || {};
        const x = Math.round(frame.x || 0);
        const y = Math.round(frame.y || 0);
        const w = Math.round(frame.width || 0);
        const h = Math.round(frame.height || 0);
        const visLeft = Math.max(0, x);
        const visTop = Math.max(0, y);
        const visRight = Math.min(boundsW, x + w);
        const visBottom = Math.min(boundsH, y + h);
        const cx = Math.round((visLeft + visRight) / 2);
        const cy = Math.round((visTop + visBottom) / 2);

        let fullPath = crumbPath;
        let compactPath;
        if (includePaths) {
          const crumb = this._nodeCrumb(node);
          fullPath = [...crumbPath, crumb];
          compactPath = fullPath.length > 6 ? fullPath.slice(fullPath.length - 6) : fullPath;
        }

        const index = out.length;
        out.push({
          index,
          parentIndex,
          role,
          source: inWebArea ? "webview" : "native",
          ...(isWebArea ? { hasWebViewDom: true } : {}),
          subrole: subrole || undefined,
          roleDescription: roleDesc || undefined,
          label: label || undefined,
          id: id || undefined,
          value: value || undefined,
          help: help || undefined,
          traits: traits.length > 0 ? traits : undefined,
          customActions: customActions.length > 0 ? customActions : undefined,
          enabled: node.enabled !== false,
          frame: { x, y, width: w, height: h },
          cx,
          cy,
          depth,
          ...(compactPath ? { path: compactPath } : {}),
        });

        if (Array.isArray(node.children) && node.children.length > 0) {
          walk(node.children, depth + 1, index, fullPath, childInWeb);
        }
      }
    };

    walk(nodes, 0, null, [], false);
    return out;
  }

  async describeUI(
    udid,
    { mode = "compact", x, y, view = "reading", web = false, includeFull = false, minimalKeys = false } = {}
  ) {
    if (!(await this.hasAxe())) {
      throw new Error("AXe CLI is required for describe_ui. Install with: brew install cameroncooke/axe/axe");
    }
    if (!udid) {
      const target = await this.resolveUdid(udid);
      udid = target.udid;
    }

    if (mode === "point" && x !== undefined && y !== undefined) {
      const [display, { stdout }] = await Promise.all([
        this.getDisplayInfo(udid),
        this.runStandaloneAxe(udid, ["describe-ui", "--point", `${x},${y}`, "--udid", udid]),
      ]);
      return { mode, display, raw: JSON.parse(stdout) };
    }

    if (mode === "agent") {
      const args = ["describe-ui", "--agent", "--view", view, "--udid", udid];
      if (web) args.push("--web");
      const [display, { stdout }] = await Promise.all([
        this.getDisplayInfo(udid),
        this.runStandaloneAxe(udid, args),
      ]);
      return { mode, display, snapshot: JSON.parse(stdout) };
    }

    // Single-flight coalescing + 200ms burst cache for rapid UI refreshes
    const cacheKey = `${udid}:${mode}:${minimalKeys ? 1 : 0}:${includeFull ? 1 : 0}`;
    const cached = this.describeCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 200) {
      return cached.result;
    }
    if (this.describeInFlight.has(cacheKey)) {
      return this.describeInFlight.get(cacheKey);
    }

    const work = (async () => {
      const t0 = Date.now();
      let usedMinimalKeys = Boolean(minimalKeys);

      const fetchTree = async () => {
        const serveCmd = minimalKeys ? "describe-ui --minimal-keys" : "describe-ui";
        try {
          const res = await this.getServe(udid).send(serveCmd, 15_000);
          const t = res.data?.result?.elements || res.data?.result || res.data;
          if (Array.isArray(t)) return t;
        } catch (err) {
          // Graceful fallback if an older AXe version doesn't support --minimal-keys
          if (minimalKeys && /unknown|unrecognized|flag|option/i.test(String(err?.message || ""))) {
            usedMinimalKeys = false;
            try {
              const res2 = await this.getServe(udid).send("describe-ui", 15_000);
              const t2 = res2.data?.result?.elements || res2.data?.result || res2.data;
              if (Array.isArray(t2)) return t2;
            } catch {
              // fall through to standalone
            }
          }
        }
        const standaloneArgs = usedMinimalKeys
          ? ["describe-ui", "--minimal-keys", "--udid", udid]
          : ["describe-ui", "--udid", udid];
        try {
          const { stdout } = await this.runStandaloneAxe(udid, standaloneArgs);
          return JSON.parse(stdout);
        } catch (err) {
          if (usedMinimalKeys) {
            usedMinimalKeys = false;
            const { stdout } = await this.runStandaloneAxe(udid, ["describe-ui", "--udid", udid]);
            return JSON.parse(stdout);
          }
          throw err;
        }
      };

      // Run display info lookup and AXe describe-ui in parallel
      const [display, tree] = await Promise.all([this.getDisplayInfo(udid), fetchTree()]);

      if (mode === "full") {
        return { mode, display, tree, inspectMeta: { source: "ios-ax", minimalKeys: usedMinimalKeys, elapsedMs: Date.now() - t0 } };
      }

      // Omit redundant per-node `path` arrays on interactive UI inspect (reconstructed lazily from parentIndex)
      const includePaths = !includeFull;
      const { elements, appName, screenTitle, treeBounds, webNodeCount } = this.flattenAccessibilityTree(tree, display, {
        includePaths,
      });
      const effectiveDisplay =
        treeBounds && treeBounds.width > 0 && treeBounds.height > 0
          ? {
              ...display,
              width: treeBounds.width,
              height: treeBounds.height,
              orientation: treeBounds.width > treeBounds.height ? "landscape" : "portrait",
            }
          : display;

      const fullElements = includeFull
        ? this.flattenFullAccessibilityTree(tree, effectiveDisplay, { includePaths: false })
        : undefined;

      const result = {
        mode: "compact",
        display: effectiveDisplay,
        appName: appName || undefined,
        screenTitle: screenTitle || undefined,
        elementCount: elements.length,
        elements,
        ...(fullElements ? { fullElements } : {}),
        inspectMeta: {
          source: webNodeCount > 0 ? "ios-hybrid-ax" : "ios-ax",
          minimalKeys: usedMinimalKeys,
          elapsedMs: Date.now() - t0,
          webNodeCount,
        },
      };

      this.describeCache.set(cacheKey, { result, ts: Date.now() });
      return result;
    })();

    this.describeInFlight.set(cacheKey, work);
    try {
      return await work;
    } finally {
      if (this.describeInFlight.get(cacheKey) === work) {
        this.describeInFlight.delete(cacheKey);
      }
    }
  }

  async tap(udid, { x, y, label, id, value, elementType, waitTimeout, count, hold, touches } = {}) {
    if (!(await this.hasAxe())) {
      throw new Error("AXe CLI is required for tap. Install with: brew install cameroncooke/axe/axe");
    }
    const args = ["tap"];
    if (x !== undefined && y !== undefined) {
      args.push("-x", String(Math.round(x)), "-y", String(Math.round(y)));
    } else if (id) {
      args.push("--id", id);
    } else if (label) {
      args.push("--label", label);
    } else if (value) {
      args.push("--value", value);
    } else {
      throw new Error("tap requires either (x, y) coordinates or one of label, id, value");
    }

    if (elementType) args.push("--element-type", elementType);
    if (waitTimeout !== undefined && waitTimeout > 0) args.push("--wait-timeout", String(waitTimeout));
    if (count !== undefined && count > 1) args.push("--count", String(count));
    if (hold !== undefined && hold > 0) args.push("--hold", String(hold));
    if (touches !== undefined && touches > 1) args.push("--touches", String(touches));

    // Fast path through axe serve for simple coordinate/ASCII selectors
    const isSimple = args.every((a) => !/[\r\n]/.test(a));
    if (isSimple) {
      try {
        const cmdLine = args.map(shellQuote).join(" ");
        const res = await this.getServe(udid).send(cmdLine, Math.max(15_000, ((waitTimeout || 0) + 10) * 1000));
        return res.data?.result || { ok: true };
      } catch (err) {
        // If selector failed legitimately (element not found), rethrow instead of retrying
        if (/not found|no element|timed out waiting/i.test(err.message)) throw err;
      }
    }

    const { stdout } = await this.runStandaloneAxe(udid, ["--output", "json", ...args, "--udid", udid], {
      timeout: Math.max(20_000, ((waitTimeout || 0) + 12) * 1000),
    });
    try {
      return JSON.parse(stdout).data?.result || { ok: true };
    } catch {
      return { ok: true, output: stdout.trim() };
    }
  }

  async swipe(udid, opts = {}) {
    if (!(await this.hasAxe())) {
      throw new Error("AXe CLI is required for swipe. Install with: brew install cameroncooke/axe/axe");
    }
    const {
      gesture,
      startX,
      startY,
      endX,
      endY,
      duration,
      distance,
      scale,
      x,
      y,
      untilLabel,
      untilId,
      maxSwipes,
      insideLabel,
      insideId,
    } = opts;

    if (gesture) {
      const args = ["gesture", gesture];
      if (duration !== undefined) args.push("--duration", String(duration));
      if (distance !== undefined) args.push("--distance", String(distance));
      if (scale !== undefined) args.push("--scale", String(scale));
      if (x !== undefined) args.push("-x", String(Math.round(x)));
      if (y !== undefined) args.push("-y", String(Math.round(y)));
      if (untilLabel) args.push("--until-label", untilLabel);
      if (untilId) args.push("--until-id", untilId);
      if (maxSwipes !== undefined) args.push("--max-swipes", String(maxSwipes));
      if (insideLabel) args.push("--inside-label", insideLabel);
      if (insideId) args.push("--inside-id", insideId);

      try {
        const res = await this.getServe(udid).send(args.map(shellQuote).join(" "), 30_000);
        return res.data?.result || { ok: true, gesture };
      } catch (err) {
        if (/not found|invalid/i.test(err.message)) throw err;
        const { stdout } = await this.runStandaloneAxe(udid, ["--output", "json", ...args, "--udid", udid], { timeout: 30_000 });
        return { ok: true, gesture, output: stdout.trim() };
      }
    }

    if (startX === undefined || startY === undefined || endX === undefined || endY === undefined) {
      throw new Error("swipe requires either gesture preset or startX, startY, endX, endY");
    }

    const args = [
      "swipe",
      "--start-x",
      String(Math.round(startX)),
      "--start-y",
      String(Math.round(startY)),
      "--end-x",
      String(Math.round(endX)),
      "--end-y",
      String(Math.round(endY)),
    ];
    if (duration !== undefined) args.push("--duration", String(duration));
    if (untilLabel) args.push("--until-label", untilLabel);
    if (untilId) args.push("--until-id", untilId);
    if (maxSwipes !== undefined) args.push("--max-swipes", String(maxSwipes));

    try {
      const res = await this.getServe(udid).send(args.map(shellQuote).join(" "), 25_000);
      return res.data?.result || { ok: true };
    } catch {
      const { stdout } = await this.runStandaloneAxe(udid, ["--output", "json", ...args, "--udid", udid], { timeout: 25_000 });
      return { ok: true, output: stdout.trim() };
    }
  }

  async typeText(udid, { text, key, keycode, modifiers, layout, clearFirst = false, pressReturn = false } = {}) {
    if (!(await this.hasAxe())) {
      throw new Error("AXe CLI is required for type_text. Install with: brew install cameroncooke/axe/axe");
    }

    if (clearFirst) {
      // Cmd+A (modifier 227 + key 4), then Backspace (42)
      await this.pressKeyCombo(udid, [227], 4).catch(() => {});
      await this.pressKey(udid, 42).catch(() => {});
    }

    if (text !== undefined && text !== "") {
      const hasNewline = /[\r\n]/.test(text);
      let typedViaServe = false;
      if (!hasNewline && text.length <= 512) {
        const serveArgs = ["type"];
        if (layout) serveArgs.push("--layout", layout);
        serveArgs.push(text);
        try {
          await this.getServe(udid).send(serveArgs.map(shellQuote).join(" "), 20_000);
          typedViaServe = true;
        } catch (err) {
          // If the simulator keyboard layout lacks a key for Unicode/Vietnamese text,
          // surface immediately instead of spawning a colliding standalone axe process.
          if (/layout|cannot type|character|unsupported|no key/i.test(err.message)) {
            throw err;
          }
        }
      }
      if (!typedViaServe) {
        const args = ["type", "--stdin", "--udid", udid];
        if (layout) args.push("--layout", layout);
        await this.runStandaloneAxe(udid, args, { stdin: text, timeout: 20_000 });
      }
    }

    if (key !== undefined || keycode !== undefined) {
      const code = keycode !== undefined ? Number(keycode) : HID_KEYCODES[String(key).toLowerCase()];
      if (code === undefined || Number.isNaN(code)) {
        throw new Error(`Unknown key "${key}". Supported names: ${Object.keys(HID_KEYCODES).join(", ")} or HID keycode 0-255.`);
      }
      if (Array.isArray(modifiers) && modifiers.length > 0) {
        await this.pressKeyCombo(udid, modifiers, code);
      } else {
        await this.pressKey(udid, code);
      }
    }

    if (pressReturn) {
      await this.pressKey(udid, 40);
    }

    return { ok: true };
  }

  async pressKey(udid, keycode, duration) {
    const args = ["key", String(keycode)];
    if (duration !== undefined) args.push("--duration", String(duration));
    try {
      const res = await this.getServe(udid).send(args.join(" "), 10_000);
      return res.data?.result || { ok: true };
    } catch {
      await this.runStandaloneAxe(udid, [...args, "--udid", udid], { timeout: 10_000 });
      return { ok: true };
    }
  }

  async pressKeyCombo(udid, modifiers, keycode) {
    const args = ["key-combo", "--modifiers", modifiers.join(","), "--key", String(keycode)];
    try {
      const res = await this.getServe(udid).send(args.join(" "), 10_000);
      return res.data?.result || { ok: true };
    } catch {
      await this.runStandaloneAxe(udid, [...args, "--udid", udid], { timeout: 10_000 });
      return { ok: true };
    }
  }

  async pressButton(udid, { button, duration } = {}) {
    const key = String(button || "").toLowerCase();
    const hidSpecs = {
      "volume-up": { kind: "hid", page: 0x0c, usage: 0xe9, defaultHoldMs: 60 },
      volup: { kind: "hid", page: 0x0c, usage: 0xe9, defaultHoldMs: 60 },
      "volume-down": { kind: "hid", page: 0x0c, usage: 0xea, defaultHoldMs: 60 },
      voldown: { kind: "hid", page: 0x0c, usage: 0xea, defaultHoldMs: 60 },
      action: { kind: "hid", page: 0x0b, usage: 0x2d, defaultHoldMs: 700 },
      "ringer-button": { kind: "hid", page: 0x0b, usage: 0x2d, defaultHoldMs: 700 },
      mute: { kind: "switch", page: 0x0b, usage: 0x2e },
      ringer: { kind: "switch", page: 0x0b, usage: 0x2e },
      "ringer-switch": { kind: "switch", page: 0x0b, usage: 0x2e },
    };
    const spec = hidSpecs[key];
    if (spec) {
      const streamerBin = getSimStreamerBin();
      if (!streamerBin) {
        throw new Error("Native sim-streamer binary not found. Run build-native.sh or install AXe (`brew install cameroncooke/axe/axe`).");
      }
      if (spec.kind === "switch") {
        const nextMuted = !this.muteSwitchState.get(udid);
        this.muteSwitchState.set(udid, nextMuted);
        await runCmd(streamerBin, [
          "--udid",
          udid,
          "--hid-op",
          String(spec.page),
          String(spec.usage),
          String(nextMuted ? 1 : 2),
        ]);
        return { ok: true, button: key, muted: nextMuted, nativeHid: true };
      }
      const holdMs =
        duration !== undefined && duration > 0
          ? Math.max(20, Math.min(5000, Math.round(duration * 1000)))
          : spec.defaultHoldMs;
      await runCmd(streamerBin, [
        "--udid",
        udid,
        "--hid",
        String(spec.page),
        String(spec.usage),
        String(holdMs),
      ]);
      return { ok: true, button: key, holdMs, nativeHid: true };
    }

    if (!(await this.hasAxe())) {
      throw new Error("AXe CLI is required for press_button.");
    }
    const args = ["button", button];
    if (duration !== undefined && duration > 0) args.push("--duration", String(duration));
    try {
      const res = await this.getServe(udid).send(args.join(" "), 15_000);
      return res.data?.result || { ok: true, button };
    } catch {
      await this.runStandaloneAxe(udid, [...args, "--udid", udid], { timeout: 15_000 });
      return { ok: true, button };
    }
  }

  async rotate(udid, direction) {
    if (!(await this.hasAxe())) {
      throw new Error("AXe CLI is required for rotate.");
    }
    const dir = direction === "right" ? "right" : "left";
    try {
      const res = await this.getServe(udid).send(`rotate ${dir}`, 15_000);
      this.displayCache.delete(udid);
      const display = await this.getDisplayInfo(udid, { forceRefresh: true });
      return { ok: true, direction: dir, display, result: res.data?.result };
    } catch (err) {
      if (/did not turn|orientation|not supported/i.test(err?.message || "")) {
        throw err;
      }
      await this.runStandaloneAxe(udid, ["rotate", dir, "--udid", udid], { timeout: 15_000 });
      this.displayCache.delete(udid);
      const display = await this.getDisplayInfo(udid, { forceRefresh: true });
      return { ok: true, direction: dir, display };
    }
  }

  async listApps(udid, { includeSystem = false } = {}) {
    const { stdout: plistOut } = await runCmd("xcrun", ["simctl", "listapps", udid], { timeout: 15_000 });
    const { stdout: jsonOut } = await runCmd("plutil", ["-convert", "json", "-o", "-", "-"], {
      stdin: plistOut,
      timeout: 10_000,
    });
    const map = JSON.parse(jsonOut);
    const pinnedSystem = new Set([
      "com.apple.mobilesafari",
      "com.apple.Preferences",
      "com.apple.mobileslideshow",
      "com.apple.MobileSMS",
      "com.apple.Maps",
      "com.apple.mobilenotes",
    ]);
    const apps = [];
    for (const [bundleId, info] of Object.entries(map)) {
      const type = info.ApplicationType || "System";
      if (!includeSystem && type !== "User" && !pinnedSystem.has(bundleId)) continue;
      const executable =
        info.CFBundleExecutable ||
        (info.Path ? path.basename(String(info.Path), ".app") : undefined);
      apps.push({
        bundleId,
        name: info.CFBundleDisplayName || info.CFBundleName || bundleId,
        executable,
        type,
        version: info.CFBundleVersion || undefined,
      });
    }
    apps.sort((a, b) => {
      if (a.type !== b.type) return a.type === "User" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return apps;
  }

  async appControl(udid, { action, bundleId, appPath, url, args = [], includeSystem = false } = {}) {
    switch (action) {
      case "list":
        return { apps: await this.listApps(udid, { includeSystem }) };
      case "install":
        if (!appPath) throw new Error("appPath is required for install");
        await runCmd("xcrun", ["simctl", "install", udid, appPath], { timeout: 60_000 });
        return { ok: true, action, appPath };
      case "uninstall":
        if (!bundleId) throw new Error("bundleId is required for uninstall");
        await runCmd("xcrun", ["simctl", "uninstall", udid, bundleId], { timeout: 30_000 });
        return { ok: true, action, bundleId };
      case "launch": {
        if (!bundleId) throw new Error("bundleId is required for launch");
        const { stdout } = await runCmd("xcrun", ["simctl", "launch", udid, bundleId, ...args], { timeout: 30_000 });
        return { ok: true, action, bundleId, output: stdout.trim() };
      }
      case "terminate":
        if (!bundleId) throw new Error("bundleId is required for terminate");
        await runCmd("xcrun", ["simctl", "terminate", udid, bundleId], { timeout: 15_000 });
        return { ok: true, action, bundleId };
      case "open_url":
        if (!url) throw new Error("url is required for open_url");
        await runCmd("xcrun", ["simctl", "openurl", udid, url], { timeout: 15_000 });
        return { ok: true, action, url };
      default:
        throw new Error(`Unsupported app_control action: ${action}`);
    }
  }

  async deviceSettings(udid, opts = {}) {
    const results = {};

    if (opts.appearance) {
      await runCmd("xcrun", ["simctl", "ui", udid, "appearance", opts.appearance], { timeout: 10_000 });
      results.appearance = opts.appearance;
    }

    if (opts.clearLocation) {
      await runCmd("xcrun", ["simctl", "location", udid, "clear"], { timeout: 10_000 });
      results.location = "cleared";
    } else if (opts.latitude !== undefined && opts.longitude !== undefined) {
      await runCmd("xcrun", ["simctl", "location", udid, "set", `${opts.latitude},${opts.longitude}`], {
        timeout: 10_000,
      });
      results.location = { latitude: opts.latitude, longitude: opts.longitude };
    }

    if (opts.statusBarPreset === "screenshot") {
      await runCmd(
        "xcrun",
        [
          "simctl",
          "status_bar",
          udid,
          "override",
          "--time",
          "9:41",
          "--dataNetwork",
          "wifi",
          "--wifiMode",
          "active",
          "--wifiBars",
          "3",
          "--cellularMode",
          "active",
          "--cellularBars",
          "4",
          "--batteryState",
          "charged",
          "--batteryLevel",
          "100",
        ],
        { timeout: 10_000 }
      );
      results.statusBar = "screenshot-preset";
    } else if (opts.statusBarPreset === "clear") {
      await runCmd("xcrun", ["simctl", "status_bar", udid, "clear"], { timeout: 10_000 });
      results.statusBar = "cleared";
    }

    if (opts.clipboardText !== undefined) {
      await runCmd("xcrun", ["simctl", "pbcopy", udid], { stdin: opts.clipboardText, timeout: 10_000 });
      results.clipboard = `copied ${opts.clipboardText.length} chars`;
    }

    if (opts.privacyAction && opts.privacyService) {
      const pArgs = ["simctl", "privacy", udid, opts.privacyAction, opts.privacyService];
      if (opts.bundleId) pArgs.push(opts.bundleId);
      await runCmd("xcrun", pArgs, { timeout: 10_000 });
      results.privacy = { action: opts.privacyAction, service: opts.privacyService, bundleId: opts.bundleId || "all" };
    }

    if (opts.pushPayload && opts.bundleId) {
      const payloadStr =
        typeof opts.pushPayload === "string" ? opts.pushPayload : JSON.stringify(opts.pushPayload);
      await runCmd("xcrun", ["simctl", "push", udid, opts.bundleId, "-"], {
        stdin: payloadStr,
        timeout: 10_000,
      });
      results.push = { bundleId: opts.bundleId, sent: true };
    }

    return results;
  }

  async getRunningAppPids(udid) {
    const byBundleId = new Map();
    const byProcess = new Map();
    try {
      const { stdout } = await runCmd("xcrun", ["simctl", "spawn", udid, "launchctl", "list"], {
        timeout: 6000,
      });
      for (const line of stdout.split(/\r?\n/)) {
        const m = /^(\d+)\s+\S+\s+(.+)$/.exec(line.trim());
        if (!m) continue;
        const pid = m[1];
        const label = m[2].trim();
        const uiApp = /^UIKitApplication:([^\[]+)/.exec(label);
        if (uiApp) {
          const bid = uiApp[1].trim();
          if (!byBundleId.has(bid)) byBundleId.set(bid, []);
          byBundleId.get(bid).push(pid);
        }
        // Also capture generic process names
        const tail = label.split(".").pop()?.replace(/\[.*$/, "") || label;
        if (tail) {
          if (!byProcess.has(tail)) byProcess.set(tail, []);
          byProcess.get(tail).push(pid);
        }
      }
    } catch {
      // ignore launchctl error
    }
    return { byBundleId, byProcess };
  }

  async getLogApps(udid) {
    const [apps, running] = await Promise.all([
      this.listApps(udid, { includeSystem: false }).catch(() => []),
      this.getRunningAppPids(udid).catch(() => ({ byBundleId: new Map(), byProcess: new Map() })),
    ]);

    const enriched = apps.map((a) => {
      const pids =
        running.byBundleId.get(a.bundleId) ||
        (a.executable ? running.byProcess.get(a.executable) : null) ||
        [];
      return {
        ...a,
        pids,
        isRunning: pids.length > 0,
      };
    });

    enriched.sort((a, b) => {
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
      if (a.type !== b.type) return a.type === "User" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { ok: true, apps: enriched };
  }

  async readLogs(
    udid,
    { lastSeconds = 30, startTime, processName, bundleId, predicate, level = "default", exactLevel = false, grep, maxLines = 260 } = {}
  ) {
    const clampedLines = Math.max(10, Math.min(600, Math.round(Number(maxLines) || 260)));
    const lvl = String(level || "default").toLowerCase();
    const isExact = Boolean(exactLevel);

    const args = ["simctl", "spawn", udid, "log", "show", "--style", "compact"];
    if (startTime && /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/.test(String(startTime).trim())) {
      args.push("--start", String(startTime).trim());
    } else {
      args.push("--last", `${Math.max(1, Math.min(600, Math.round(Number(lastSeconds) || 30)))}s`);
    }

    if (lvl === "info") args.push("--info");
    if (lvl === "debug") args.push("--info", "--debug");

    const escPred = (v) => String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const preds = ["eventType == logEvent"];
    if (processName && bundleId) {
      preds.push(`(process == "${escPred(processName)}" OR subsystem BEGINSWITH "${escPred(bundleId)}")`);
    } else if (processName) {
      preds.push(`process == "${escPred(processName)}"`);
    } else if (bundleId) {
      preds.push(`subsystem BEGINSWITH "${escPred(bundleId)}"`);
    }
    if (isExact) {
      if (lvl === "fault") preds.push("messageType == fault");
      else if (lvl === "error") preds.push("(messageType == error OR messageType == fault)");
      else if (lvl === "default") preds.push("messageType == default");
      else if (lvl === "info") preds.push("messageType == info");
      else if (lvl === "debug") preds.push("messageType == debug");
    } else if (lvl === "error") {
      preds.push("(messageType == error OR messageType == fault)");
    } else if (lvl === "fault") {
      preds.push("messageType == fault");
    }
    if (predicate) preds.push(`(${predicate})`);
    args.push("--predicate", preds.join(" AND "));

    // Stream stdout line-by-line into a bounded ring buffer so large debug dumps never hit maxBuffer
    const entryRe = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}\.\d{3})\s+([A-Za-z]{1,2})\s+(.+?)\[(\d+):([0-9a-fA-F]+)\]\s*(.*)$/;
    const grepNeedle = grep ? String(grep).toLowerCase() : null;
    const levelCounts = { F: 0, E: 0, Df: 0, I: 0, D: 0 };
    const ring = [];
    let totalMatched = 0;
    let pendingEntry = null;

    const commitEntry = (entry) => {
      if (!entry) return;
      if (grepNeedle && !entry.raw.toLowerCase().includes(grepNeedle)) return;
      totalMatched++;
      if (entry.level === "F") {
        levelCounts.F++;
        levelCounts.E++;
      } else if (entry.level === "E") {
        levelCounts.E++;
      } else if (levelCounts[entry.level] !== undefined) {
        levelCounts[entry.level]++;
      }
      ring.push(entry.raw);
      if (ring.length > clampedLines) ring.shift();
    };

    const processLine = (rawLine) => {
      if (!rawLine) return;
      if (rawLine.startsWith("Timestamp") && rawLine.includes("Process[PID:TID]")) return;
      if (rawLine.startsWith("Filtering the log data")) return;

      const m = entryRe.exec(rawLine);
      if (m) {
        commitEntry(pendingEntry);
        const ty = m[3];
        let normLevel = "Df";
        if (ty === "F" || ty === "Ft") normLevel = "F";
        else if (ty === "E") normLevel = "E";
        else if (ty === "Df") normLevel = "Df";
        else if (ty === "I") normLevel = "I";
        else if (ty === "D" || ty === "Db") normLevel = "D";
        else normLevel = "I";
        pendingEntry = { level: normLevel, raw: rawLine };
      } else if (pendingEntry && (/^\s+/.test(rawLine) || rawLine.startsWith("\t"))) {
        pendingEntry.raw += "\n" + rawLine;
      }
    };

    await new Promise((resolve, reject) => {
      const child = spawn("xcrun", args, { env: EXEC_ENV, stdio: ["ignore", "pipe", "pipe"] });
      let carry = "";
      let errText = "";
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGTERM"); } catch {}
      }, 25_000);

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        carry += chunk;
        let nl;
        while ((nl = carry.indexOf("\n")) !== -1) {
          processLine(carry.slice(0, nl).replace(/\r$/, ""));
          carry = carry.slice(nl + 1);
        }
      });

      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        if (errText.length < 4000) errText += chunk;
      });

      child.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        if (carry) processLine(carry.replace(/\r$/, ""));
        commitEntry(pendingEntry);
        if (timedOut) {
          // Return whatever recent entries were collected before timeout rather than failing hard
          resolve();
          return;
        }
        if (code !== 0 && totalMatched === 0 && errText && !/getpwuid_r/i.test(errText.trim())) {
          reject(new Error(`log show exited with code ${code}: ${errText.trim()}`));
          return;
        }
        resolve();
      });
    });

    return {
      ok: true,
      totalLines: totalMatched,
      returnedLines: ring.length,
      lineCount: ring.length,
      logs: ring.join("\n"),
      levelCounts,
    };
  }

  // =========================================================================
  // Network Inspector (Local MITM Proxy + simctl keychain CA + safe macOS proxy)
  // =========================================================================
  _parseNetworksetupProxy(stdout) {
    const enabled = /^Enabled:\s*Yes$/mi.test(stdout);
    const server = (stdout.match(/^Server:\s*(.*)$/mi)?.[1] || "").trim();
    const port = (stdout.match(/^Port:\s*(.*)$/mi)?.[1] || "").trim();
    return { enabled, server, port };
  }

  _parseNetworksetupBypass(stdout) {
    const trimmed = String(stdout || "").trim();
    if (!trimmed || /There aren't any bypass domains/i.test(trimmed)) return [];
    return trimmed
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async _detectActiveMacNetworkService() {
    let defaultIface = null;
    try {
      const { stdout } = await runCmd("route", ["-n", "get", "default"], { timeout: 4000 });
      const m = stdout.match(/interface:\s*(\S+)/);
      if (m) defaultIface = m[1];
    } catch {}

    if (defaultIface) {
      try {
        const { stdout } = await runCmd("networksetup", ["-listallhardwareports"], { timeout: 4000 });
        const blocks = stdout.split(/\n\s*\n/);
        for (const blk of blocks) {
          const portMatch = blk.match(/Hardware Port:\s*(.+)/);
          const devMatch = blk.match(/Device:\s*(\S+)/);
          if (portMatch && devMatch && devMatch[1] === defaultIface) {
            return portMatch[1].trim();
          }
        }
      } catch {}
    }

    const { stdout } = await runCmd("networksetup", ["-listallnetworkservices"], { timeout: 4000 });
    const services = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("*") && !/^An asterisk/i.test(l));
    if (services.includes("Wi-Fi")) return "Wi-Fi";
    if (services.length > 0) return services[0];
    throw new Error("Could not detect an active macOS network service (e.g. Wi-Fi).");
  }

  async _snapshotMacProxy(service) {
    const [webOut, secOut, bypassOut] = await Promise.all([
      runCmd("networksetup", ["-getwebproxy", service], { timeout: 4000 }),
      runCmd("networksetup", ["-getsecurewebproxy", service], { timeout: 4000 }),
      runCmd("networksetup", ["-getproxybypassdomains", service], { timeout: 4000 }),
    ]);
    return {
      service,
      web: this._parseNetworksetupProxy(webOut.stdout),
      secure: this._parseNetworksetupProxy(secOut.stdout),
      bypass: this._parseNetworksetupBypass(bypassOut.stdout),
      pid: process.pid,
      savedAt: Date.now(),
    };
  }

  _restoreMacProxyFromBackupSync(backup) {
    if (!backup || !backup.service) return;
    const svc = backup.service;
    const opts = { env: EXEC_ENV, timeout: 3000, stdio: "ignore" };
    try {
      if (backup.web?.enabled && backup.web.server && backup.web.port) {
        execFileSync("networksetup", ["-setwebproxy", svc, backup.web.server, String(backup.web.port)], opts);
        execFileSync("networksetup", ["-setwebproxystate", svc, "on"], opts);
      } else {
        execFileSync("networksetup", ["-setwebproxystate", svc, "off"], opts);
      }
    } catch {}
    try {
      if (backup.secure?.enabled && backup.secure.server && backup.secure.port) {
        execFileSync("networksetup", ["-setsecurewebproxy", svc, backup.secure.server, String(backup.secure.port)], opts);
        execFileSync("networksetup", ["-setsecurewebproxystate", svc, "on"], opts);
      } else {
        execFileSync("networksetup", ["-setsecurewebproxystate", svc, "off"], opts);
      }
    } catch {}
    try {
      const domains = Array.isArray(backup.bypass) && backup.bypass.length > 0 ? backup.bypass : ["Empty"];
      execFileSync("networksetup", ["-setproxybypassdomains", svc, ...domains], opts);
    } catch {}
  }

  _recoverStaleMacProxySync() {
    try {
      if (!fsSync.existsSync(MAC_PROXY_BACKUP_PATH)) return;
      const raw = fsSync.readFileSync(MAC_PROXY_BACKUP_PATH, "utf8");
      const backup = JSON.parse(raw);
      let ownerAlive = false;
      if (backup?.pid && Number.isInteger(backup.pid) && backup.pid !== process.pid) {
        try {
          process.kill(backup.pid, 0);
          ownerAlive = true;
        } catch {
          ownerAlive = false;
        }
      }
      if (!ownerAlive) {
        this._restoreMacProxyFromBackupSync(backup);
        fsSync.unlinkSync(MAC_PROXY_BACKUP_PATH);
      }
    } catch {}
  }

  getNetworkStatus(udid = null) {
    const proxyStatus = this.networkProxy.getStatus();
    const cdpStatus = this.cdpNetwork.getStatus();
    const source = this.networkSource === "cdp" ? "cdp" : "proxy";
    const targetUdid = udid || this.activeUdid;
    return {
      ...proxyStatus,
      proxyRunning: proxyStatus.running,
      source,
      running: source === "cdp" ? cdpStatus.running : proxyStatus.running,
      entryCount: source === "cdp" ? cdpStatus.entryCount : proxyStatus.entryCount,
      cdp: cdpStatus,
      cdpTargets: this.cdpTargets,
      activeMetroPorts: this.cdpActiveMetroPorts,
      platform: "ios",
      service: this.networkServiceName,
      caInstalled: Boolean(targetUdid && this.networkCaInstalledUdids.has(targetUdid)),
    };
  }

  async listCdpTargets(_udid = null, { metroPorts } = {}) {
    if (Array.isArray(metroPorts) && metroPorts.length > 0) {
      this.cdpMetroPorts = metroPorts;
    }
    const metroRes = await discoverMetroTargets({ ports: this.cdpMetroPorts }).catch(() => ({
      targets: [],
      activeMetroPorts: [],
    }));
    const targets = [...(metroRes.targets || [])];
    // Prefer iOS Simulator targets (iPhone / iPad) and Fusebox targets first
    targets.sort((a, b) => {
      const score = (t) => {
        let s = 0;
        const dev = String(t.deviceName || "").toLowerCase();
        if (/iphone|ipad|ios/i.test(dev)) s += 4;
        else if (dev && /android|pixel|sdk_gphone|xiaomi|samsung/i.test(dev)) s -= 2;
        if (t.isFusebox) s += 2;
        return s;
      };
      return score(b) - score(a);
    });
    this.cdpTargets = targets;
    this.cdpActiveMetroPorts = metroRes.activeMetroPorts || [];
    return {
      targets: this.cdpTargets,
      activeMetroPorts: this.cdpActiveMetroPorts,
    };
  }

  async startCdpCapture(udid, { targetId, wsUrl, metroPorts } = {}) {
    if (this.networkProxy.running) {
      await this.stopNetworkCapture();
    }
    this.networkSource = "cdp";

    const discovered = await this.listCdpTargets(udid, { metroPorts });
    let chosen = null;

    if (wsUrl) {
      chosen =
        discovered.targets.find((t) => t.wsUrl === wsUrl) || {
          id: `custom:${wsUrl}`,
          kind: "custom",
          label: wsUrl,
          appId: "custom",
          wsUrl,
        };
    } else if (targetId) {
      const needle = String(targetId).toLowerCase();
      chosen =
        discovered.targets.find((t) => t.id === targetId) ||
        discovered.targets.find((t) => (t.appId || "").toLowerCase().includes(needle)) ||
        null;
    } else {
      chosen = discovered.targets[0] || null;
    }

    if (!chosen) {
      const metroHint =
        discovered.activeMetroPorts.length > 0
          ? `Metro is running on :${discovered.activeMetroPorts.join(", :")}, but no iOS app is currently connected to Metro.`
          : `No Metro dev server (${this.cdpMetroPorts.join("/")}) was found on localhost.`;
      throw new Error(
        `${metroHint} Start Metro (npx expo start / npm start) and open your app in the iOS Simulator, then try again.`
      );
    }

    await this.cdpNetwork.connect(chosen, {
      rediscoverFn: async (prev) => {
        const next = await this.listCdpTargets(udid);
        if (!next.targets.length) return null;
        return (
          next.targets.find((t) => t.appId && t.appId === prev?.appId && t.port === prev?.port) ||
          next.targets.find((t) => t.appId && t.appId === prev?.appId) ||
          next.targets[0]
        );
      },
    });

    return { ok: true, ...this.getNetworkStatus(udid) };
  }

  async stopCdpCapture(udid = null) {
    await this.cdpNetwork.stop({ keepEntries: true });
    return { ok: true, ...this.getNetworkStatus(udid || this.activeUdid) };
  }

  async installNetworkCA(udid) {
    const targetUdid = udid || this.activeUdid;
    if (!targetUdid) throw new Error("A booted iOS Simulator is required to install the Root CA certificate.");
    const paths = await this.networkProxy.ca.ensureCA();
    await runCmd("xcrun", ["simctl", "keychain", targetUdid, "add-root-cert", paths.caPemPath], {
      timeout: 15_000,
    });
    this.networkCaInstalledUdids.add(targetUdid);
    return {
      ok: true,
      installed: true,
      udid: targetUdid,
      caPemPath: paths.caPemPath,
      ...this.getNetworkStatus(targetUdid),
    };
  }

  async startNetworkCapture(udid, { mitm = true, autoInstallCA = true, focusDomains, captureMode } = {}) {
    const targetUdid = udid || this.activeUdid;
    if (this.cdpNetwork.running) {
      await this.stopCdpCapture(targetUdid);
    }
    this.networkSource = "proxy";

    if (Array.isArray(focusDomains)) {
      this.networkProxy.setFocusDomains(focusDomains, { mode: captureMode });
    } else if (captureMode === "focus" || captureMode === "all") {
      this.networkProxy.setCaptureMode(captureMode);
    }

    this.networkProxy.setMitmEnabled(mitm !== false);

    // 1-click zero-config: automatically trust Root CA in the booted simulator keychain when MITM is on
    let caAutoInstalled = false;
    if (mitm !== false && autoInstallCA && targetUdid && !this.networkCaInstalledUdids.has(targetUdid)) {
      try {
        await this.installNetworkCA(targetUdid);
        caAutoInstalled = true;
      } catch {
        // Non-fatal if simulator isn't booted yet; user can still click Install CA later
      }
    }

    const st = await this.networkProxy.start(0);
    const service = await this._detectActiveMacNetworkService();

    // Only capture snapshot if we don't already hold one (never overwrite user's true original proxy settings)
    if (!this.macProxyBackup) {
      let existingBackup = null;
      try {
        if (fsSync.existsSync(MAC_PROXY_BACKUP_PATH)) {
          existingBackup = JSON.parse(fsSync.readFileSync(MAC_PROXY_BACKUP_PATH, "utf8"));
        }
      } catch {}
      const backup = existingBackup || (await this._snapshotMacProxy(service));
      backup.pid = process.pid;
      await fs.mkdir(path.dirname(MAC_PROXY_BACKUP_PATH), { recursive: true, mode: 0o700 });
      await fs.writeFile(MAC_PROXY_BACKUP_PATH, JSON.stringify(backup, null, 2), "utf8");
      this.macProxyBackup = backup;
    }

    try {
      const mergedBypass = Array.from(
        new Set([...(this.macProxyBackup.bypass || []), ...IOS_MAC_BYPASS_DOMAINS])
      );
      await runCmd("networksetup", ["-setwebproxy", service, "127.0.0.1", String(st.port)], { timeout: 5000 });
      await runCmd("networksetup", ["-setsecurewebproxy", service, "127.0.0.1", String(st.port)], { timeout: 5000 });
      await runCmd("networksetup", ["-setproxybypassdomains", service, ...mergedBypass], { timeout: 5000 });
      this.networkServiceName = service;
      return {
        ok: true,
        caAutoInstalled,
        ...this.getNetworkStatus(targetUdid),
      };
    } catch (err) {
      this.stopNetworkCaptureSync();
      await this.networkProxy.stop().catch(() => {});
      throw new Error(`Failed to configure macOS proxy on "${service}": ${err?.message || err}`);
    }
  }

  stopNetworkCaptureSync() {
    let backup = this.macProxyBackup;
    this.macProxyBackup = null;
    this.networkServiceName = null;
    if (!backup) {
      try {
        if (fsSync.existsSync(MAC_PROXY_BACKUP_PATH)) {
          const parsed = JSON.parse(fsSync.readFileSync(MAC_PROXY_BACKUP_PATH, "utf8"));
          if (parsed?.pid === process.pid) backup = parsed;
        }
      } catch {}
    }
    if (backup) {
      this._restoreMacProxyFromBackupSync(backup);
      try {
        if (fsSync.existsSync(MAC_PROXY_BACKUP_PATH)) fsSync.unlinkSync(MAC_PROXY_BACKUP_PATH);
      } catch {}
    }
  }

  async stopNetworkCapture() {
    this.stopNetworkCaptureSync();
    await this.networkProxy.stop();
    return { ok: true, ...this.getNetworkStatus(this.activeUdid) };
  }

  async networkAction(udid, args = {}) {
    const action = args.action || "list";
    const activeSource = args.source === "cdp" || args.source === "proxy" ? args.source : this.networkSource;

    switch (action) {
      case "status":
        return { ok: true, ...this.getNetworkStatus(udid) };
      case "set_source": {
        this.networkSource = args.source === "cdp" ? "cdp" : "proxy";
        if (this.networkSource === "cdp") {
          await this.listCdpTargets(udid, { metroPorts: args.metroPorts }).catch(() => {});
        }
        return { ok: true, ...this.getNetworkStatus(udid) };
      }
      case "list_cdp_targets": {
        const res = await this.listCdpTargets(udid, { metroPorts: args.metroPorts });
        return { ok: true, ...res, ...this.getNetworkStatus(udid) };
      }
      case "set_focus":
        this.networkProxy.setFocusDomains(args.focusDomains ?? [], { mode: args.captureMode });
        return { ok: true, ...this.getNetworkStatus(udid) };
      case "add_focus": {
        const pat = args.pattern || args.host;
        if (!pat) throw new Error("pattern or host is required for add_focus.");
        this.networkProxy.addFocusDomain(pat, { switchToFocus: args.switchToFocus !== false });
        return { ok: true, ...this.getNetworkStatus(udid) };
      }
      case "remove_focus": {
        const pat = args.pattern || args.host;
        if (!pat) throw new Error("pattern or host is required for remove_focus.");
        this.networkProxy.removeFocusDomain(pat);
        return { ok: true, ...this.getNetworkStatus(udid) };
      }
      case "set_capture_mode":
        this.networkProxy.setCaptureMode(args.captureMode === "focus" ? "focus" : "all");
        return { ok: true, ...this.getNetworkStatus(udid) };
      case "start":
        if (activeSource === "cdp") {
          return await this.startCdpCapture(udid, {
            targetId: args.targetId,
            wsUrl: args.wsUrl,
            metroPorts: args.metroPorts,
          });
        }
        return await this.startNetworkCapture(udid, {
          mitm: args.mitm !== false,
          autoInstallCA: args.autoInstallCA !== false,
          focusDomains: args.focusDomains,
          captureMode: args.captureMode,
        });
      case "stop":
        if (args.source === "cdp") return await this.stopCdpCapture(udid);
        if (args.source === "proxy") return await this.stopNetworkCapture();
        if (this.cdpNetwork.running) await this.stopCdpCapture(udid);
        if (this.networkProxy.running || this.macProxyBackup) await this.stopNetworkCapture();
        return { ok: true, ...this.getNetworkStatus(udid) };
      case "list": {
        const engine = activeSource === "cdp" ? this.cdpNetwork : this.networkProxy;
        return {
          ok: true,
          ...this.getNetworkStatus(udid),
          ...engine.listEntries({
            host: args.host,
            method: args.method,
            statusClass: args.statusClass,
            resourceType: args.resourceType,
            grep: args.grep,
            hideNoise: Boolean(args.hideNoise),
            limit: args.limit,
          }),
        };
      }
      case "detail": {
        const primary = activeSource === "cdp" ? this.cdpNetwork : this.networkProxy;
        const fallback = activeSource === "cdp" ? this.networkProxy : this.cdpNetwork;
        const opts = { includeMedia: Boolean(args.includeMedia) };
        const fetchFrom = async (eng) =>
          eng.getEntryDetailAsync ? await eng.getEntryDetailAsync(args.id, opts) : eng.getEntryDetail(args.id, opts);
        let entry = await fetchFrom(primary);
        // Never cross-fallback to the other engine when the caller explicitly specified `source`
        // (both engines use 1-based IDs, so cross-fallback could return a completely different request).
        if (!entry && args.source !== "cdp" && args.source !== "proxy") {
          entry = await fetchFrom(fallback);
        }
        if (!entry) throw new Error(`Network entry #${args.id} not found.`);
        return { ok: true, entry };
      }
      case "copy_clipboard": {
        const res = await writeHostClipboard(args.text ?? "");
        return res;
      }
      case "clear":
        if (activeSource === "cdp") this.cdpNetwork.clear();
        else this.networkProxy.clear();
        return { ok: true, ...this.getNetworkStatus(udid), entries: [], total: 0, hiddenNoiseCount: 0 };
      case "set_mitm":
        this.networkProxy.setMitmEnabled(Boolean(args.mitm));
        return { ok: true, ...this.getNetworkStatus(udid) };
      case "bypass_host":
        if (!args.host) throw new Error("host is required for bypass_host.");
        this.networkProxy.addPassthroughHost(args.host);
        return { ok: true, ...this.getNetworkStatus(udid) };
      case "unbypass_host":
        if (!args.host) throw new Error("host is required for unbypass_host.");
        this.networkProxy.removePassthroughHost(args.host);
        return { ok: true, ...this.getNetworkStatus(udid) };
      case "install_ca":
        return await this.installNetworkCA(udid);
      default:
        throw new Error(`Unsupported network action: ${action}`);
    }
  }
}
