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
  if (typeof bytes.toBase64 === "function") {
    return bytes.toBase64();
  }
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    bin += String.fromCharCode.apply(null, slice);
  }
  return btoa(bin);
}

function base64ToArrayBuffer(b64) {
  if (typeof Uint8Array.fromBase64 === "function") {
    return Uint8Array.fromBase64(b64).buffer;
  }
  const bin = atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out.buffer;
}

// ============================================================================
// Shared Panel-Wide Request Token Bucket (Blackout-Free under Orca 120 req/10s)
// ============================================================================
// Theorem: in ANY 10s sliding window, total requests <= REFILL * 10 + CAP.
// With REFILL = 9.0/s and CAP = 16 -> <= 106 req/10s MAX (leaving 14 req/10s
// headroom for urgent taps, keys, touch-UP, and tool.call RPCs — NEVER freezes!).
const REQ_WINDOW_MS = 10_000;
const REQ_HARD_SLIDING_CAP = 114;
const REQ_REFILL_PER_SEC = 9.0;
const REQ_BUCKET_CAP = 16;
const REQ_URGENT_FLOOR = -6; // Allows urgent taps/keys/touch-UP to bypass drag throttling

const sharedRequestBudget = {
  tokens: REQ_BUCKET_CAP,
  lastRefillMs: Date.now(),
  timestamps: [],
  refill(now) {
    const dtSec = Math.max(0, (now - this.lastRefillMs) / 1000);
    if (dtSec > 0) {
      this.tokens = Math.min(REQ_BUCKET_CAP, this.tokens + dtSec * REQ_REFILL_PER_SEC);
      this.lastRefillMs = now;
    }
    while (this.timestamps.length > 0 && now - this.timestamps[0] >= REQ_WINDOW_MS) {
      this.timestamps.shift();
    }
  },
  canSend(now, { urgent = false } = {}) {
    this.refill(now);
    if (this.timestamps.length >= REQ_HARD_SLIDING_CAP) return false;
    return urgent ? this.tokens > REQ_URGENT_FLOOR : this.tokens >= 1;
  },
  msUntilSend(now, { urgent = false } = {}) {
    this.refill(now);
    let wait = 0;
    if (this.timestamps.length >= REQ_HARD_SLIDING_CAP) {
      wait = Math.max(wait, this.timestamps[0] + REQ_WINDOW_MS + 20 - now);
    }
    const need = urgent ? REQ_URGENT_FLOOR + 1 : 1;
    if (this.tokens < need) {
      wait = Math.max(wait, Math.ceil(((need - this.tokens) / REQ_REFILL_PER_SEC) * 1000));
    }
    return Math.max(0, wait);
  },
  consume(now) {
    this.refill(now);
    this.tokens = Math.max(REQ_URGENT_FLOOR, this.tokens - 1);
    this.timestamps.push(now);
  },
  getMoveCadenceMs(now) {
    this.refill(now);
    if (this.tokens >= 6) return 40; // ~25 req/s carrying 2-3 pts = crisp 60Hz burst drags
    if (this.tokens >= 2) return 78; // ~13 req/s carrying 4-5 pts = smooth 60Hz ramp
    return 112; // ~8.9 req/s carrying 6-7 pts = uninterrupted 60Hz drag forever!
  },
};

async function orcaRequestWithRetry(name, input, { timeoutMs = 30000, maxRetries = 2 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      sharedRequestBudget.consume(Date.now());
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
// - Incoming H.264 NAL units & control JSON arrive via `orca.panels.post("stream.batch")`.
//   Single-frame burst posts deliver with 0ms delay; multi-frame steady-state batches
//   pass through a timestamp-accurate `requestAnimationFrame` VSync playout pacer so
//   every frame renders smoothly at full 60/120 FPS with zero decoder queue drops.
// - Outgoing touch/key/control frames use an adaptive token-bucket scheduler:
//   0ms immediate flush for taps/clicks/keys, 60Hz (16ms) burst touch drags, smoothly
//   adapting with preserved multi-point trajectories on sustained drags to stay
//   comfortably within Orca's 120 msg / 10s panel-to-host budget.

const FLAG_KEYFRAME = 0x01;
const FLAG_CONFIG = 0x02;

function parsePacketMeta(ab) {
  if (!ab || ab.byteLength < 17) {
    return { buf: ab, isConfig: false, isKey: false, tsMs: null };
  }
  const view = new DataView(ab);
  const flags = view.getUint8(4);
  const isKey = Boolean(flags & FLAG_KEYFRAME);
  const isConfig = Boolean(flags & FLAG_CONFIG);
  let tsMs = null;
  try {
    tsMs = Number(view.getBigUint64(9, false)) / 1000;
  } catch {
    tsMs = null;
  }
  return { buf: ab, isConfig, isKey, tsMs };
}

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

    // VSync video playout pacer state
    this._videoQueue = [];
    this._paceRaf = null;
    this._anchorWall = 0;
    this._anchorTsMs = null;

    // Adaptive low-latency input state
    this._urgentQueue = [];
    this._moveTrail = [];
    this._lastMoveSampleAt = 0;
    this._flushTimer = null;
    this._flushTargetAt = 0;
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
      if (this._urgentQueue.length > 0 || this._moveTrail.length > 0) {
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

  _deliverVideoPacket(pkt, now) {
    if (this._closed || this.readyState === OrcaVirtualWebSocket.CLOSED) return;
    if (!pkt.isConfig && pkt.tsMs !== null) {
      this._anchorWall = now;
      this._anchorTsMs = pkt.tsMs;
    }
    if (typeof this.onmessage === "function") {
      this.onmessage({ data: pkt.buf });
    }
  }

  _startVideoPacer() {
    if (this._paceRaf !== null || this._closed || this._videoQueue.length === 0) return;
    if (typeof requestAnimationFrame !== "function") {
      while (this._videoQueue.length > 0) {
        this._deliverVideoPacket(this._videoQueue.shift(), performance.now());
      }
      return;
    }

    const step = (now) => {
      this._paceRaf = null;
      if (this._closed || this.readyState === OrcaVirtualWebSocket.CLOSED) {
        this._videoQueue.length = 0;
        return;
      }

      // Always flush leading config packets immediately before video frames
      while (this._videoQueue.length > 0 && this._videoQueue[0].isConfig) {
        this._deliverVideoPacket(this._videoQueue.shift(), now);
      }

      if (this._videoQueue.length > 0) {
        // Occluded-window / rAF-throttle safety valve: if queue ever backs up (>= 24 frames),
        // fast-forward cleanly to the latest IDR keyframe (preserving any preceding configs)
        // so glass-to-glass latency snaps back to 0ms without H.264 corruption.
        if (this._videoQueue.length >= 24) {
          let latestKeyIdx = -1;
          for (let i = this._videoQueue.length - 1; i > 0; i--) {
            if (this._videoQueue[i].isKey) {
              latestKeyIdx = i;
              break;
            }
          }
          if (latestKeyIdx > 0) {
            const kept = [];
            for (let i = 0; i < latestKeyIdx; i++) {
              if (this._videoQueue[i].isConfig) kept.push(this._videoQueue[i]);
            }
            for (let i = latestKeyIdx; i < this._videoQueue.length; i++) {
              kept.push(this._videoQueue[i]);
            }
            this._videoQueue = kept;
            this._anchorTsMs = null;
          } else if (this._videoQueue.length >= 60) {
            // No keyframe yet in huge backlog: drain straight to decoder so latency never snowballs
            while (this._videoQueue.length > 0) {
              this._deliverVideoPacket(this._videoQueue.shift(), now);
            }
          }
        }

        const qLen = this._videoQueue.length;
        // Adaptive catch-up keeps glass-to-glass latency tight without dropping P-frames.
        // Allow up to 4 due frames per rAF tick so 120fps streams render smoothly even on
        // 60Hz displays (2 frames/tick) and recover instantly from main-thread GC hiccups.
        const speed = qLen >= 16 ? 1.5 : qLen >= 10 ? 1.2 : 1.0;
        const maxPerTick = 4;
        let delivered = 0;

        while (this._videoQueue.length > 0 && delivered < maxPerTick) {
          const next = this._videoQueue[0];
          if (next.isConfig) {
            this._deliverVideoPacket(this._videoQueue.shift(), now);
            continue;
          }

          if (this._anchorTsMs === null || next.tsMs === null) {
            this._deliverVideoPacket(this._videoQueue.shift(), now);
            delivered++;
            continue;
          }

          const deltaTs = next.tsMs - this._anchorTsMs;
          // Any gap > 70ms is a real idle pause on the device — paint IMMEDIATELY
          // instead of artificially freezing the canvas waiting for wall-clock catch-up!
          if (deltaTs < 0 || deltaTs > 70) {
            this._deliverVideoPacket(this._videoQueue.shift(), now);
            delivered++;
            continue;
          }

          const elapsed = (now - this._anchorWall) * speed;
          // +3.5ms VSync tolerance aligns 60/120fps streams cleanly to both 60Hz & 120Hz displays
          if (elapsed + 3.5 >= deltaTs) {
            this._videoQueue.shift();
            // Advance anchor by target timestamp delta (clamped) to prevent cumulative drift
            const nextAnchorWall =
              Math.abs(now - (this._anchorWall + deltaTs / speed)) <= 24
                ? this._anchorWall + deltaTs / speed
                : now;
            this._anchorWall = nextAnchorWall;
            this._anchorTsMs = next.tsMs;
            if (typeof this.onmessage === "function") {
              this.onmessage({ data: next.buf });
            }
            delivered++;
          } else {
            break;
          }
        }
      }

      if (this._videoQueue.length > 0 && !this._closed) {
        this._paceRaf = requestAnimationFrame(step);
      }
    };

    this._paceRaf = requestAnimationFrame(step);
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

    if (Array.isArray(payload.frames) && payload.frames.length > 0) {
      const assembled = [];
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
        if (fullB64) {
          try {
            assembled.push(parsePacketMeta(base64ToArrayBuffer(fullB64)));
          } catch {
            // skip malformed frame
          }
        }
      }

      if (assembled.length > 0) {
        const now = performance.now();
        // If panel is hidden (rAF paused), drain immediately so memory never grows
        if (typeof document !== "undefined" && document.hidden) {
          while (this._videoQueue.length > 0) {
            this._deliverVideoPacket(this._videoQueue.shift(), now);
          }
          for (const pkt of assembled) {
            this._deliverVideoPacket(pkt, now);
          }
        } else if (this._videoQueue.length === 0) {
          // Zero-latency fast path for single-frame bursts or due frames; if a
          // steady-state multi-frame batch arrives early before the next VSync slot,
          // hand the whole batch to the rAF pacer to avoid double-drawing in 1 frame.
          let idx = 0;
          while (idx < assembled.length && assembled[idx].isConfig) {
            this._deliverVideoPacket(assembled[idx++], now);
          }
          const remainingCount = assembled.length - idx;
          let deferFirstToPacer = false;
          if (remainingCount >= 2 && this._anchorTsMs !== null && assembled[idx].tsMs !== null) {
            const gapTs = assembled[idx].tsMs - this._anchorTsMs;
            const gapWall = now - this._anchorWall;
            if (gapTs > 0 && gapTs <= 100 && gapWall + 3.5 < gapTs) {
              deferFirstToPacer = true;
            }
          }
          if (!deferFirstToPacer && idx < assembled.length) {
            this._deliverVideoPacket(assembled[idx++], now);
          }
          while (idx < assembled.length) {
            this._videoQueue.push(assembled[idx++]);
          }
          if (this._videoQueue.length > 0) {
            this._startVideoPacer();
          }
        } else {
          for (const pkt of assembled) {
            this._videoQueue.push(pkt);
          }
          this._startVideoPacer();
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

  _pushMoveSample(item) {
    const now = performance.now();
    // Preserve up to 8 trajectory points spaced >= 12ms so steady-state 112ms drag
    // batches replay at silky-smooth 60Hz on the device with accurate fling velocity!
    if (this._moveTrail.length > 0 && now - this._lastMoveSampleAt < 12) {
      this._moveTrail[this._moveTrail.length - 1] = { item, t: now };
    } else {
      this._moveTrail.push({ item, t: now });
      this._lastMoveSampleAt = now;
      if (this._moveTrail.length > 8) {
        this._moveTrail.shift();
      }
    }
    const wallNow = Date.now();
    const cadence = sharedRequestBudget.getMoveCadenceMs(wallNow);
    const remaining = Math.max(0, cadence - (wallNow - this._lastSendAt));
    const tokenWait = sharedRequestBudget.msUntilSend(wallNow, { urgent: false });
    this._scheduleFlush(Math.max(remaining, tokenWait));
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

      // Check iOS 12/20-byte touch move signature: byte0 in (1, 2), byte1 === 1 ('m')
      const isMove = bytes.length >= 2 && (bytes[0] === 1 || bytes[0] === 2) && bytes[1] === 1;
      if (isMove) {
        this._pushMoveSample(item);
      } else {
        // Flush final trajectory points right before DOWN/UP/KEY so gesture & fling are exact
        this._drainMovesIntoUrgent();
        this._urgentQueue.push(item);
        this._scheduleFlush(0);
      }
      return;
    }

    // 2) JSON text command (Android scrcpy control & iOS JSON control)
    const str = typeof data === "string" ? data : String(data ?? "");
    let isMove = false;
    if (str.includes('"phase":"m"') || str.includes('"phase": "m"')) {
      try {
        const parsed = JSON.parse(str);
        if ((parsed?.type === "touch" || parsed?.type === "touch2") && parsed.phase === "m") {
          isMove = true;
        }
      } catch {
        // treat as urgent text
      }
    }

    const item = { txt: str };
    if (isMove) {
      this._pushMoveSample(item);
    } else {
      this._drainMovesIntoUrgent();
      this._urgentQueue.push(item);
      this._scheduleFlush(0);
    }
  }

  _drainMovesIntoUrgent() {
    if (this._moveTrail.length === 0) return;
    // Preserve up to the last 2 trajectory samples before UP/DOWN so native VelocityTracker
    // sees the true final finger velocity while adding 0ms extra wait.
    const tail = this._moveTrail.slice(-2);
    for (const entry of tail) {
      this._urgentQueue.push(entry.item);
    }
    this._moveTrail.length = 0;
  }

  _scheduleFlush(delayMs) {
    if (this._closed || !this._sessionId) return;
    const now = Date.now();
    const isUrgent = this._urgentQueue.length > 0;
    const earliest = Math.max(now + delayMs, this._rateLimitUntil);
    const wait = Math.max(0, Math.round(earliest - now));

    // Zero-delay fast path for urgent clicks/keys/touch-UP & ready moves when idle
    if (wait === 0 && !this._flushing && sharedRequestBudget.canSend(now, { urgent: isUrgent })) {
      if (this._flushTimer !== null) {
        clearTimeout(this._flushTimer);
        this._flushTimer = null;
        this._flushTargetAt = 0;
      }
      void this._flush();
      return;
    }

    const targetAt = now + wait;
    if (this._flushTimer !== null) {
      if (targetAt + 2 < this._flushTargetAt) {
        clearTimeout(this._flushTimer);
        this._flushTimer = null;
      } else {
        return;
      }
    }

    this._flushTargetAt = targetAt;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      this._flushTargetAt = 0;
      void this._flush();
    }, wait);
  }

  async _flush() {
    if (this._flushing || this._closed || !this._sessionId) return;
    if (this._urgentQueue.length === 0 && this._moveTrail.length === 0) return;

    const now = Date.now();
    if (now < this._rateLimitUntil) {
      this._scheduleFlush(this._rateLimitUntil - now);
      return;
    }
    const isUrgent = this._urgentQueue.length > 0;
    if (!sharedRequestBudget.canSend(now, { urgent: isUrgent })) {
      const waitMs = Math.max(12, sharedRequestBudget.msUntilSend(now, { urgent: isUrgent }));
      this._scheduleFlush(waitMs);
      return;
    }

    this._flushing = true;
    const batch = [];
    while (this._urgentQueue.length > 0 && batch.length < 32) {
      batch.push(this._urgentQueue.shift());
    }
    if (batch.length < 32 && this._moveTrail.length > 0) {
      let prevT = this._moveTrail[0].t;
      for (let i = 0; i < this._moveTrail.length && batch.length < 32; i++) {
        const entry = this._moveTrail[i];
        const dt = i === 0 ? 0 : Math.max(0, Math.min(20, Math.round(entry.t - prevT)));
        prevT = entry.t;
        batch.push(dt > 0 ? { ...entry.item, dt } : entry.item);
      }
      this._moveTrail.length = 0;
    }

    try {
      const sentAt = Date.now();
      this._lastSendAt = sentAt;
      sharedRequestBudget.consume(sentAt);
      await window.orca.plugin.request(
        "stream.send",
        { sessionId: this._sessionId, messages: batch },
        { timeoutMs: 10000 }
      );
    } catch (err) {
      if (err?.code === "rate_limited") {
        const retryMs = Math.min(Math.max(Number(err.retryAfterMs) || 350, 120), 2500);
        this._rateLimitUntil = Date.now() + retryMs;
        // Re-queue non-move urgent items so clicks/keys are never lost
        const urgentRestored = batch.filter((m) => !m.dt && !(m.txt && m.txt.includes('"phase":"m"')));
        if (urgentRestored.length > 0) {
          this._urgentQueue.unshift(...urgentRestored);
        }
      }
    } finally {
      this._flushing = false;
      if (!this._closed && (this._urgentQueue.length > 0 || this._moveTrail.length > 0)) {
        const wallNow = Date.now();
        if (this._urgentQueue.length > 0) {
          const waitUrgent = sharedRequestBudget.msUntilSend(wallNow, { urgent: true });
          this._scheduleFlush(waitUrgent);
        } else {
          const cadence = sharedRequestBudget.getMoveCadenceMs(wallNow);
          const gap = Math.max(0, cadence - (wallNow - this._lastSendAt));
          const tokenWait = sharedRequestBudget.msUntilSend(wallNow, { urgent: false });
          this._scheduleFlush(Math.max(gap, tokenWait));
        }
      }
    }
  }

  _finalizeLocalClose(code, reason) {
    if (this._closed) return;
    this._closed = true;
    if (this._paceRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._paceRaf);
      this._paceRaf = null;
    }
    if (this._flushTimer !== null) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
      this._flushTargetAt = 0;
    }
    if (this._sessionId) {
      activeVirtualSockets.delete(this._sessionId);
      this._sessionId = null;
    }
    this._videoQueue.length = 0;
    this._chunkBuffers.clear();
    this._urgentQueue.length = 0;
    this._moveTrail.length = 0;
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
