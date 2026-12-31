/**
 * Pure-Node Direct App CDP Network Inspector for React Native / Expo (Metro Fusebox / Hermes)
 * and Android WebView / Chrome DevTools sockets.
 *
 * Captures decrypted HTTP/HTTPS requests directly from the target app process:
 *  - ZERO global proxy toggling (other apps on the phone/Mac are untouched)
 *  - ZERO Root CA installation or network_security_config.xml required
 *  - Works even when the app enforces SSL Pinning
 */

import http from "node:http";
import WebSocket from "ws";
import {
  buildCurlCommand,
  classifyResourceType,
  detectBinaryMediaMime,
  isPreviewableMediaMime,
  MAX_MEDIA_CAPTURE_BYTES,
  suggestFocusPattern,
} from "./network_proxy.mjs";

const MAX_ENTRIES = 500;
const MAX_BODY_CHARS = 512 * 1024;
const MAX_TOTAL_MEDIA_CACHE_BYTES = 24 * 1024 * 1024;
const DEFAULT_METRO_PORTS = [8081, 8082, 19000, 19001];

const CDP_NOISE_PATH_RE =
  /^\/(symbolicate|hot|status|logs|inspector\/|expo-dev-plugins\/|message\?|assets\/|__metro|debugger-proxy|favicon\.ico)/i;
const CDP_NOISE_HOST_RE =
  /(^|\.)(clients\d*\.google\.com|app-measurement\.com|crashlytics\.com|google-analytics\.com|doubleclick\.net|firebaselogging-pa\.googleapis\.com|sentry\.io)$/i;

const TEXT_MIME_RE =
  /^(text\/|application\/(json|javascript|ecmascript|xml|xhtml\+xml|x-www-form-urlencoded|graphql|soap\+xml|ld\+json|problem\+json|vnd\.api\+json))|\+json\b|\+xml\b/i;

function isTextMime(mime) {
  if (!mime) return true;
  const base = String(mime).split(";")[0].trim();
  return TEXT_MIME_RE.test(base);
}

function formatTimeStamp(ms) {
  const d = new Date(ms);
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function parseUrlParts(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return {
      protocol: u.protocol.replace(/:$/, "") || "https",
      host: u.hostname || "",
      port: u.port || "",
      path: `${u.pathname || "/"}${u.search || ""}`,
    };
  } catch {
    return { protocol: "https", host: "", port: "", path: String(rawUrl || "/") };
  }
}

function normalizeHeadersObj(raw) {
  const out = {};
  const seenLower = new Map();
  if (!raw || typeof raw !== "object") return out;
  for (const [rawKey, v] of Object.entries(raw)) {
    const k = String(rawKey || "").trim();
    if (!k || k.startsWith(":") || v === undefined || v === null) continue;
    const lower = k.toLowerCase();
    const prevKey = seenLower.get(lower);
    if (prevKey && prevKey !== k) delete out[prevKey];
    out[k] = Array.isArray(v) ? v.join(", ") : String(v);
    seenLower.set(lower, k);
  }
  return out;
}

function mergeHeadersCI(base, extra) {
  const out = normalizeHeadersObj(base);
  if (!extra || typeof extra !== "object") return out;
  const keyMap = new Map();
  for (const k of Object.keys(out)) keyMap.set(k.toLowerCase(), k);
  for (const [rawKey, v] of Object.entries(extra)) {
    const k = String(rawKey || "").trim();
    if (!k || k.startsWith(":") || v === undefined || v === null) continue;
    const lower = k.toLowerCase();
    const existing = keyMap.get(lower);
    const valStr = Array.isArray(v) ? v.join(", ") : String(v);
    if (existing) {
      out[existing] = valStr;
    } else {
      out[k] = valStr;
      keyMap.set(lower, k);
    }
  }
  return out;
}

function getHeaderCI(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const needle = String(name || "").toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === needle) return Array.isArray(v) ? v.join(", ") : String(v ?? "");
  }
  return "";
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function httpGetJson(urlStr, timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.get(urlStr, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve(JSON.parse(text));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

function normalizeWsUrl(rawWs, host, port) {
  const s = String(rawWs || "").trim();
  if (!s) return "";
  if (s.startsWith("ws://") || s.startsWith("wss://")) {
    return s.replace(/^ws:\/\/localhost(?=[:/])/i, `ws://${host}`);
  }
  if (s.startsWith("/")) {
    return `ws://${host}:${port}${s}`;
  }
  return `ws://${host}:${port}/${s}`;
}

function deriveHttpOrigin(wsUrl) {
  try {
    const u = new URL(String(wsUrl || ""));
    if (u.protocol !== "ws:" && u.protocol !== "wss:") return null;
    const httpProto = u.protocol === "wss:" ? "https:" : "http:";
    // RN @react-native/dev-middleware allows localhost / 127.0.0.1 / 0.0.0.0 / [::] (not [::1])
    if (u.hostname === "[::1]" || u.hostname === "::1") {
      return `${httpProto}//localhost${u.port ? `:${u.port}` : ""}`;
    }
    return `${httpProto}//${u.host}`;
  } catch {
    return null;
  }
}

function shouldSendOriginInitially(wsUrl, target) {
  if (target?.kind === "metro") return true;
  if (/\/inspector\/debug\b/i.test(String(wsUrl || ""))) return true;
  return false;
}

/**
 * Probe local React Native / Expo Metro DevTools endpoints (/json/list).
 */
export async function discoverMetroTargets({ ports = DEFAULT_METRO_PORTS, host = "127.0.0.1" } = {}) {
  const uniquePorts = Array.from(
    new Set(
      (Array.isArray(ports) ? ports : [ports])
        .map((p) => Number(p))
        .filter((p) => Number.isFinite(p) && p > 0 && p <= 65535)
    )
  );
  if (!uniquePorts.length) uniquePorts.push(8081);

  const results = await Promise.all(
    uniquePorts.map(async (port) => {
      let list = null;
      for (const ep of ["/json/list", "/json"]) {
        try {
          const data = await httpGetJson(`http://${host}:${port}${ep}`, 1100);
          if (Array.isArray(data)) {
            list = data;
            break;
          }
        } catch {
          // port not listening or endpoint missing
        }
      }
      if (!list) return { port, alive: false, targets: [] };

      const targets = [];
      for (const item of list) {
        const wsUrl = normalizeWsUrl(item?.webSocketDebuggerUrl, host, port);
        if (!wsUrl) continue;
        // Skip internal non-debuggable helper pages if flagged
        const title = String(item.title || "React Native").trim();
        const appId = String(item.appId || item.description || "").trim();
        const deviceName = String(item.deviceName || "").trim();
        const isFusebox = Boolean(
          item?.reactNative?.capabilities?.prefersFuseboxFrontend ||
            /rn_fusebox/i.test(String(item?.devtoolsFrontendUrl || "")) ||
            item?.reactNative?.capabilities?.supportsMultipleDebuggers ||
            item?.reactNative?.logicalDeviceId
        );
        const shortDev = deviceName.split(" - ")[0]?.trim() || deviceName;
        const displayApp = appId && appId !== "don't use" ? appId : title;
        const label = [displayApp, shortDev ? `(${shortDev})` : null, `:${port}`].filter(Boolean).join(" ");

        targets.push({
          id: `metro:${port}:${item.id || wsUrl}`,
          kind: "metro",
          label,
          appId: displayApp,
          title,
          deviceName,
          port,
          wsUrl,
          isFusebox,
        });
      }
      return { port, alive: true, targets };
    })
  );

  const seenWs = new Set();
  const targets = [];
  const activeMetroPorts = [];
  for (const r of results) {
    if (r.alive) activeMetroPorts.push(r.port);
    for (const t of r.targets) {
      if (seenWs.has(t.wsUrl)) continue;
      seenWs.add(t.wsUrl);
      targets.push(t);
    }
  }
  return { targets, activeMetroPorts };
}

/**
 * Discover Android WebView & Chrome DevTools remote sockets on a connected device/emulator
 * via `cat /proc/net/unix` + ephemeral `adb forward tcp:0 localabstract:<socket>`.
 */
export async function discoverAndroidWebViewTargets({ serial, adb, forwardCache }) {
  if (!serial || typeof adb !== "function") return [];

  let unixOut = "";
  let psOut = "";
  let fwdListOut = "";
  try {
    const [uRes, pRes, fRes] = await Promise.all([
      adb(serial, ["shell", "grep -a devtools_remote /proc/net/unix 2>/dev/null || true"], { timeout: 3500 }),
      adb(serial, ["shell", "ps -A -o PID,NAME 2>/dev/null || ps -o PID,NAME 2>/dev/null || true"], { timeout: 3500 }),
      adb(serial, ["forward", "--list"], { timeout: 2500 }).catch(() => ({ stdout: "" })),
    ]);
    unixOut = uRes?.stdout || "";
    psOut = pRes?.stdout || "";
    fwdListOut = fRes?.stdout || "";
  } catch {
    return [];
  }

  // Index existing adb forwards for this serial so we reuse them instead of leaking duplicates
  const existingForwardsBySocket = new Map(); // socketName -> [port, ...]
  for (const line of fwdListOut.split(/\r?\n/)) {
    const m = line.trim().match(/^(\S+)\s+tcp:(\d+)\s+localabstract:(\S+)$/);
    if (!m || m[1] !== serial) continue;
    const port = Number.parseInt(m[2], 10);
    const sock = m[3];
    if (!Number.isFinite(port) || port <= 0) continue;
    if (!existingForwardsBySocket.has(sock)) existingForwardsBySocket.set(sock, []);
    existingForwardsBySocket.get(sock).push(port);
  }

  const pidToPkg = new Map();
  for (const line of psOut.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(\S+)/);
    if (m) pidToPkg.set(m[1], m[2]);
  }

  const socketNames = new Set();
  for (const line of unixOut.split(/\r?\n/)) {
    const m = line.match(/@((?:webview|chrome|stetho|terrace|opera|firefox)_devtools_remote(?:_\d+)?)/i);
    if (m && m[1]) socketNames.add(m[1]);
  }

  const targets = [];
  const sockets = Array.from(socketNames).slice(0, 6);
  for (const socketName of sockets) {
    const cacheKey = `${serial}:${socketName}`;
    const existingPorts = existingForwardsBySocket.get(socketName) || [];
    let localPort = forwardCache?.get(cacheKey)?.localPort || null;

    if (localPort && existingPorts.length > 0 && !existingPorts.includes(localPort)) {
      forwardCache?.delete(cacheKey);
      localPort = null;
    }

    if (!localPort && existingPorts.length > 0) {
      localPort = existingPorts[0];
      forwardCache?.set(cacheKey, { serial, socketName, localPort });
      // Clean up any leftover duplicate forwards for the same socket
      for (const dupPort of existingPorts.slice(1)) {
        await adb(serial, ["forward", "--remove", `tcp:${dupPort}`], { timeout: 2000 }).catch(() => {});
      }
    }

    if (!localPort) {
      try {
        const fwd = await adb(serial, ["forward", "tcp:0", `localabstract:${socketName}`], { timeout: 3500 });
        const parsedPort = Number.parseInt(String(fwd?.stdout || "").trim(), 10);
        if (Number.isFinite(parsedPort) && parsedPort > 0) {
          localPort = parsedPort;
          forwardCache?.set(cacheKey, { serial, socketName, localPort });
        }
      } catch {
        continue;
      }
    }
    if (!localPort) continue;

    let pages = null;
    try {
      pages = await httpGetJson(`http://127.0.0.1:${localPort}/json/list`, 1000);
    } catch {
      // Remove stale/unresponsive forward immediately so ports never leak
      forwardCache?.delete(cacheKey);
      await adb(serial, ["forward", "--remove", `tcp:${localPort}`], { timeout: 2000 }).catch(() => {});
      continue;
    }
    if (!Array.isArray(pages)) continue;

    const pidMatch = socketName.match(/_(\d+)$/);
    const pid = pidMatch ? pidMatch[1] : null;
    const isChrome = /chrome_devtools_remote/i.test(socketName);
    const pkg = (pid && pidToPkg.get(pid)) || (isChrome ? "com.android.chrome" : socketName);

    for (const page of pages) {
      if (page.type && page.type !== "page" && page.type !== "webview") continue;
      const wsUrl = normalizeWsUrl(page?.webSocketDebuggerUrl, "127.0.0.1", localPort);
      if (!wsUrl) continue;
      const pageTitle = String(page.title || page.url || "WebView").trim().slice(0, 46);
      targets.push({
        id: `webview:${socketName}:${page.id || wsUrl}`,
        kind: isChrome ? "chrome" : "webview",
        label: `${isChrome ? "Chrome" : "WebView"} · ${pkg} — ${pageTitle}`,
        appId: pkg,
        title: pageTitle,
        pageUrl: String(page.url || ""),
        socketName,
        localPort,
        wsUrl,
      });
    }
  }
  return targets;
}

/**
 * Runtime JS fallback hook for older React Native / Hermes engines (<= RN 0.75)
 * where CDP `Network.enable` is not natively implemented.
 */
const RUNTIME_FETCH_XHR_HOOK = `
(() => {
  if (globalThis.__agyNetHooked) return 'already_hooked';
  globalThis.__agyNetHooked = true;
  let seq = 1;
  const emit = (payload) => {
    try {
      if (typeof globalThis.__agyNetEmit === 'function') {
        globalThis.__agyNetEmit(JSON.stringify(payload));
      }
    } catch {}
  };
  const normHeaders = (h) => {
    const out = {};
    if (!h) return out;
    if (typeof h.forEach === 'function') {
      h.forEach((v, k) => { out[String(k)] = String(v); });
    } else if (Array.isArray(h)) {
      for (const pair of h) if (pair && pair.length >= 2) out[String(pair[0])] = String(pair[1]);
    } else if (typeof h === 'object') {
      for (const k of Object.keys(h)) out[String(k)] = String(h[k]);
    }
    return out;
  };
  const safeStr = (v) => {
    if (v == null) return '';
    if (typeof v === 'string') return v.slice(0, 120000);
    if (typeof URLSearchParams === 'function' && v instanceof URLSearchParams) return v.toString().slice(0, 120000);
    try { return JSON.stringify(v).slice(0, 120000); } catch { return String(v).slice(0, 4096); }
  };

  if (typeof globalThis.fetch === 'function') {
    const origFetch = globalThis.fetch;
    globalThis.fetch = function(input, init) {
      const id = 'rf_' + (seq++);
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      const reqHeaders = normHeaders((init && init.headers) || (input && input.headers));
      const reqBody = init && init.body != null ? safeStr(init.body) : '';
      const startedAt = Date.now();
      emit({ type: 'req', id, url, method, reqHeaders, reqBody, ts: startedAt });
      return origFetch.apply(this, arguments).then((res) => {
        const resHeaders = normHeaders(res && res.headers);
        const status = (res && res.status) || 0;
        const statusText = (res && res.statusText) || '';
        try {
          const clone = res.clone();
          clone.text().then((txt) => {
            emit({ type: 'res', id, status, statusText, resHeaders, resBody: (txt || '').slice(0, 200000), dur: Date.now() - startedAt });
          }).catch(() => {
            emit({ type: 'res', id, status, statusText, resHeaders, resBody: '', dur: Date.now() - startedAt });
          });
        } catch {
          emit({ type: 'res', id, status, statusText, resHeaders, resBody: '', dur: Date.now() - startedAt });
        }
        return res;
      }, (err) => {
        emit({ type: 'err', id, error: (err && err.message) || String(err), dur: Date.now() - startedAt });
        throw err;
      });
    };
  }

  if (typeof globalThis.XMLHttpRequest === 'function') {
    const OrigXHR = globalThis.XMLHttpRequest;
    const origOpen = OrigXHR.prototype.open;
    const origSetHeader = OrigXHR.prototype.setRequestHeader;
    const origSend = OrigXHR.prototype.send;
    OrigXHR.prototype.open = function(method, url) {
      this.__agy = { id: 'rx_' + (seq++), method: String(method || 'GET').toUpperCase(), url: String(url || ''), reqHeaders: {} };
      return origOpen.apply(this, arguments);
    };
    OrigXHR.prototype.setRequestHeader = function(k, v) {
      if (this.__agy) this.__agy.reqHeaders[String(k)] = String(v);
      return origSetHeader.apply(this, arguments);
    };
    OrigXHR.prototype.send = function(body) {
      const meta = this.__agy;
      if (meta) {
        meta.startedAt = Date.now();
        emit({ type: 'req', id: meta.id, url: meta.url, method: meta.method, reqHeaders: meta.reqHeaders, reqBody: safeStr(body), ts: meta.startedAt });
        this.addEventListener('loadend', () => {
          const rawHdrs = (typeof this.getAllResponseHeaders === 'function' ? this.getAllResponseHeaders() : '') || '';
          const resHeaders = {};
          rawHdrs.split(/\\r?\\n/).forEach((line) => {
            const idx = line.indexOf(':');
            if (idx > 0) resHeaders[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
          });
          let resBody = '';
          try {
            if (!this.responseType || this.responseType === 'text' || this.responseType === 'json') {
              resBody = typeof this.responseText === 'string' ? this.responseText.slice(0, 200000) : safeStr(this.response);
            } else {
              resBody = '[' + this.responseType + ' payload]';
            }
          } catch {}
          if (this.status === 0) {
            emit({ type: 'err', id: meta.id, error: 'Network request failed (status 0)', dur: Date.now() - meta.startedAt });
          } else {
            emit({ type: 'res', id: meta.id, status: this.status, statusText: this.statusText || '', resHeaders, resBody, dur: Date.now() - meta.startedAt });
          }
        });
      }
      return origSend.apply(this, arguments);
    };
  }
  return 'hooked';
})()
`;

export class CdpNetworkInspector {
  constructor() {
    this.ws = null;
    this.running = false;
    this.connectionState = "disconnected"; // "disconnected" | "connecting" | "connected" | "reconnecting"
    this.hookMode = null; // "cdp-network" | "runtime-hook"
    this.target = null;
    this.lastError = null;

    this.cmdId = 1;
    this.pendingCmds = new Map(); // id -> { resolve, reject, timer }

    this.entries = [];
    this.entryById = new Map();
    this.entryByReqId = new Map(); // cdpRequestId -> entry
    this.orphanExtraReqHeaders = new Map(); // cdpRequestId -> headers if ExtraInfo arrived before requestWillBeSent
    this.orphanEventsByReqId = new Map(); // cdpRequestId -> out-of-order response/data/finish events before requestWillBeSent
    this.nextId = 1;

    this.reconnectTimer = null;
    this.rediscoverFn = null;
    this.onCleanup = null;
  }

  getStatus() {
    return {
      running: this.running,
      connectionState: this.connectionState,
      hookMode: this.hookMode,
      target: this.target
        ? {
            id: this.target.id,
            kind: this.target.kind,
            label: this.target.label,
            appId: this.target.appId,
            deviceName: this.target.deviceName || "",
            port: this.target.port || null,
          }
        : null,
      lastError: this.lastError,
      entryCount: this.entries.length,
    };
  }

  clear() {
    this.entries = [];
    this.entryById.clear();
    this.entryByReqId.clear();
    this.orphanExtraReqHeaders.clear();
    this.orphanEventsByReqId.clear();
  }

  _pruneMediaCache() {
    let total = 0;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      const sz = (e._resMediaBase64?.length || 0) + (e._reqMediaBase64?.length || 0);
      if (sz === 0) continue;
      if (total + sz > MAX_TOTAL_MEDIA_CACHE_BYTES) {
        e._resMediaBase64 = null;
        e._reqMediaBase64 = null;
      } else {
        total += sz;
      }
    }
  }

  _recordEntry(entry) {
    this.entries.push(entry);
    this.entryById.set(entry.id, entry);
    while (this.entries.length > MAX_ENTRIES) {
      const removed = this.entries.shift();
      if (removed) {
        this.entryById.delete(removed.id);
        if (removed._cdpReqId && this.entryByReqId.get(removed._cdpReqId) === removed) {
          this.entryByReqId.delete(removed._cdpReqId);
        }
      }
    }
    return entry;
  }

  _bufferOrphanEvent(reqId, kind, params) {
    if (!reqId) return;
    let list = this.orphanEventsByReqId.get(reqId);
    if (!list) {
      list = [];
      this.orphanEventsByReqId.set(reqId, list);
      if (this.orphanEventsByReqId.size > 120) {
        const oldest = this.orphanEventsByReqId.keys().next().value;
        if (oldest !== undefined) this.orphanEventsByReqId.delete(oldest);
      }
    }
    if (list.length < 8) {
      list.push({ kind, params, receivedAt: Date.now() });
    }
  }

  _flushOrphanEvents(reqId) {
    if (!reqId) return;
    const list = this.orphanEventsByReqId.get(reqId);
    if (!list || list.length === 0) return;
    this.orphanEventsByReqId.delete(reqId);
    const now = Date.now();
    const order = {
      responseReceived: 1,
      responseExtraInfo: 2,
      dataReceived: 3,
      loadingFinished: 4,
      loadingFailed: 5,
    };
    const valid = list
      .filter((ev) => now - ev.receivedAt <= 5000)
      .sort((a, b) => (order[a.kind] || 9) - (order[b.kind] || 9));
    for (const ev of valid) {
      if (ev.kind === "responseReceived") this._onResponseReceived(ev.params);
      else if (ev.kind === "responseExtraInfo") this._onResponseExtraInfo(ev.params);
      else if (ev.kind === "dataReceived") this._onDataReceived(ev.params);
      else if (ev.kind === "loadingFinished") this._onLoadingFinished(ev.params);
      else if (ev.kind === "loadingFailed") this._onLoadingFailed(ev.params);
    }
  }

  _isNoiseRequest(host, reqPath) {
    if (CDP_NOISE_HOST_RE.test(host || "")) return true;
    if ((host === "localhost" || host === "127.0.0.1" || /^192\.168\.|^10\.0\./.test(host)) && CDP_NOISE_PATH_RE.test(reqPath || "")) {
      return true;
    }
    return false;
  }

  listEntries({ host, method, statusClass, resourceType, grep, hideNoise = false, limit = 150 } = {}) {
    const maxItems = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 150));
    const hostNeedle = host ? String(host).toLowerCase() : "";
    const methodNeedle = method ? String(method).toUpperCase() : "";
    const grepNeedle = grep ? String(grep).toLowerCase() : "";
    const allowedTypes = resourceType
      ? new Set(
          (Array.isArray(resourceType) ? resourceType : String(resourceType).split(","))
            .map((t) => String(t || "").trim().toLowerCase())
            .filter((t) => t && t !== "all")
        )
      : null;

    let hiddenNoiseCount = 0;
    const matched = [];
    for (const e of this.entries) {
      if (hideNoise && e.isNoise) {
        hiddenNoiseCount++;
        continue;
      }
      if (hostNeedle && !e.host.toLowerCase().includes(hostNeedle)) continue;
      if (methodNeedle && e.method.toUpperCase() !== methodNeedle) continue;
      const rType = e.resourceType || classifyResourceType(e);
      if (allowedTypes && allowedTypes.size > 0 && !allowedTypes.has(rType)) continue;
      if (statusClass && statusClass !== "ALL") {
        if (statusClass === "2xx" && !(e.status >= 200 && e.status < 300)) continue;
        if (statusClass === "3xx" && !(e.status >= 300 && e.status < 400)) continue;
        if (statusClass === "4xx" && !(e.status >= 400 && e.status < 500)) continue;
        if (statusClass === "5xx" && !(e.status >= 500 && e.status < 600)) continue;
        if (statusClass === "ERR" && !(e.state === "error" || e.status >= 400)) continue;
      }
      if (grepNeedle) {
        const hay = `${e.method} ${e.url} ${e.host} ${e.status} ${e.contentType || ""} ${rType} ${e.error || ""}`.toLowerCase();
        if (!hay.includes(grepNeedle)) continue;
      }
      matched.push({
        id: e.id,
        time: e.time,
        timestamp: e.timestamp,
        protocol: e.protocol,
        method: e.method,
        url: e.url,
        host: e.host,
        path: e.path,
        status: e.status,
        statusText: e.statusText,
        durationMs: e.durationMs,
        reqSize: e.reqSize,
        resSize: e.resSize,
        contentType: e.contentType,
        resourceType: rType,
        hasReqBody: Boolean(e.reqBody || e._reqMediaBase64),
        hasResBody: Boolean(e.resBody || e._resMediaBase64),
        hasMediaPreview: Boolean(e._resMediaBase64),
        resMediaMime: e.resMediaMime || "",
        state: e.state,
        error: e.error,
        sslError: false,
        isNoise: Boolean(e.isNoise),
        source: "cdp",
        suggestedFocus: suggestFocusPattern(e.host),
      });
    }

    return {
      total: matched.length,
      hiddenNoiseCount,
      entries: matched.slice(-maxItems),
    };
  }

  getEntryDetail(id, { includeMedia = false } = {}) {
    const e = this.entryById.get(Number(id));
    if (!e) return null;
    const {
      _cdpReqId,
      _startedAt,
      _cdpType,
      _dataReceivedBytes,
      _redirectFromUrl,
      _resMediaBase64,
      _reqMediaBase64,
      _reqBodyPromise,
      _resBodyPromise,
      _resBodyFetched,
      ...pub
    } = e;
    const resMediaMime = e.resMediaMime || "";
    const reqMediaMime = e.reqMediaMime || "";
    return {
      ...pub,
      resourceType: e.resourceType || classifyResourceType(e),
      hasMediaPreview: Boolean(_resMediaBase64),
      resMediaMime,
      reqMediaMime,
      ...(includeMedia && _resMediaBase64 && resMediaMime
        ? { resBodyDataUrl: `data:${resMediaMime};base64,${_resMediaBase64}` }
        : {}),
      ...(includeMedia && _reqMediaBase64 && reqMediaMime
        ? { reqBodyDataUrl: `data:${reqMediaMime};base64,${_reqMediaBase64}` }
        : {}),
      source: "cdp",
      suggestedFocus: suggestFocusPattern(e.host),
      curl: buildCurlCommand(pub),
    };
  }

  async getEntryDetailAsync(id, { includeMedia = false } = {}) {
    const e = this.entryById.get(Number(id));
    if (!e) return null;

    const pending = [];
    if (e._reqBodyPromise) pending.push(e._reqBodyPromise);
    if (e._resBodyPromise) pending.push(e._resBodyPromise);
    if (pending.length > 0) {
      await Promise.race([Promise.allSettled(pending), sleepMs(1500)]);
    }

    // On-demand retry if response finished before body was fetched (e.g. late content-type)
    if (
      !e._resBodyFetched &&
      !e.resBody &&
      !e._resMediaBase64 &&
      e._cdpReqId &&
      e.state !== "pending" &&
      this.ws?.readyState === WebSocket.OPEN
    ) {
      const retryP = this._fetchCdpResponseBody(e);
      if (retryP) await Promise.race([retryP, sleepMs(1200)]);
    }

    return this.getEntryDetail(id, { includeMedia });
  }

  sendCdp(method, params = {}, timeoutMs = 4500) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("CDP WebSocket is not connected"));
        return;
      }
      const id = this.cmdId++;
      const timer = setTimeout(() => {
        this.pendingCmds.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      this.pendingCmds.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pendingCmds.delete(id);
        reject(err);
      }
    });
  }

  async connect(target, { rediscoverFn = null, onCleanup = null } = {}) {
    await this.stop({ keepEntries: true });

    if (!target?.wsUrl) {
      throw new Error("Missing CDP target webSocketDebuggerUrl.");
    }

    this.running = true;
    this.target = target;
    this.rediscoverFn = rediscoverFn;
    this.onCleanup = onCleanup;
    this.lastError = null;

    try {
      await this._openSocket(target.wsUrl);
    } catch (err) {
      this.running = false;
      this.connectionState = "disconnected";
      this._clearReconnectTimer();
      this.rediscoverFn = null;
      this.lastError = err?.message || String(err);
      throw err;
    }
    return this.getStatus();
  }

  _openSingleSocket(wsUrl, { origin = null } = {}) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const wsOpts = { handshakeTimeout: 5000 };
      if (origin) wsOpts.origin = origin;
      const ws = new WebSocket(wsUrl, wsOpts);
      this.ws = ws;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        if (this.ws === ws) this.ws = null;
        try { ws.terminate(); } catch {}
        reject(err);
      };

      ws.once("unexpected-response", (_req, res) => {
        const status = res?.statusCode || 0;
        const statusText = res?.statusMessage || "";
        const chunks = [];
        res.on("data", (c) => {
          if (chunks.length < 8) chunks.push(c);
        });
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8").trim().slice(0, 160);
          const err = new Error(
            `Unexpected server response: ${status}${statusText ? ` ${statusText}` : ""}${body && body !== statusText ? ` (${body})` : ""}`
          );
          err.statusCode = status;
          fail(err);
        });
        res.on("error", () => {
          const err = new Error(`Unexpected server response: ${status}`);
          err.statusCode = status;
          fail(err);
        });
      });

      ws.once("open", () => {
        if (this.ws !== ws) {
          try { ws.close(); } catch {}
          return;
        }
        this.connectionState = "connected";
        this.lastError = null;
        settled = true;
        resolve(ws);
      });

      ws.on("error", (err) => {
        if (!settled) {
          fail(err);
        } else {
          this.lastError = err?.message || String(err);
          try { ws.terminate(); } catch {}
        }
      });

      ws.on("message", (raw) => {
        this._handleMessage(raw);
      });

      ws.on("close", () => {
        if (this.ws === ws) {
          this.ws = null;
          this._rejectAllPending("CDP socket closed");
          if (this.running && settled) {
            this.connectionState = "reconnecting";
            this._scheduleReconnect();
          } else {
            this.connectionState = "disconnected";
          }
        }
      });
    });
  }

  async _openSocket(wsUrl) {
    this._clearReconnectTimer();
    this.entryByReqId.clear();
    this.orphanExtraReqHeaders.clear();
    this.orphanEventsByReqId.clear();
    this.connectionState = "connecting";

    const httpOrigin = deriveHttpOrigin(wsUrl);
    const preferOrigin = shouldSendOriginInitially(wsUrl, this.target);
    const firstOrigin = preferOrigin ? httpOrigin : null;

    try {
      await this._openSingleSocket(wsUrl, { origin: firstOrigin });
    } catch (err) {
      const code = err?.statusCode;
      // Auto-negotiate Origin header across React Native dev-middleware (requires local Origin,
      // returning 401 when omitted) and Chromium WebView/Chrome (rejects Origin with 403).
      const canRetryWithOrigin = !firstOrigin && httpOrigin && (code === 401 || code === 403);
      const canRetryWithoutOrigin = Boolean(firstOrigin) && code === 403;
      if (canRetryWithOrigin || canRetryWithoutOrigin) {
        try {
          await this._openSingleSocket(wsUrl, {
            origin: canRetryWithOrigin ? httpOrigin : null,
          });
        } catch (retryErr) {
          this.lastError = retryErr?.message || String(retryErr);
          throw retryErr;
        }
      } else {
        this.lastError = err?.message || String(err);
        throw err;
      }
    }

    // Enable Network domain first (native in Chromium WebView & React Native 0.76+ Fusebox)
    let nativeNetworkOk = false;
    try {
      await this.sendCdp("Network.enable", {
        maxTotalBufferSize: 10_000_000,
        maxResourceBufferSize: 5_000_000,
      });
      nativeNetworkOk = true;
      this.hookMode = "cdp-network";
    } catch {
      try {
        await this.sendCdp("Network.enable", {});
        nativeNetworkOk = true;
        this.hookMode = "cdp-network";
      } catch {
        nativeNetworkOk = false;
      }
    }

    // Fallback for older React Native / Hermes targets lacking CDP Network domain
    if (!nativeNetworkOk) {
      try {
        await this.sendCdp("Runtime.enable", {});
        await this.sendCdp("Runtime.addBinding", { name: "__agyNetEmit" });
        await this.sendCdp("Runtime.evaluate", {
          expression: RUNTIME_FETCH_XHR_HOOK,
          silent: true,
        });
        this.hookMode = "runtime-hook";
      } catch (err) {
        this.lastError = `CDP Network.enable and Runtime fallback unavailable: ${err?.message || err}`;
      }
    }
  }

  _rejectAllPending(reason) {
    for (const [, p] of this.pendingCmds) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pendingCmds.clear();
  }

  _clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _scheduleReconnect() {
    this._clearReconnectTimer();
    if (!this.running || !this.rediscoverFn) return;
    this.reconnectTimer = setTimeout(async () => {
      if (!this.running) return;
      try {
        const nextTarget = await this.rediscoverFn(this.target);
        if (nextTarget?.wsUrl && this.running) {
          this.target = nextTarget;
          await this._openSocket(nextTarget.wsUrl);
          return;
        }
      } catch (err) {
        this.lastError = err?.message || String(err);
      }
      if (this.running) this._scheduleReconnect();
    }, 1800);
  }

  _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const pending = this.pendingCmds.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingCmds.delete(msg.id);
        if (msg.error) {
          pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          pending.resolve(msg.result || {});
        }
      }
      return;
    }

    const { method, params } = msg;
    if (!method || !params) return;

    if (method === "Runtime.bindingCalled" && params.name === "__agyNetEmit") {
      this._handleRuntimeHookPayload(params.payload);
      return;
    }

    switch (method) {
      case "Network.requestWillBeSent":
        this._onRequestWillBeSent(params);
        break;
      case "Network.requestWillBeSentExtraInfo":
        this._onRequestExtraInfo(params);
        break;
      case "Network.responseReceived":
        this._onResponseReceived(params);
        break;
      case "Network.responseReceivedExtraInfo":
        this._onResponseExtraInfo(params);
        break;
      case "Network.dataReceived":
        this._onDataReceived(params);
        break;
      case "Network.loadingFinished":
        this._onLoadingFinished(params);
        break;
      case "Network.loadingFailed":
        this._onLoadingFailed(params);
        break;
      case "Network.webSocketCreated":
        this._onWebSocketCreated(params);
        break;
      case "Network.webSocketHandshakeResponseReceived":
        this._onWebSocketHandshake(params);
        break;
      case "Network.webSocketClosed":
        this._onWebSocketClosed(params);
        break;
      default:
        break;
    }
  }

  _onRequestWillBeSent(params) {
    const req = params.request || {};
    const url = String(req.url || "");
    if (!url || url.startsWith("data:") || url.startsWith("blob:")) return;

    const reqId = params.requestId ? String(params.requestId) : "";
    const method = String(req.method || "GET").toUpperCase();
    const now = Date.now();
    const existing = reqId ? this.entryByReqId.get(reqId) : null;
    const redirectFromUrl = params.redirectResponse ? String(params.redirectResponse.url || "") : "";

    if (existing) {
      if (!params.redirectResponse) {
        // Mirror Chromium DevTools NetworkDispatcher.requestWillBeSent:
        // Ignore duplicate requestWillBeSent notifications for an already-tracked requestId
        // when no redirectResponse is present (e.g. Expo OkHttp interceptor duplicate broadcasts).
        return;
      }
      // Guard against duplicate re-broadcast of the same redirect hop
      if (
        existing._redirectFromUrl &&
        existing._redirectFromUrl === redirectFromUrl &&
        existing.url === url &&
        existing.method === method &&
        now - existing._startedAt < 500
      ) {
        return;
      }
      // Finalize previous redirect hop before recording the redirected request
      existing.status = params.redirectResponse.status || 302;
      existing.statusText = params.redirectResponse.statusText || "Redirect";
      existing.resHeaders = mergeHeadersCI(existing.resHeaders, params.redirectResponse.headers);
      existing.durationMs = Math.max(1, now - existing._startedAt);
      existing.state = "done";
    }

    const parts = parseUrlParts(url);
    let rawPostData = "";
    if (typeof req.postData === "string") {
      rawPostData = req.postData;
    } else if (Array.isArray(req.postDataEntries) && req.postDataEntries.length > 0) {
      rawPostData = req.postDataEntries.map((p) => (typeof p?.bytes === "string" ? p.bytes : "")).join("");
    }
    const reqBody = rawPostData.slice(0, MAX_BODY_CHARS);
    const orphanHdrs = reqId ? this.orphanExtraReqHeaders.get(reqId) : null;
    if (orphanHdrs) this.orphanExtraReqHeaders.delete(reqId);
    const reqHeaders = orphanHdrs ? mergeHeadersCI(req.headers, orphanHdrs) : normalizeHeadersObj(req.headers);

    const cdpType = String(params.type || "");
    const entry = this._recordEntry({
      id: this.nextId++,
      _cdpReqId: reqId,
      _cdpType: cdpType,
      _startedAt: now,
      _dataReceivedBytes: 0,
      _redirectFromUrl: redirectFromUrl,
      _reqBodyPromise: null,
      _resBodyPromise: null,
      _resBodyFetched: false,
      timestamp: now,
      time: formatTimeStamp(now),
      protocol: parts.protocol,
      method,
      url,
      host: parts.host,
      path: parts.path,
      status: 0,
      statusText: "",
      durationMs: 0,
      reqHeaders,
      resHeaders: {},
      reqSize: Buffer.byteLength(reqBody, "utf8"),
      resSize: 0,
      contentType: "",
      resourceType: classifyResourceType({
        method,
        url,
        protocol: parts.protocol,
        cdpType,
        reqHeaders,
      }),
      reqBody,
      reqBinary: false,
      reqBodyTruncated: rawPostData.length > MAX_BODY_CHARS,
      reqMediaMime: "",
      _reqMediaBase64: null,
      resBody: "",
      resBinary: false,
      resBodyTruncated: false,
      resMediaMime: "",
      _resMediaBase64: null,
      state: "pending",
      error: null,
      sslError: false,
      isNoise: this._isNoiseRequest(parts.host, parts.path),
      source: "cdp",
    });

    if (reqId) {
      this.entryByReqId.set(reqId, entry);
      if (!reqBody && req.hasPostData) {
        entry._reqBodyPromise = this.sendCdp("Network.getRequestPostData", { requestId: reqId }, 2500)
          .then((res) => {
            const postData = typeof res?.postData === "string" ? res.postData : "";
            if (!postData) return;
            entry.reqBody = postData.length > MAX_BODY_CHARS ? postData.slice(0, MAX_BODY_CHARS) : postData;
            entry.reqBodyTruncated = postData.length > MAX_BODY_CHARS;
            entry.reqSize = Buffer.byteLength(postData, "utf8");
          })
          .catch(() => {})
          .finally(() => {
            entry._reqBodyPromise = null;
          });
      }
      // Replay any response/data/finish events that arrived slightly before requestWillBeSent
      this._flushOrphanEvents(reqId);
    }
  }

  _onRequestExtraInfo(params) {
    const reqId = params.requestId ? String(params.requestId) : "";
    if (!reqId || !params.headers) return;
    const entry = this.entryByReqId.get(reqId);
    if (!entry) {
      const prev = this.orphanExtraReqHeaders.get(reqId);
      this.orphanExtraReqHeaders.set(reqId, prev ? mergeHeadersCI(prev, params.headers) : normalizeHeadersObj(params.headers));
      if (this.orphanExtraReqHeaders.size > 120) {
        const oldest = this.orphanExtraReqHeaders.keys().next().value;
        if (oldest !== undefined) this.orphanExtraReqHeaders.delete(oldest);
      }
      return;
    }
    entry.reqHeaders = mergeHeadersCI(entry.reqHeaders, params.headers);
  }

  _onResponseReceived(params) {
    const reqId = params.requestId ? String(params.requestId) : "";
    const entry = reqId ? this.entryByReqId.get(reqId) : null;
    const res = params.response || {};
    if (!entry) {
      if (reqId) this._bufferOrphanEvent(reqId, "responseReceived", params);
      return;
    }
    entry.status = Number(res.status) || 0;
    entry.statusText = String(res.statusText || "");
    entry.resHeaders = mergeHeadersCI(entry.resHeaders, res.headers);
    entry.contentType = String(res.mimeType || getHeaderCI(entry.resHeaders, "content-type") || "")
      .split(";")[0]
      .trim();
    if (params.type) entry._cdpType = String(params.type);
    entry.resourceType = classifyResourceType({
      method: entry.method,
      url: entry.url,
      contentType: entry.contentType,
      protocol: entry.protocol,
      cdpType: entry._cdpType,
      reqHeaders: entry.reqHeaders,
    });
    if (typeof res.encodedDataLength === "number" && res.encodedDataLength > 0) {
      entry.resSize = res.encodedDataLength;
    }
    // If loadingFinished arrived slightly before responseReceived (out-of-order delivery),
    // update final status state and trigger body fetch now that contentType is known.
    if (entry.state !== "pending") {
      if (!entry.error) {
        entry.state = entry.status >= 400 ? "error" : "done";
      }
      if (!entry.resBody && !entry._resMediaBase64 && !entry._resBodyPromise) {
        entry._resBodyFetched = false;
        this._fetchCdpResponseBody(entry);
      }
    }
  }

  _onResponseExtraInfo(params) {
    const reqId = params.requestId ? String(params.requestId) : "";
    const entry = reqId ? this.entryByReqId.get(reqId) : null;
    if (!entry) {
      if (reqId) this._bufferOrphanEvent(reqId, "responseExtraInfo", params);
      return;
    }
    if (params.statusCode && !entry.status) entry.status = Number(params.statusCode);
    if (params.headers) {
      entry.resHeaders = mergeHeadersCI(entry.resHeaders, params.headers);
      if (!entry.contentType) {
        const ct = getHeaderCI(entry.resHeaders, "content-type").split(";")[0].trim();
        if (ct) {
          entry.contentType = ct;
          entry.resourceType = classifyResourceType({
            method: entry.method,
            url: entry.url,
            contentType: entry.contentType,
            protocol: entry.protocol,
            cdpType: entry._cdpType,
            reqHeaders: entry.reqHeaders,
          });
        }
      }
    }
  }

  _onDataReceived(params) {
    const reqId = params.requestId ? String(params.requestId) : "";
    const entry = reqId ? this.entryByReqId.get(reqId) : null;
    if (!entry) {
      if (reqId) this._bufferOrphanEvent(reqId, "dataReceived", params);
      return;
    }
    const chunkBytes =
      typeof params.encodedDataLength === "number" && params.encodedDataLength > 0
        ? params.encodedDataLength
        : typeof params.dataLength === "number" && params.dataLength > 0
        ? params.dataLength
        : 0;
    if (chunkBytes > 0) {
      entry._dataReceivedBytes = (entry._dataReceivedBytes || 0) + chunkBytes;
      if (entry._dataReceivedBytes > entry.resSize) {
        entry.resSize = entry._dataReceivedBytes;
      }
    }
  }

  _fetchCdpResponseBody(entry) {
    const reqId = entry?._cdpReqId;
    if (!reqId) return null;
    const isText = isTextMime(entry.contentType);
    const isMedia =
      isPreviewableMediaMime(entry.contentType) ||
      entry.resourceType === "img" ||
      entry.resourceType === "media" ||
      entry.contentType.toLowerCase() === "application/octet-stream";
    const withinMediaLimit = !entry.resSize || entry.resSize <= MAX_MEDIA_CAPTURE_BYTES;

    if (!isText && !(isMedia && withinMediaLimit)) {
      entry._resBodyFetched = true;
      if (entry.contentType && !entry.resBody) {
        entry.resBody = `[Binary ${entry.contentType} · ${entry.resSize} bytes]`;
        entry.resBinary = true;
      }
      return null;
    }

    const p = this.sendCdp("Network.getResponseBody", { requestId: reqId }, 3500)
      .then((res) => {
        if (!res || typeof res.body !== "string") return;
        if (res.base64Encoded) {
          const buf = Buffer.from(res.body, "base64");
          if (!entry.resSize) entry.resSize = buf.length;
          const detected = detectBinaryMediaMime(buf, entry.contentType);
          if (detected === "image/svg+xml") {
            entry.resBody = buf.toString("utf8").slice(0, MAX_BODY_CHARS);
            entry.resBinary = false;
            entry.resMediaMime = "image/svg+xml";
            if (buf.length <= MAX_MEDIA_CAPTURE_BYTES) {
              entry._resMediaBase64 = res.body;
              this._pruneMediaCache();
            }
            return;
          }
          if (detected && !isTextMime(detected)) {
            entry.resBody = `[Binary ${detected} · ${buf.length} bytes]`;
            entry.resBinary = true;
            entry.resMediaMime = detected;
            if (!entry.contentType || entry.contentType.toLowerCase() === "application/octet-stream") {
              entry.contentType = detected;
            }
            entry.resourceType = classifyResourceType({
              method: entry.method,
              url: entry.url,
              contentType: detected,
              protocol: entry.protocol,
              cdpType: entry._cdpType,
              reqHeaders: entry.reqHeaders,
            });
            if (buf.length <= MAX_MEDIA_CAPTURE_BYTES) {
              entry._resMediaBase64 = res.body;
              this._pruneMediaCache();
            }
            return;
          }
          if (!isText) {
            entry.resBody = `[Binary ${entry.contentType || "data"} · ${buf.length} bytes]`;
            entry.resBinary = true;
            return;
          }
          const text = buf.toString("utf8");
          entry.resBody = text.length > MAX_BODY_CHARS ? text.slice(0, MAX_BODY_CHARS) : text;
          entry.resBodyTruncated = text.length > MAX_BODY_CHARS;
          return;
        }

        // Non-base64 text payload (could also be inline SVG)
        const text = res.body;
        if (text.length > MAX_BODY_CHARS) {
          entry.resBody = text.slice(0, MAX_BODY_CHARS);
          entry.resBodyTruncated = true;
        } else {
          entry.resBody = text;
        }
        if (!entry.resSize) {
          entry.resSize = Buffer.byteLength(text, "utf8");
        }
        const ctLower = String(entry.contentType || "").toLowerCase();
        if (ctLower === "image/svg+xml" || /^<svg[\s>]/i.test(text.trimStart())) {
          const rawSvg = Buffer.from(text, "utf8");
          entry.resMediaMime = "image/svg+xml";
          if (!entry._cdpType) entry.resourceType = "img";
          if (rawSvg.length <= MAX_MEDIA_CAPTURE_BYTES) {
            entry._resMediaBase64 = rawSvg.toString("base64");
            this._pruneMediaCache();
          }
        }
      })
      .catch(() => {
        // Body already evicted or unavailable (e.g. 204 / preflight / binary)
      })
      .finally(() => {
        entry._resBodyFetched = true;
        entry._resBodyPromise = null;
      });

    entry._resBodyPromise = p;
    return p;
  }

  _onLoadingFinished(params) {
    const reqId = params.requestId ? String(params.requestId) : "";
    const entry = reqId ? this.entryByReqId.get(reqId) : null;
    if (!entry) {
      if (reqId) this._bufferOrphanEvent(reqId, "loadingFinished", params);
      return;
    }
    if (typeof params.encodedDataLength === "number" && params.encodedDataLength > 0) {
      entry.resSize = params.encodedDataLength;
    } else if (entry._dataReceivedBytes > 0 && entry._dataReceivedBytes > entry.resSize) {
      entry.resSize = entry._dataReceivedBytes;
    }
    if (entry.state === "pending") {
      entry.durationMs = Math.max(1, Date.now() - entry._startedAt);
      entry.state = entry.status >= 400 ? "error" : "done";
    }
    if (!entry._resBodyFetched && !entry._resBodyPromise) {
      this._fetchCdpResponseBody(entry);
    }
  }

  _onLoadingFailed(params) {
    const reqId = params.requestId ? String(params.requestId) : "";
    const entry = reqId ? this.entryByReqId.get(reqId) : null;
    if (!entry) {
      if (reqId) this._bufferOrphanEvent(reqId, "loadingFailed", params);
      return;
    }
    if (params.type && !entry._cdpType) {
      entry._cdpType = String(params.type);
      entry.resourceType = classifyResourceType({
        method: entry.method,
        url: entry.url,
        contentType: entry.contentType,
        protocol: entry.protocol,
        cdpType: entry._cdpType,
        reqHeaders: entry.reqHeaders,
      });
    }
    if (entry.state === "pending") {
      entry.durationMs = Math.max(1, Date.now() - entry._startedAt);
    }
    entry.state = "error";
    entry.error = params.errorText || (params.canceled ? "Canceled" : params.blockedReason || "Request failed");
  }

  _onWebSocketCreated(params) {
    const url = String(params.url || "");
    if (!url) return;
    const parts = parseUrlParts(url);
    const now = Date.now();
    const entry = this._recordEntry({
      id: this.nextId++,
      _cdpReqId: params.requestId,
      _startedAt: now,
      timestamp: now,
      time: formatTimeStamp(now),
      protocol: parts.protocol === "wss" ? "wss" : "ws",
      method: "WS",
      url,
      host: parts.host,
      path: parts.path,
      status: 101,
      statusText: "Switching Protocols",
      durationMs: 0,
      reqHeaders: {},
      resHeaders: {},
      reqSize: 0,
      resSize: 0,
      contentType: "websocket",
      resourceType: "ws",
      reqBody: "",
      resBody: "[WebSocket connection]",
      state: "done",
      error: null,
      sslError: false,
      isNoise: this._isNoiseRequest(parts.host, parts.path),
      source: "cdp",
    });
    if (params.requestId) this.entryByReqId.set(params.requestId, entry);
  }

  _onWebSocketHandshake(params) {
    const entry = this.entryByReqId.get(params.requestId);
    if (!entry || !params.response) return;
    entry.status = Number(params.response.status) || 101;
    entry.statusText = String(params.response.statusText || "Switching Protocols");
    entry.resHeaders = normalizeHeadersObj(params.response.headers);
  }

  _onWebSocketClosed(params) {
    const entry = this.entryByReqId.get(params.requestId);
    if (!entry) return;
    entry.durationMs = Math.max(1, Date.now() - entry._startedAt);
  }

  _handleRuntimeHookPayload(payloadStr) {
    let ev;
    try {
      ev = JSON.parse(String(payloadStr || "{}"));
    } catch {
      return;
    }
    if (ev.type === "req") {
      const parts = parseUrlParts(ev.url);
      const now = ev.ts || Date.now();
      const entry = this._recordEntry({
        id: this.nextId++,
        _cdpReqId: ev.id,
        _startedAt: now,
        timestamp: now,
        time: formatTimeStamp(now),
        protocol: parts.protocol,
        method: String(ev.method || "GET").toUpperCase(),
        url: String(ev.url || ""),
        host: parts.host,
        path: parts.path,
        status: 0,
        statusText: "",
        durationMs: 0,
        reqHeaders: normalizeHeadersObj(ev.reqHeaders),
        resHeaders: {},
        reqSize: Buffer.byteLength(String(ev.reqBody || ""), "utf8"),
        resSize: 0,
        contentType: "",
        resourceType: classifyResourceType({
          method: String(ev.method || "GET").toUpperCase(),
          url: String(ev.url || ""),
          protocol: parts.protocol,
          cdpType: "Fetch",
          reqHeaders: normalizeHeadersObj(ev.reqHeaders),
        }),
        reqBody: String(ev.reqBody || ""),
        reqBinary: false,
        reqBodyTruncated: false,
        resBody: "",
        resBinary: false,
        resBodyTruncated: false,
        state: "pending",
        error: null,
        sslError: false,
        isNoise: this._isNoiseRequest(parts.host, parts.path),
        source: "cdp",
      });
      this.entryByReqId.set(ev.id, entry);
    } else if (ev.type === "res") {
      const entry = this.entryByReqId.get(ev.id);
      if (!entry) return;
      entry.status = Number(ev.status) || 0;
      entry.statusText = String(ev.statusText || "");
      entry.resHeaders = normalizeHeadersObj(ev.resHeaders);
      entry.contentType = String(entry.resHeaders["content-type"] || entry.resHeaders["Content-Type"] || "")
        .split(";")[0]
        .trim();
      entry.resourceType = classifyResourceType({
        method: entry.method,
        url: entry.url,
        contentType: entry.contentType,
        protocol: entry.protocol,
        cdpType: "Fetch",
        reqHeaders: entry.reqHeaders,
      });
      entry.resBody = String(ev.resBody || "");
      entry.resSize = Buffer.byteLength(entry.resBody, "utf8");
      entry.durationMs = Math.max(1, Number(ev.dur) || Date.now() - entry._startedAt);
      entry.state = entry.status >= 400 ? "error" : "done";
    } else if (ev.type === "err") {
      const entry = this.entryByReqId.get(ev.id);
      if (!entry) return;
      entry.durationMs = Math.max(1, Number(ev.dur) || Date.now() - entry._startedAt);
      entry.state = "error";
      entry.error = String(ev.error || "Network request failed");
    }
  }

  async stop({ keepEntries = true } = {}) {
    this.running = false;
    this._clearReconnectTimer();
    this._rejectAllPending("CDP stopped");
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try { ws.close(); } catch {}
    }
    this.connectionState = "disconnected";
    this.hookMode = null;
    this.rediscoverFn = null;
    const cleanup = this.onCleanup;
    this.onCleanup = null;
    if (cleanup) {
      await Promise.resolve(cleanup()).catch(() => {});
    }
    if (!keepEntries) this.clear();
    return this.getStatus();
  }
}
