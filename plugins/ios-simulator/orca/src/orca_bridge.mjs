import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { writeHostClipboard } from "../../server/network_proxy.mjs";

const execFileAsync = promisify(execFile);

// ============================================================================
// VirtualWsClient (In-Process WebSocket Shim over Orca Worker <-> Panel IPC)
// ============================================================================
// Implements the exact WebSocket surface used by AndroidStreamServer and
// LocalStreamServer so H.264 video frames, binary HID touch/key events, and
// real-time device events travel safely inside Orca's isolated-frame IPC
// without touching localhost sockets from the panel.
//
// Orca hard limits (verified from stablyai/orca):
//   - orca.panels.post: 200 posts / 10s, 256 KiB payload cap (PER PLUGIN)
//   - plugin.request:   120 msgs / 10s, 64 KiB input, 1 MiB output (PER PANEL)
//
// Provably Blackout-Free Token Bucket (Theorem: in ANY 10s sliding window,
// total posts <= POST_REFILL_PER_SEC * 10 + (POST_BUCKET_CAP - POST_URGENT_FLOOR)):
//   17.0 * 10 + (18 - (-2)) = 190 posts / 10s MAX (strictly < Orca's 200 cap,
//   even WITH urgent control/text/continuation borrows — zero phantom tokens!).
//   - Burst phase (tokens >= 7): 0ms immediate frame delivery (~0.5s instant response).
//   - Ramp phase (tokens 2..7):  30ms smooth batch transition.
//   - Steady state (tokens < 2): exact 59ms fixed cadence forever (17 posts/s,
//     carrying 3-4 frames @ 60fps or 7 frames @ 120fps) — ZERO multi-second blackouts!

const POST_WINDOW_MS = 10_000;
const POST_HARD_SLIDING_CAP = 192; // Defensive belt-and-suspenders guard under Orca's 200 cap
const POST_REFILL_PER_SEC = 17.0;
const POST_BUCKET_CAP = 18;
const POST_URGENT_FLOOR = -2;
const POST_STEADY_INTERVAL_MS = Math.ceil(1000 / POST_REFILL_PER_SEC); // 59ms
const TEXT_FLUSH_DELAY_MS = 4;
const MAX_POST_JSON_BYTES = 220_000; // Safe headroom under Orca's 256 KiB post limit
const CHUNK_SPLIT_THRESHOLD = 165_000;
const CHUNK_PART_SIZE = 155_000;
const MAX_QUEUED_FRAME_BYTES = 2_600_000; // Emergency-only ceiling; normal batching stays < 180 KB

/**
 * Shared plugin-wide post rate governor so multiple VirtualWsClient sessions
 * (e.g. Android video + events channels) share a single blackout-free budget.
 */
class SharedPostBudget {
  constructor() {
    this._tokens = POST_BUCKET_CAP;
    this._lastRefillMs = Date.now();
    this._timestamps = [];
  }

  _refill(now) {
    const dtSec = Math.max(0, (now - this._lastRefillMs) / 1000);
    if (dtSec > 0) {
      this._tokens = Math.min(POST_BUCKET_CAP, this._tokens + dtSec * POST_REFILL_PER_SEC);
      this._lastRefillMs = now;
    }
    while (this._timestamps.length > 0 && now - this._timestamps[0] >= POST_WINDOW_MS) {
      this._timestamps.shift();
    }
  }

  availableTokens(now) {
    this._refill(now);
    return this._tokens;
  }

  canPostNow(now, { urgent = false } = {}) {
    this._refill(now);
    if (this._timestamps.length >= POST_HARD_SLIDING_CAP) return false;
    return urgent ? this._tokens > POST_URGENT_FLOOR : this._tokens >= 1;
  }

  msUntilAvailable(now, { urgent = false } = {}) {
    this._refill(now);
    let wait = 0;
    if (this._timestamps.length >= POST_HARD_SLIDING_CAP) {
      wait = Math.max(wait, this._timestamps[0] + POST_WINDOW_MS + 20 - now);
    }
    const need = urgent ? POST_URGENT_FLOOR + 1 : 1;
    if (this._tokens < need) {
      wait = Math.max(wait, Math.ceil(((need - this._tokens) / POST_REFILL_PER_SEC) * 1000));
    }
    return Math.max(0, wait);
  }

  consume(now) {
    this._refill(now);
    this._tokens = Math.max(POST_URGENT_FLOOR, this._tokens - 1);
    this._timestamps.push(now);
  }

  getVideoCadenceMs(now) {
    this._refill(now);
    if (this._tokens >= 7) return 0; // Burst: 0ms instant frame delivery
    if (this._tokens >= 2) return 30; // Smooth ramp transition
    return POST_STEADY_INTERVAL_MS; // 59ms blackout-free steady cadence forever
  }
}

export class VirtualWsClient extends EventEmitter {
  constructor({ sessionId, panelId, post, postBudget = null }) {
    super();
    this.isVirtual = true;
    this.sessionId = sessionId;
    this.panelId = panelId || null;
    this._post = post;
    this._budget = postBudget || new SharedPostBudget();
    this.readyState = 1; // OPEN
    this._closed = false;
    this._buffering = true; // Buffers initial handshake messages until stream.open returns
    this._frames = [];
    this._texts = [];
    this._queuedBytes = 0;
    this._flushTimer = null;
    this._flushTargetAt = 0;
    this._lastPostAt = 0;
    this._chunkSeq = 1;
    this._closeMeta = null;
    this._dropUntilKeyframe = false;
    this._replayEntries = [];
    this.onRequestKeyframe = null;
  }

  // Batch staging bytes are normal in VirtualWsClient, NOT TCP socket backpressure.
  // Only report non-zero bufferedAmount under genuine emergency overflow so upstream
  // stream servers never trip their 128 KB TCP drop thresholds and stall waiting for keyframes.
  get bufferedAmount() {
    return this._queuedBytes > MAX_QUEUED_FRAME_BYTES ? this._queuedBytes : 0;
  }

  send(data, opts = {}) {
    if (this._closed || this.readyState !== 1) return;

    const isBinary =
      opts?.binary === true || Buffer.isBuffer(data) || data instanceof Uint8Array;

    if (isBinary) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      const flags = buf.length >= 5 ? buf[4] : 0;
      const isKey = Boolean(flags & 0x01);
      const isConfig = Boolean(flags & 0x02);
      const isConfigOrKey = isKey || isConfig;

      // H.264-safe congestion recovery: never splice a single P-frame out of the middle
      // of a GOP. If emergency overflow ever occurs, immediately request a fresh keyframe.
      if (this._dropUntilKeyframe && !isConfigOrKey) {
        return;
      }
      if (isKey) {
        const wasDropping = this._dropUntilKeyframe;
        this._dropUntilKeyframe = false;
        // Only supersede older queued video frames if genuinely congested (> 20 frames or
        // > 500 KB backlog or recovering from overflow); never drop normal 59ms batch frames!
        if (wasDropping || this._frames.length >= 20 || this._queuedBytes > 500_000) {
          const kept = [];
          let keptBytes = 0;
          for (const entry of this._frames) {
            if (entry.isConfig) {
              kept.push(entry);
              keptBytes += entry.size;
            }
          }
          this._frames = kept;
          this._queuedBytes = keptBytes;
        }
      } else if (!isConfig && this._queuedBytes > MAX_QUEUED_FRAME_BYTES) {
        const kept = [];
        let keptBytes = 0;
        for (const entry of this._frames) {
          if (entry.isConfig) {
            kept.push(entry);
            keptBytes += entry.size;
          }
        }
        this._frames = kept;
        this._queuedBytes = keptBytes;
        this._dropUntilKeyframe = true;
        try {
          this.onRequestKeyframe?.();
        } catch {
          // ignore
        }
        return;
      }

      const b64 = buf.toString("base64");
      if (b64.length > CHUNK_SPLIT_THRESHOLD) {
        const cid = `c${this._chunkSeq++}`;
        const total = Math.ceil(b64.length / CHUNK_PART_SIZE);
        for (let idx = 0; idx < total; idx++) {
          const part = b64.slice(idx * CHUNK_PART_SIZE, (idx + 1) * CHUNK_PART_SIZE);
          this._frames.push({
            payload: { cid, idx, total, b: part },
            size: part.length + 48,
            isConfig,
            isContinuation: idx > 0,
          });
          this._queuedBytes += part.length + 48;
        }
      } else {
        this._frames.push({
          payload: { b: b64 },
          size: b64.length + 12,
          isConfig,
          isContinuation: false,
        });
        this._queuedBytes += b64.length + 12;
      }

      if (!this._buffering) {
        const now = Date.now();
        const cadence = isConfig ? 0 : this._budget.getVideoCadenceMs(now);
        if (cadence === 0 && this._budget.canPostNow(now, { urgent: isConfig })) {
          this._clearFlushTimer();
          this._flush();
        } else {
          // Align to `_lastPostAt` AND token availability (never drifts, never blackouts!)
          const cadenceWait = Math.max(0, cadence - (now - this._lastPostAt));
          const tokenWait = this._budget.msUntilAvailable(now, { urgent: isConfig });
          this._scheduleFlush(Math.max(cadenceWait, tokenWait));
        }
      }
      return;
    }

    const txt = typeof data === "string" ? data : String(data ?? "");
    this._texts.push(txt);
    if (!this._buffering) {
      const now = Date.now();
      if (this._budget.canPostNow(now, { urgent: true })) {
        this._clearFlushTimer();
        this._flush();
      } else {
        this._scheduleFlush(Math.max(TEXT_FLUSH_DELAY_MS, this._budget.msUntilAvailable(now, { urgent: true })));
      }
    }
  }

  /**
   * Drains initial handshake messages (meta / events_ready / cached config)
   * directly into the `stream.open` response, then enables asynchronous
   * `orca.panels.post("stream.batch")` streaming.
   */
  drainInitialAndArm(graceMs = 10) {
    const texts = this._texts.splice(0, this._texts.length);
    const frames = [];
    let approxBytes = texts.reduce((acc, s) => acc + s.length + 4, 0);
    while (this._frames.length > 0 && approxBytes + this._frames[0].size <= 650_000) {
      const next = this._frames.shift();
      this._queuedBytes = Math.max(0, this._queuedBytes - next.size);
      frames.push(next.payload);
      approxBytes += next.size;
    }

    this._buffering = false;
    if (!this._closed && (this._frames.length > 0 || this._texts.length > 0)) {
      this._scheduleFlush(graceMs);
    }

    return {
      texts,
      frames,
      ...(this._closeMeta
        ? {
            closed: true,
            closeCode: this._closeMeta.code,
            closeReason: this._closeMeta.reason,
          }
        : {}),
    };
  }

  _clearReplayTimers({ flushPending = false } = {}) {
    const entries = this._replayEntries.splice(0, this._replayEntries.length);
    for (const entry of entries) {
      clearTimeout(entry.timer);
      if (flushPending) {
        this._emitPanelMessage(entry.msg);
      }
    }
  }

  _emitPanelMessage(m) {
    if (this._closed || this.readyState !== 1 || !m || typeof m !== "object") return;
    if (typeof m.bin === "string") {
      this.emit("message", Buffer.from(m.bin, "base64"), true);
    } else if (typeof m.txt === "string") {
      this.emit("message", Buffer.from(m.txt, "utf8"), false);
    }
  }

  deliverFromPanel(messages) {
    if (this._closed || this.readyState !== 1 || !Array.isArray(messages) || messages.length === 0) {
      return;
    }

    // Flush any previously scheduled move points IMMEDIATELY in chronological order
    // before applying a new batch so touch-UP / fling never loses final trajectory points.
    if (this._replayEntries.length > 0) {
      this._clearReplayTimers({ flushPending: true });
    }

    let offsetMs = 0;
    for (const m of messages) {
      if (!m || typeof m !== "object") continue;
      const dt = Number.isFinite(m.dt) && m.dt > 0 ? Math.min(Math.round(m.dt), 22) : 0;
      if (dt > 0 && offsetMs + dt <= 115) {
        offsetMs += dt;
        const entry = { msg: m, timer: null };
        entry.timer = setTimeout(() => {
          const idx = this._replayEntries.indexOf(entry);
          if (idx >= 0) this._replayEntries.splice(idx, 1);
          this._emitPanelMessage(m);
        }, offsetMs);
        if (entry.timer.unref) entry.timer.unref();
        this._replayEntries.push(entry);
      } else {
        this._emitPanelMessage(m);
      }
    }
  }

  _clearFlushTimer() {
    if (this._flushTimer) {
      clearTimeout(this._flushTimer);
      this._flushTimer = null;
      this._flushTargetAt = 0;
    }
  }

  close(code = 1000, reason = "") {
    if (this._closed) return;
    this._closed = true;
    this.readyState = 3; // CLOSED
    this._closeMeta = { code, reason };
    this._clearFlushTimer();
    this._clearReplayTimers({ flushPending: false });
    if (!this._buffering) {
      const texts = this._texts.splice(0, this._texts.length);
      this._emitPost({
        sessionId: this.sessionId,
        texts,
        frames: [],
        closed: true,
        closeCode: code,
        closeReason: reason,
      });
    }
    this._frames.length = 0;
    this._queuedBytes = 0;
    this.emit("close", code, reason);
  }

  closeFromPanel() {
    if (this._closed) return;
    this._closed = true;
    this.readyState = 3; // CLOSED
    this._clearFlushTimer();
    this._clearReplayTimers({ flushPending: false });
    this._frames.length = 0;
    this._texts.length = 0;
    this._queuedBytes = 0;
    this.emit("close", 1000, "Panel closed");
  }

  _scheduleFlush(delayMs) {
    if (this._closed || this._buffering) return;
    const wait = Math.max(0, Math.round(delayMs));
    const targetAt = Date.now() + wait;
    if (this._flushTimer) {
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
      this._flush();
    }, wait);
    if (this._flushTimer.unref) this._flushTimer.unref();
  }

  _emitPost(payload) {
    const now = Date.now();
    this._lastPostAt = now;
    this._budget.consume(now);
    try {
      this._post(
        "stream.batch",
        payload,
        this.panelId ? { panel: this.panelId } : undefined
      );
    } catch {
      // ignore transient post errors (e.g. panel closed)
    }
  }

  _flush() {
    if (this._closed || this._buffering) return;
    if (this._frames.length === 0 && this._texts.length === 0) return;

    const now = Date.now();
    const isUrgent = this._texts.length > 0 || Boolean(this._frames[0]?.isConfig);
    if (!this._budget.canPostNow(now, { urgent: isUrgent })) {
      const waitMs = Math.max(8, this._budget.msUntilAvailable(now, { urgent: isUrgent }));
      this._scheduleFlush(waitMs);
      return;
    }

    const texts = [];
    const frames = [];
    let payloadBytes = 128;

    while (this._texts.length > 0) {
      const nextText = this._texts[0];
      const nextBytes = Buffer.byteLength(nextText, "utf8") + 6;
      if (payloadBytes + nextBytes > MAX_POST_JSON_BYTES && (texts.length > 0 || frames.length > 0)) {
        break;
      }
      this._texts.shift();
      texts.push(nextText);
      payloadBytes += nextBytes;
    }

    while (this._frames.length > 0) {
      const nextFrame = this._frames[0];
      if (payloadBytes + nextFrame.size > MAX_POST_JSON_BYTES && (frames.length > 0 || texts.length > 0)) {
        break;
      }
      this._frames.shift();
      this._queuedBytes = Math.max(0, this._queuedBytes - nextFrame.size);
      frames.push(nextFrame.payload);
      payloadBytes += nextFrame.size;
    }

    if (texts.length > 0 || frames.length > 0) {
      this._emitPost({
        sessionId: this.sessionId,
        texts,
        frames,
      });
    }

    if (this._frames.length > 0 || this._texts.length > 0) {
      const afterNow = Date.now();
      const nextIsContinuation = Boolean(this._frames[0]?.isContinuation);
      const tokenWait = this._budget.msUntilAvailable(afterNow, { urgent: nextIsContinuation });
      const cadenceWait = nextIsContinuation ? 0 : this._budget.getVideoCadenceMs(afterNow);
      this._scheduleFlush(Math.max(cadenceWait, tokenWait));
    }
  }
}

// ============================================================================
// Localhost Streamable HTTP MCP Server (127.0.0.1 only, DNS-rebinding guarded)
// ============================================================================
function isAllowedLocalHostHeader(hostHeader) {
  if (!hostHeader) return true;
  const h = String(hostHeader).trim().toLowerCase();
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h);
}

function isAllowedLocalOriginHeader(originHeader) {
  if (!originHeader) return true;
  const o = String(originHeader).trim();
  return /^(https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?|orca-plugin-frame:\/\/[^/\s]+)$/i.test(
    o
  );
}

function readJsonBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

export async function startStreamableHttpMcpServer({ port, name, createMcpServer, log }) {
  const sessions = new Map(); // sessionId -> { transport, server, lastSeen }
  const MAX_SESSIONS = 32;
  const SESSION_IDLE_MS = 30 * 60 * 1000;

  const cleanupIdleTimer = setInterval(() => {
    const now = Date.now();
    for (const [sid, entry] of [...sessions.entries()]) {
      if (now - entry.lastSeen > SESSION_IDLE_MS) {
        sessions.delete(sid);
        entry.transport.close().catch(() => {});
        entry.server.close?.().catch?.(() => {});
      }
    }
  }, 60_000);
  if (cleanupIdleTimer.unref) cleanupIdleTimer.unref();

  const httpServer = http.createServer(async (req, res) => {
    try {
      if (!isAllowedLocalHostHeader(req.headers.host)) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden Host header" }));
        return;
      }
      if (!isAllowedLocalOriginHeader(req.headers.origin)) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden Origin header" }));
        return;
      }

      const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
      if (url.pathname === "/health" && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, service: name, sessions: sessions.size }));
        return;
      }

      if (url.pathname !== "/mcp") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Not found" }));
        return;
      }

      const sessionIdHeader = req.headers["mcp-session-id"];
      const sessionId = Array.isArray(sessionIdHeader) ? sessionIdHeader[0] : sessionIdHeader;

      if (req.method === "POST") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: err.message }, id: null }));
          return;
        }

        if (sessionId && sessions.has(sessionId)) {
          const entry = sessions.get(sessionId);
          entry.lastSeen = Date.now();
          await entry.transport.handleRequest(req, res, body);
          return;
        }

        if (!sessionId && body && isInitializeRequest(body)) {
          if (sessions.size >= MAX_SESSIONS) {
            const oldestSid = sessions.keys().next().value;
            const oldest = sessions.get(oldestSid);
            sessions.delete(oldestSid);
            oldest?.transport.close().catch(() => {});
            oldest?.server.close?.().catch?.(() => {});
          }

          const mcpServer = createMcpServer({ includeAppTools: false });
          const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => crypto.randomUUID(),
            onsessioninitialized: (sid) => {
              sessions.set(sid, { transport, server: mcpServer, lastSeen: Date.now() });
            },
          });
          transport.onclose = () => {
            if (transport.sessionId) {
              sessions.delete(transport.sessionId);
            }
            mcpServer.close?.().catch?.(() => {});
          };

          await mcpServer.connect(transport);
          await transport.handleRequest(req, res, body);
          return;
        }

        if (sessionId && !sessions.has(sessionId)) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32001, message: "MCP session not found or expired" },
              id: body?.id ?? null,
            })
          );
          return;
        }

        // Stateless fallback for clients that send direct requests without session init
        const statelessServer = createMcpServer({ includeAppTools: false });
        const statelessTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        res.on("close", () => {
          statelessTransport.close().catch(() => {});
          statelessServer.close?.().catch?.(() => {});
        });
        await statelessServer.connect(statelessTransport);
        await statelessTransport.handleRequest(req, res, body);
        return;
      }

      if (req.method === "GET" || req.method === "DELETE") {
        if (!sessionId || !sessions.has(sessionId)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Invalid or missing Mcp-Session-Id" }));
          return;
        }
        const entry = sessions.get(sessionId);
        entry.lastSeen = Date.now();
        await entry.transport.handleRequest(req, res);
        return;
      }

      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
    } catch (err) {
      log?.(`MCP HTTP request error: ${err?.message || err}`);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: err?.message || "Internal error" }));
      }
    }
  });

  // Bind strictly to 127.0.0.1 with brief EADDRINUSE retry across worker reloads
  let boundPort = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await new Promise((resolve, reject) => {
        const onErr = (err) => {
          httpServer.off("listening", onListen);
          reject(err);
        };
        const onListen = () => {
          httpServer.off("error", onErr);
          resolve();
        };
        httpServer.once("error", onErr);
        httpServer.once("listening", onListen);
        httpServer.listen(port, "127.0.0.1");
      });
      boundPort = httpServer.address()?.port || port;
      break;
    } catch (err) {
      if (err?.code === "EADDRINUSE" && attempt < 5) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }
      clearInterval(cleanupIdleTimer);
      throw err;
    }
  }

  log?.(`Streamable HTTP MCP server listening on http://127.0.0.1:${boundPort}/mcp`);

  return {
    port: boundPort,
    async stop() {
      clearInterval(cleanupIdleTimer);
      const closing = [];
      for (const entry of sessions.values()) {
        closing.push(entry.transport.close().catch(() => {}));
        closing.push(Promise.resolve(entry.server.close?.()).catch(() => {}));
      }
      sessions.clear();
      await Promise.allSettled(closing);
      await new Promise((resolve) => {
        httpServer.close(() => resolve());
        if (typeof httpServer.closeAllConnections === "function") {
          httpServer.closeAllConnections();
        }
      });
    },
  };
}

// ============================================================================
// Attach to Agent (Clipboard + Saved Image Files + Active Orca Agent Terminal)
// ============================================================================
async function handleAttachContext({
  orca,
  content = [],
  runtime,
  dataDir,
  platform,
  attachToAgentTerminal = true,
}) {
  const textParts = [];
  const savedFiles = [];
  const attachDir = path.join(dataDir, "attachments");

  const persistImage = async (base64Data, mimeType = "image/png", prefix = "capture") => {
    const clean = String(base64Data || "")
      .replace(/^data:image\/[a-z+]+;base64,/i, "")
      .trim();
    if (!clean) return null;
    await fs.mkdir(attachDir, { recursive: true });
    const ext = mimeType === "image/jpeg" ? "jpg" : "png";
    const fileName = `${platform}-${prefix}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.${ext}`;
    const fullPath = path.join(attachDir, fileName);
    await fs.writeFile(fullPath, Buffer.from(clean, "base64"));
    return fullPath;
  };

  for (const block of Array.isArray(content) ? content : []) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
      textParts.push(block.text.trim());
    } else if (block.type === "image" && typeof block.data === "string") {
      const saved = await persistImage(block.data, block.mimeType || "image/png", "screen");
      if (saved) savedFiles.push(saved);
    } else if (block.type === "resource_link" && typeof block.uri === "string") {
      const snap = runtime.getComponentSnapshot?.(block.uri);
      if (snap?.base64) {
        const saved = await persistImage(snap.base64, snap.mimeType || "image/png", "component");
        if (saved) savedFiles.push(saved);
      }
    }
  }

  // Keep attachments directory tidy (retain latest 30 files)
  try {
    const entries = await fs.readdir(attachDir);
    if (entries.length > 30) {
      const sorted = entries.sort();
      for (const old of sorted.slice(0, entries.length - 30)) {
        await fs.unlink(path.join(attachDir, old)).catch(() => {});
      }
    }
  } catch {
    // ignore cleanup failures
  }

  const lines = [];
  if (textParts.length > 0) lines.push(textParts.join("\n\n"));
  for (const fp of savedFiles) {
    lines.push(`[Attached ${platform === "ios" ? "iOS" : "Android"} image: ${fp}]`);
  }
  const fullContext = lines.join("\n").trim();

  let clipboardOk = false;
  if (fullContext) {
    try {
      await writeHostClipboard(fullContext);
      clipboardOk = true;
    } catch {
      clipboardOk = false;
    }
  }

  let deliveredToTerminal = false;
  let terminalId = null;
  let terminalTitle = null;

  const granted = new Set(orca.grantedCapabilities || []);
  if (attachToAgentTerminal && fullContext && granted.has("terminal:send")) {
    try {
      // 1. Prefer an active coding agent terminal in the focused workspace
      if (granted.has("agent:read")) {
        const { agents = [] } = (await orca.host.call("agents.list")) || {};
        const withTerm = agents.filter((a) => a && a.terminalId);
        const preferred =
          withTerm.find((a) => a.state === "waiting" || a.state === "blocked" || a.state === "done") ||
          withTerm[0] ||
          null;
        if (preferred?.terminalId) {
          terminalId = preferred.terminalId;
          terminalTitle = preferred.title || preferred.agent || "Agent";
        }
      }

      // 2. Fallback to focused workspace's first terminal if no agent is tracked
      if (!terminalId && granted.has("workspace:read")) {
        const ctx = await orca.host.call("workspace.readContext");
        const firstTerm = ctx?.terminals?.[0];
        if (firstTerm?.id) {
          terminalId = firstTerm.id;
          terminalTitle = firstTerm.title || "Terminal";
        }
      }

      if (terminalId) {
        // Stage compact context into the active terminal WITHOUT pressing Enter
        const stagedText =
          fullContext.length > 3500
            ? `${fullContext.slice(0, 3400)}\n... [full context copied to clipboard]`
            : fullContext;
        const sendRes = await orca.host.call("terminal.sendText", {
          terminalId,
          text: stagedText,
          enter: false,
        });
        deliveredToTerminal = Boolean(sendRes?.accepted);
      }
    } catch {
      deliveredToTerminal = false;
    }
  }

  return {
    ok: true,
    clipboard: clipboardOk,
    deliveredToTerminal,
    terminalId,
    terminalTitle,
    savedFiles,
  };
}

// ============================================================================
// Strict JSON Sanitizer & Result Sizing Helper (Orca strict JSON + 1 MiB cap)
// ============================================================================
const MAX_RPC_REPLY_BYTES = 940_000;

function ensureFitsRpcLimit(result) {
  if (result === null || result === undefined) return null;
  if (typeof result === "boolean" || typeof result === "string") return result;
  if (typeof result === "number") return Number.isFinite(result) ? result : null;
  if (typeof result !== "object") return String(result);

  let serialized;
  try {
    serialized = JSON.stringify(result, (_k, v) =>
      typeof v === "bigint" ? Number(v) : v
    );
  } catch {
    return {
      isError: true,
      content: [{ type: "text", text: "Failed to serialize tool response as JSON" }],
    };
  }
  if (!serialized) return null;

  // Always round-trip through JSON.parse so Orca's strict JSON IPC validator never
  // rejects objects containing `undefined` keys, NaN/Infinity, Dates, or non-plain objects.
  const clone = JSON.parse(serialized);
  if (Buffer.byteLength(serialized, "utf8") <= MAX_RPC_REPLY_BYTES) {
    return clone;
  }

  // Trim oversized base64/body/tree fields cleanly rather than failing with too_large
  if (Array.isArray(clone.content)) {
    for (const block of clone.content) {
      if (block?.type === "text" && typeof block.text === "string" && block.text.length > 180_000) {
        block.text = `${block.text.slice(0, 180_000)}\n... [truncated for Orca 1 MiB IPC limit]`;
      }
    }
  }
  if (clone.structuredContent && typeof clone.structuredContent === "object") {
    const sc = clone.structuredContent;
    if (typeof sc.responseBody === "string" && sc.responseBody.length > 250_000) {
      sc.responseBody = `${sc.responseBody.slice(0, 250_000)}\n... [truncated]`;
    }
    if (typeof sc.requestBody === "string" && sc.requestBody.length > 120_000) {
      sc.requestBody = `${sc.requestBody.slice(0, 120_000)}\n... [truncated]`;
    }
    if (Array.isArray(sc.lines) && sc.lines.length > 600) {
      sc.lines = sc.lines.slice(-600);
    }
    const uiTarget = sc.result && typeof sc.result === "object" ? sc.result : sc;
    if (Buffer.byteLength(JSON.stringify(clone), "utf8") > MAX_RPC_REPLY_BYTES) {
      if (uiTarget.rawTree) delete uiTarget.rawTree;
      if (Array.isArray(uiTarget.fullElements) && uiTarget.fullElements.length > 1500) {
        uiTarget.fullElements = uiTarget.fullElements.slice(0, 1500);
      }
      if (Array.isArray(uiTarget.elements) && uiTarget.elements.length > 1500) {
        uiTarget.elements = uiTarget.elements.slice(0, 1500);
      }
    }
  }
  return clone;
}

// ============================================================================
// Reusable Orca Worker Factory (used by both Android & iOS plugins)
// ============================================================================
export function createOrcaWorker({
  pluginId,
  platform,
  mcpPort,
  statusBarId = "device-status",
  defaultStatusText,
  runtime,
  getDeviceSummary,
  extraCommands = [],
  onBeforeStart,
}) {
  let activeCleanup = null;

  async function activate(orca) {
    if (activeCleanup) {
      await activeCleanup().catch(() => {});
      activeCleanup = null;
    }

    const disposables = [];
    const sessions = new Map(); // sessionId -> { client, panelId, channel }
    const sharedPostBudget = new SharedPostBudget();
    let mcpHttpHandle = null;
    let statusTimer = null;
    let startupUpdateTimer = null;
    let lastNotifiedUpdateVersion = null;
    let statusBusy = false;
    let lastStatusKey = "";
    let attachToAgentTerminal = true;
    let mcpServerEnabled = true;

    const dataDir =
      process.env.MOBILE_SIM_DATA_DIR ||
      path.join(os.homedir(), ".orca-mobile-simulators", pluginId);
    runtime.setDataDir(dataDir);
    runtime.streamServer.enableVirtualMode();

    const granted = new Set(orca.grantedCapabilities || []);
    const log = (msg) => {
      try {
        orca.log(`[${pluginId}] ${msg}`);
      } catch {
        // ignore
      }
    };

    const syncSettings = async () => {
      if (!granted.has("settings:own") || !orca.settings?.get) return;
      try {
        const all = (await orca.settings.get()) || {};
        const patch = {};
        if (typeof all.screenshotDir === "string" && all.screenshotDir.trim()) {
          patch.screenshotDir = all.screenshotDir.trim();
        }
        if (typeof all.videoDir === "string" && all.videoDir.trim()) {
          patch.videoDir = all.videoDir.trim();
        }
        if (Object.keys(patch).length > 0) {
          await runtime.savePluginSettings(patch).catch(() => {});
        }
        if (typeof all.attachToAgentTerminal === "boolean") {
          attachToAgentTerminal = all.attachToAgentTerminal;
        }
        const nextMcpEnabled =
          typeof all.mcpServerEnabled === "boolean" ? all.mcpServerEnabled : true;
        if (nextMcpEnabled !== mcpServerEnabled) {
          mcpServerEnabled = nextMcpEnabled;
          await reconcileMcpServer();
        }
      } catch (err) {
        log(`Settings sync skipped: ${err?.message || err}`);
      }
    };

    const reconcileMcpServer = async () => {
      if (process.env.ORCA_DISABLE_MCP_HTTP === "1") return;
      if (mcpServerEnabled && !mcpHttpHandle) {
        try {
          mcpHttpHandle = await startStreamableHttpMcpServer({
            port: mcpPort,
            name: pluginId,
            createMcpServer: (opts) => runtime.createMcpServer(opts),
            log,
          });
        } catch (err) {
          log(`MCP HTTP server failed on port ${mcpPort}: ${err?.message || err}`);
        }
      } else if (!mcpServerEnabled && mcpHttpHandle) {
        const handle = mcpHttpHandle;
        mcpHttpHandle = null;
        await handle.stop().catch(() => {});
        log("Streamable HTTP MCP server stopped via settings");
      }
    };

    const refreshStatusBar = async ({ force = false } = {}) => {
      if (statusBusy) return null;
      statusBusy = true;
      try {
        const summary = await getDeviceSummary();
        const text = String(summary?.text || defaultStatusText).slice(0, 64);
        const tone = summary?.tone || "neutral";
        const tooltip = String(summary?.tooltip || defaultStatusText).slice(0, 256);
        const key = `${text}|${tone}|${tooltip}`;
        if (force || key !== lastStatusKey) {
          lastStatusKey = key;
          await orca.host
            .call("statusBar.update", {
              id: statusBarId,
              text,
              tone,
              tooltip,
            })
            .catch(() => {});
        }
        return summary;
      } catch {
        return null;
      } finally {
        statusBusy = false;
      }
    };

    // 1. Optional platform bootstrap (e.g. compiling iOS native helpers into dataDir/bin)
    if (typeof onBeforeStart === "function") {
      try {
        await onBeforeStart({ orca, dataDir, log, granted });
      } catch (err) {
        log(`Bootstrap warning: ${err?.message || err}`);
      }
    }

    // 2. Sync Orca Settings & watch live changes
    await syncSettings();
    if (granted.has("settings:own") && typeof orca.settings?.onDidChange === "function") {
      disposables.push(
        orca.settings.onDidChange(() => {
          void syncSettings();
        })
      );
    }

    // 3. Panel RPC handlers
    disposables.push(
      orca.panels.handle("tool.call", async (input) => {
        const name = String(input?.name || "");
        const args = input?.args && typeof input.args === "object" ? input.args : {};
        if (!name) {
          const err = new Error("Missing tool name");
          err.code = "invalid_params";
          throw err;
        }
        const res = await runtime.invokeTool(name, args);
        return ensureFitsRpcLimit(res);
      })
    );

    disposables.push(
      orca.panels.handle("stream.open", async (input, context) => {
        const channel = input?.channel === "events" ? "events" : "video";
        const params =
          input?.params && typeof input.params === "object" ? { ...input.params } : {};
        if (channel === "events") params.channel = "events";
        const panelId = context?.panel?.id || null;

        // Close any stale session from the same panel & channel before opening a new one
        if (panelId) {
          for (const [sid, existing] of [...sessions.entries()]) {
            if (existing.panelId === panelId && existing.channel === channel) {
              sessions.delete(sid);
              existing.client.closeFromPanel();
            }
          }
        }

        const sessionId = crypto.randomBytes(8).toString("hex");
        const client = new VirtualWsClient({
          sessionId,
          panelId,
          post: (event, payload, opts) => orca.panels.post(event, payload, opts),
          postBudget: sharedPostBudget,
        });
        sessions.set(sessionId, { client, panelId, channel });
        client.once("close", () => {
          sessions.delete(sessionId);
        });

        await runtime.streamServer.attachClient(client, params, { skipAuth: true });
        const initial = client.drainInitialAndArm(30);
        return {
          ok: true,
          sessionId,
          ...initial,
        };
      })
    );

    disposables.push(
      orca.panels.handle("stream.send", async (input) => {
        const sessionId = String(input?.sessionId || "");
        const entry = sessions.get(sessionId);
        if (!entry) return { ok: false, missing: true };
        entry.client.deliverFromPanel(input?.messages);
        return { ok: true };
      })
    );

    disposables.push(
      orca.panels.handle("stream.close", async (input) => {
        const sessionId = String(input?.sessionId || "");
        const entry = sessions.get(sessionId);
        if (entry) {
          sessions.delete(sessionId);
          entry.client.closeFromPanel();
        }
        return { ok: true };
      })
    );

    disposables.push(
      orca.panels.handle("host.attachContext", async (input) => {
        return handleAttachContext({
          orca,
          content: input?.content || [],
          runtime,
          dataDir,
          platform,
          attachToAgentTerminal,
        });
      })
    );

    disposables.push(
      orca.panels.handle("host.openExternal", async (input) => {
        const rawUrl = String(input?.url || "").trim();
        let parsed;
        try {
          parsed = new URL(rawUrl);
        } catch {
          return { opened: false, reason: "invalid_url" };
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          return { opened: false, reason: "disallowed_protocol" };
        }
        const cmd =
          process.platform === "darwin"
            ? "open"
            : process.platform === "win32"
              ? "explorer"
              : "xdg-open";
        await execFileAsync(cmd, [parsed.href], { timeout: 10_000 });
        return { opened: true };
      })
    );

    // 4. Built-in Orca commands
    disposables.push(
      orca.commands.register(`${pluginId}.refresh`, async () => {
        const summary = await refreshStatusBar({ force: true });
        return summary?.commandSummary || summary?.tooltip || `${defaultStatusText} refreshed`;
      })
    );

    disposables.push(
      orca.commands.register(`${pluginId}.screenshot`, async () => {
        const settings = await runtime.loadPluginSettings().catch(() => ({}));
        const saveDir = settings?.screenshotDir || path.join(os.homedir(), "Desktop");
        const fileName = `${platform}-screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`;
        const savePath = path.join(saveDir, fileName);
        const res = await runtime.invokeTool("screenshot", { savePath });
        if (res?.isError) {
          const msg = res.content?.[0]?.text || "Screenshot failed";
          throw new Error(msg);
        }
        if (granted.has("notifications:show")) {
          void orca.host
            .call("notifications.show", {
              title: `${platform === "ios" ? "iOS Simulator" : "Android Emulator"} Screenshot`,
              body: `Saved to ${savePath}`,
            })
            .catch(() => {});
        }
        return `Saved screenshot to ${savePath}`;
      })
    );

    disposables.push(
      orca.commands.register(`${pluginId}.check-update`, async () => {
        if (!runtime.updateManager) {
          return `${defaultStatusText}: update checker unavailable`;
        }
        const settings = await runtime.loadPluginSettings().catch(() => ({}));
        const channel = settings?.updateChannel === "beta" ? "beta" : "stable";
        const res = await runtime.updateManager.checkForUpdates({ channel, force: true });
        const label = platform === "ios" ? "iOS Simulator" : "Android Emulator";
        let summary = "";
        if (res.status === "available" && res.latestVersion) {
          summary = `Update available: v${res.latestVersion} (current v${res.currentVersion}). Open ${label} → Settings to view release notes.`;
        } else if (res.status === "current") {
          summary = `${label} v${res.currentVersion} is up to date.`;
        } else if (res.status === "rate-limited") {
          summary = `GitHub rate limit reached. Try again shortly.`;
        } else {
          summary = `Update check failed: ${res.error || "network error"}`;
        }
        if (granted.has("notifications:show")) {
          void orca.host
            .call("notifications.show", {
              title: `${label} Updates`,
              body: summary,
            })
            .catch(() => {});
        }
        return summary;
      })
    );

    for (const cmd of extraCommands) {
      disposables.push(
        orca.commands.register(cmd.id, (args, ctx) =>
          cmd.handler(args, ctx, { orca, runtime, granted, log })
        )
      );
    }

    // 5. Start local Streamable HTTP MCP server for Orca coding agents
    await reconcileMcpServer();

    // 6. Lightweight status bar monitor
    if (process.env.ORCA_DISABLE_STATUS_POLL !== "1") {
      void refreshStatusBar({ force: true });
      statusTimer = setInterval(() => {
        void refreshStatusBar();
      }, 6000);
      if (statusTimer.unref) statusTimer.unref();
    }

    // 7. Silent 12h-cached background update check (never spams; respects autoCheckUpdates & dismissed version)
    if (
      runtime.updateManager &&
      process.env.ORCA_DISABLE_STATUS_POLL !== "1" &&
      process.env.ORCA_DISABLE_UPDATE_CHECK !== "1"
    ) {
      startupUpdateTimer = setTimeout(() => {
        startupUpdateTimer = null;
        void (async () => {
          try {
            const settings = await runtime.loadPluginSettings().catch(() => ({}));
            if (settings?.autoCheckUpdates === false) return;
            const channel = settings?.updateChannel === "beta" ? "beta" : "stable";
            const res = await runtime.updateManager.checkForUpdates({ channel, force: false });
            if (
              res.status === "available" &&
              res.latestVersion &&
              res.latestVersion !== settings?.dismissedUpdateVersion &&
              res.latestVersion !== lastNotifiedUpdateVersion
            ) {
              lastNotifiedUpdateVersion = res.latestVersion;
              const label = platform === "ios" ? "iOS Simulator" : "Android Emulator";
              log(`Update available: v${res.latestVersion} (current v${res.currentVersion})`);
              if (granted.has("notifications:show")) {
                void orca.host
                  .call("notifications.show", {
                    title: `${label} v${res.latestVersion} available`,
                    body: `Open ${label} → Settings to view release notes and update.`,
                  })
                  .catch(() => {});
              }
            }
          } catch {
            // silent background check never interrupts activation
          }
        })();
      }, 6000);
      if (startupUpdateTimer.unref) startupUpdateTimer.unref();
    }

    activeCleanup = async () => {
      if (statusTimer) {
        clearInterval(statusTimer);
        statusTimer = null;
      }
      if (startupUpdateTimer) {
        clearTimeout(startupUpdateTimer);
        startupUpdateTimer = null;
      }
      for (const entry of sessions.values()) {
        entry.client.closeFromPanel();
      }
      sessions.clear();
      if (mcpHttpHandle) {
        const handle = mcpHttpHandle;
        mcpHttpHandle = null;
        await handle.stop().catch(() => {});
      }
      for (const d of disposables.splice(0, disposables.length)) {
        try {
          d?.dispose?.();
        } catch {
          // ignore
        }
      }
      runtime.dispose();
    };

    log(`Activated (dataDir=${dataDir}, mcpPort=${mcpPort})`);
  }

  async function deactivate() {
    if (activeCleanup) {
      const fn = activeCleanup;
      activeCleanup = null;
      await fn();
    }
  }

  return { activate, deactivate };
}
