import { App } from "@modelcontextprotocol/ext-apps";

// ============================================================================
// Dual-Host Bridge (Antigravity MCP Apps <-> Orca Isolated Panel Frame)
// ============================================================================
// Auto-detects `window.orca` (Orca's frozen isolated-frame bridge) vs standard
// MCP Apps (`@modelcontextprotocol/ext-apps`). On Antigravity, delegates
// directly to the original MCP Apps `App` and native `WebSocket` with zero
// behavioral change. On Orca, routes all tool RPCs, H.264 video batches,
// coalesced touch/keyboard events, theming, external links, and agent context
// attachments through Orca's sanctioned `window.orca.plugin` IPC channel
// while respecting Orca's strict session network fence and rate budgets.

export function isOrcaHost() {
  return (
    typeof window !== "undefined" &&
    typeof window.orca === "object" &&
    window.orca !== null &&
    typeof window.orca.plugin?.request === "function"
  );
}

function getOrcaColorScheme() {
  if (typeof document === "undefined") return "dark";
  const cl = document.documentElement.classList;
  if (cl.contains("light")) return "light";
  if (cl.contains("dark")) return "dark";
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)")?.matches) {
    return "light";
  }
  return "dark";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    bin += String.fromCharCode.apply(null, slice);
  }
  return btoa(bin);
}

function base64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out.buffer;
}

async function orcaRequestWithRetry(name, input, { timeoutMs = 30000, maxRetries = 2 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await window.orca.plugin.request(name, input, { timeoutMs });
    } catch (err) {
      if (err?.code === "rate_limited" && attempt < maxRetries) {
        attempt++;
        const waitMs = Math.min(Math.max(Number(err.retryAfterMs) || 300, 120), 3000);
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
}

// Shared demultiplexer for `orca.panels.post("stream.batch", ...)` messages
const activeVirtualSockets = new Map();
let batchListenerInstalled = false;
let cleanupListenerInstalled = false;

function ensureOrcaStreamRouter() {
  if (batchListenerInstalled || !isOrcaHost()) return;
  batchListenerInstalled = true;

  window.orca.plugin.on("stream.batch", (payload) => {
    if (!payload || typeof payload !== "object") return;
    const sock = activeVirtualSockets.get(payload.sessionId);
    if (!sock) return;
    sock._handleWorkerBatch(payload);
  });

  if (!cleanupListenerInstalled && typeof window !== "undefined") {
    cleanupListenerInstalled = true;
    const closeAll = () => {
      for (const sock of [...activeVirtualSockets.values()]) {
        try {
          sock.close(1001, "Panel unloaded");
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener("pagehide", closeAll);
    window.addEventListener("beforeunload", closeAll);
  }
}

function parseStreamUrl(rawUrl) {
  try {
    const u = new URL(rawUrl, "orca://stream/");
    const params = {};
    for (const [k, v] of u.searchParams.entries()) {
      params[k] = v;
    }
    const channel = params.channel === "events" ? "events" : "video";
    return { channel, params };
  } catch {
    return { channel: "video", params: {} };
  }
}

// ============================================================================
// OrcaVirtualWebSocket
// ============================================================================
// Implements the subset of the standard WebSocket API used by Android & iOS
// streaming + event bus clients, backed by Orca worker IPC:
// - Incoming H.264 NAL units & control JSON arrive via `orca.panels.post("stream.batch")`
//   (up to 200 posts / 10s, 256 KiB each, with automatic multi-chunk reassembly).
// - Outgoing touch/key/control frames flush via `window.orca.plugin.request("stream.send")`
//   with continuous-move coalescing (~85ms cadence) to stay comfortably within
//   Orca's 120 msg / 10s panel-to-host budget without dropping clicks or keys.

class OrcaVirtualWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  constructor(url) {
    this.url = String(url);
    this.readyState = OrcaVirtualWebSocket.CONNECTING;
    this.binaryType = "arraybuffer";
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;

    this._sessionId = null;
    this._closed = false;
    this._chunkBuffers = new Map();
    this._urgentQueue = [];
    this._moveMap = new Map();
    this._flushTimer = null;
    this._flushing = false;
    this._lastSendAt = 0;
    this._rateLimitUntil = 0;

    ensureOrcaStreamRouter();
    void this._open();
  }

  async _open() {
    const { channel, params } = parseStreamUrl(this.url);
    try {
      const res = await orcaRequestWithRetry("stream.open", { channel, params }, { timeoutMs: 15000 });
      if (this._closed) {
        if (res?.sessionId) {
          window.orca.plugin.request("stream.close", { sessionId: res.sessionId }).catch(() => {});
        }
        return;
      }
      if (!res?.sessionId) {
        throw new Error(res?.error || "Failed to open Orca stream session");
      }
      this._sessionId = res.sessionId;
      activeVirtualSockets.set(this._sessionId, this);
      this.readyState = OrcaVirtualWebSocket.OPEN;
      if (typeof this.onopen === "function") {
        this.onopen({ type: "open", target: this });
      }
      // Deliver any initial meta/frames returned immediately by stream.open
      if (Array.isArray(res.texts) || Array.isArray(res.frames)) {
        this._handleWorkerBatch(res);
      }
      // Flush anything queued during handshake
      if (this._urgentQueue.length > 0 || this._moveMap.size > 0) {
        this._scheduleFlush(0);
      }
    } catch (err) {
      if (this._closed) return;
      this.readyState = OrcaVirtualWebSocket.CLOSED;
      if (typeof this.onerror === "function") {
        this.onerror({ type: "error", error: err, message: err?.message || String(err) });
      }
      if (typeof this.onclose === "function") {
        this.onclose({ type: "close", code: 1006, reason: err?.message || "Connection failed" });
      }
    }
  }

  _handleWorkerBatch(payload) {
    if (this._closed || this.readyState === OrcaVirtualWebSocket.CLOSED) return;

    if (Array.isArray(payload.texts)) {
      for (const txt of payload.texts) {
        if (typeof txt === "string" && typeof this.onmessage === "function") {
          this.onmessage({ data: txt });
        }
      }
    }

    if (Array.isArray(payload.frames)) {
      for (const item of payload.frames) {
        if (!item) continue;
        let fullB64 = null;
        if (typeof item === "string") {
          fullB64 = item;
        } else if (typeof item.b === "string" && !item.cid) {
          fullB64 = item.b;
        } else if (item.cid && typeof item.b === "string") {
          fullB64 = this._appendChunk(item);
        }
        if (fullB64 && typeof this.onmessage === "function") {
          try {
            const ab = base64ToArrayBuffer(fullB64);
            this.onmessage({ data: ab });
          } catch {
            // skip malformed frame
          }
        }
      }
    }

    if (payload.closed) {
      this._finalizeLocalClose(payload.closeCode || 1000, payload.closeReason || "Stream closed");
    }
  }

  _appendChunk({ cid, idx, total, b }) {
    if (!Number.isInteger(idx) || !Number.isInteger(total) || total <= 0 || idx < 0 || idx >= total) {
      return null;
    }
    let entry = this._chunkBuffers.get(cid);
    if (!entry) {
      if (this._chunkBuffers.size >= 8) {
        const oldestKey = this._chunkBuffers.keys().next().value;
        this._chunkBuffers.delete(oldestKey);
      }
      entry = { parts: new Array(total), received: 0, total };
      this._chunkBuffers.set(cid, entry);
    }
    if (entry.parts[idx] === undefined) {
      entry.parts[idx] = b;
      entry.received++;
    }
    if (entry.received >= entry.total) {
      this._chunkBuffers.delete(cid);
      return entry.parts.join("");
    }
    return null;
  }

  send(data) {
    if (this._closed || this.readyState !== OrcaVirtualWebSocket.OPEN) return;

    // 1) Binary touch/key buffer (used by iOS native HID)
    if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      const bytes =
        data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const b64 = bytesToBase64(bytes);
      const item = { bin: b64 };

      // Check iOS 20-byte touch move signature: byte0 in (1, 2), byte1 === 1 ('m')
      const isMove = bytes.length >= 2 && (bytes[0] === 1 || bytes[0] === 2) && bytes[1] === 1;
      if (isMove) {
        this._moveMap.set(`bin:${bytes[0]}`, item);
        this._scheduleFlush(85);
      } else {
        // Flush pending moves right before a DOWN/UP/KEY so gesture endpoint is exact
        this._drainMovesIntoUrgent();
        this._urgentQueue.push(item);
        this._scheduleFlush(6);
      }
      return;
    }

    // 2) JSON text command (Android scrcpy control & iOS JSON control)
    const str = typeof data === "string" ? data : String(data ?? "");
    let moveKey = null;
    if (str.includes('"phase":"m"') || str.includes('"phase": "m"')) {
      try {
        const parsed = JSON.parse(str);
        if (parsed?.type === "touch" && parsed.phase === "m") {
          moveKey = `touch:${parsed.pointerId ?? 1}`;
        } else if (parsed?.type === "touch2" && parsed.phase === "m") {
          moveKey = "touch2";
        }
      } catch {
        // treat as urgent text
      }
    }

    const item = { txt: str };
    if (moveKey) {
      this._moveMap.set(moveKey, item);
      this._scheduleFlush(85);
    } else {
      this._drainMovesIntoUrgent();
      this._urgentQueue.push(item);
      this._scheduleFlush(6);
    }
  }

  _drainMovesIntoUrgent() {
    if (this._moveMap.size === 0) return;
    for (const item of this._moveMap.values()) {
      this._urgentQueue.push(item);
    }
    this._moveMap.clear();
  }

  _scheduleFlush(delayMs) {
    if (this._closed || !this._sessionId) return;
    const now = Date.now();
    const earliest = Math.max(now + delayMs, this._rateLimitUntil);
    const wait = Math.max(0, earliest - now);

    if (this._flushTimer !== null) {
      if (delayMs <= 10 && wait <= 10) {
        clearTimeout(this._flushTimer);
        this._flushTimer = null;
      } else {
        return;
      }
    }

    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      void this._flush();
    }, wait);
  }

  async _flush() {
    if (this._flushing || this._closed || !this._sessionId) return;
    if (this._urgentQueue.length === 0 && this._moveMap.size === 0) return;

    const now = Date.now();
    if (now < this._rateLimitUntil) {
      this._scheduleFlush(this._rateLimitUntil - now);
      return;
    }

    this._flushing = true;
    const batch = [];
    while (this._urgentQueue.length > 0 && batch.length < 32) {
      batch.push(this._urgentQueue.shift());
    }
    if (batch.length < 32 && this._moveMap.size > 0) {
      for (const item of this._moveMap.values()) {
        batch.push(item);
      }
      this._moveMap.clear();
    }

    try {
      this._lastSendAt = Date.now();
      await window.orca.plugin.request(
        "stream.send",
        { sessionId: this._sessionId, messages: batch },
        { timeoutMs: 10000 }
      );
    } catch (err) {
      if (err?.code === "rate_limited") {
        const retryMs = Math.min(Math.max(Number(err.retryAfterMs) || 400, 150), 2500);
        this._rateLimitUntil = Date.now() + retryMs;
        // Re-queue non-move urgent items so clicks/keys are never lost
        const urgentRestored = batch.filter((m) => !(m.txt && m.txt.includes('"phase":"m"')));
        if (urgentRestored.length > 0) {
          this._urgentQueue.unshift(...urgentRestored);
        }
      }
    } finally {
      this._flushing = false;
      if (!this._closed && (this._urgentQueue.length > 0 || this._moveMap.size > 0)) {
        const gap = Math.max(85 - (Date.now() - this._lastSendAt), 10);
        this._scheduleFlush(this._urgentQueue.length > 0 ? 12 : gap);
      }
    }
  }

  _finalizeLocalClose(code, reason) {
    if (this._closed) return;
    this._closed = true;
    if (this._flushTimer !== null) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
    }
    if (this._sessionId) {
      activeVirtualSockets.delete(this._sessionId);
      this._sessionId = null;
    }
    this._chunkBuffers.clear();
    this._urgentQueue.length = 0;
    this._moveMap.clear();
    this.readyState = OrcaVirtualWebSocket.CLOSED;
    if (typeof this.onclose === "function") {
      this.onclose({ type: "close", code, reason });
    }
  }

  close(code = 1000, reason = "") {
    if (this._closed) return;
    const sid = this._sessionId;
    this._finalizeLocalClose(code, reason);
    if (sid && isOrcaHost()) {
      window.orca.plugin.request("stream.close", { sessionId: sid }, { timeoutMs: 5000 }).catch(() => {});
    }
  }
}

export function createHostWebSocket(url) {
  if (isOrcaHost() || String(url || "").startsWith("orca://")) {
    return new OrcaVirtualWebSocket(url);
  }
  return new WebSocket(url);
}

// ============================================================================
// OrcaHostApp (Drop-in MCP Apps `App` Facade for Orca Panels)
// ============================================================================
class OrcaHostApp {
  constructor() {
    this.isOrca = true;
    this.ontoolinput = null;
    this.ontoolresult = null;
    this.onhostcontextchanged = null;
    this._disposables = [];
  }

  async connect() {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-host", "orca");
    }
    if (typeof window.orca.on === "function") {
      const sub = window.orca.on("theme", ({ colorScheme }) => {
        if (typeof this.onhostcontextchanged === "function") {
          this.onhostcontextchanged({ theme: colorScheme || getOrcaColorScheme() });
        }
      });
      if (sub && typeof sub.dispose === "function") {
        this._disposables.push(sub);
      }
    }
  }

  getHostContext() {
    return { theme: getOrcaColorScheme() };
  }

  getHostCapabilities() {
    return {
      updateModelContext: true,
      openLinks: true,
    };
  }

  async callServerTool({ name, arguments: args = {} }) {
    const timeoutMs =
      name === "app_profiler" || name === "app_interact" || name === "app_apps" || name === "app_network"
        ? 120000
        : 45000;
    return orcaRequestWithRetry("tool.call", { name, args }, { timeoutMs });
  }

  async updateModelContext({ content = [] }) {
    return orcaRequestWithRetry("host.attachContext", { content }, { timeoutMs: 30000 });
  }

  async openLink({ url }) {
    if (!url) return { opened: false };
    if (window.orca.shell && typeof window.orca.shell.openExternal === "function") {
      try {
        const res = await window.orca.shell.openExternal(url);
        if (res?.opened || res?.reason === "cancelled") return res;
      } catch {
        // Fall through to worker fallback if outside transient user activation
      }
    }
    return orcaRequestWithRetry("host.openExternal", { url }, { timeoutMs: 10000 });
  }
}

export function createHostApp({ name, version }) {
  if (isOrcaHost()) {
    return new OrcaHostApp();
  }
  return new App({ name, version }, {});
}
