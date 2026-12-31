import crypto from "node:crypto";
import { spawn } from "node:child_process";
import http from "node:http";
import { WebSocketServer } from "ws";
import { resolveNativeBin } from "./native_bins.mjs";

const getStreamerBin = () => resolveNativeBin("sim-streamer");

const FLAG_KEYFRAME = 0x01;
const FLAG_CONFIG = 0x02;

const HID_SHIFT = 225;
const HID_SPECIAL_KEYS = {
  return: 40,
  enter: 40,
  escape: 41,
  esc: 41,
  backspace: 42,
  delete: 42,
  tab: 43,
  space: 44,
  forwarddelete: 76,
  home: 74,
  end: 77,
  pageup: 75,
  pagedown: 78,
  right: 79,
  arrowright: 79,
  left: 80,
  arrowleft: 80,
  down: 81,
  arrowdown: 81,
  up: 82,
  arrowup: 82,
};

// US QWERTY USB HID usage codes (page 0x07): [code, needsShift]
const ASCII_TO_HID = (() => {
  const m = new Map();
  const lower = "abcdefghijklmnopqrstuvwxyz";
  for (let i = 0; i < lower.length; i++) {
    m.set(lower[i], [4 + i, false]);
    m.set(lower[i].toUpperCase(), [4 + i, true]);
  }
  const digits = "1234567890";
  const shiftDigits = "!@#$%^&*()";
  for (let i = 0; i < digits.length; i++) {
    m.set(digits[i], [30 + i, false]);
    m.set(shiftDigits[i], [30 + i, true]);
  }
  const pairs = [
    ["\n", 40, false],
    ["\t", 43, false],
    [" ", 44, false],
    ["-", 45, false], ["_", 45, true],
    ["=", 46, false], ["+", 46, true],
    ["[", 47, false], ["{", 47, true],
    ["]", 48, false], ["}", 48, true],
    ["\\", 49, false], ["|", 49, true],
    [";", 51, false], [":", 51, true],
    ["'", 52, false], ['"', 52, true],
    ["`", 53, false], ["~", 53, true],
    [",", 54, false], ["<", 54, true],
    [".", 55, false], [">", 55, true],
    ["/", 56, false], ["?", 56, true],
  ];
  for (const [ch, code, shift] of pairs) m.set(ch, [code, shift]);
  return m;
})();

function sleepMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const EXEC_ENV = {
  ...process.env,
  PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
};

function safeTokenEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Manages one native `sim-streamer` process per UDID and fans out
 * binary H.264 packets (17-byte header + avcC/AVCC payload) over
 * localhost WebSockets with zero-copy efficiency and instant keyframe join.
 */
class NativeH264Stream {
  constructor(udid, { fps = 60, scale = 0.55, virtualMode = false } = {}) {
    this.udid = udid;
    this.fps = fps;
    this.scale = scale;
    this.virtualMode = Boolean(virtualMode);
    this.proc = null;
    this.clients = new Set();
    this.buf = Buffer.alloc(0);
    this.lastConfigPacket = null;
    this.stopTimer = null;
    this.lastError = null;
    this._keyQueue = Promise.resolve();
    this._lastAutoKeyframeAt = 0;
  }

  addClient(ws) {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.clients.add(ws);
    ws._awaitingKeyframe = true;
    ws._sentConfig = false;
    if (ws.isVirtual) {
      ws.onRequestKeyframe = () => this.requestKeyframe();
    }

    this.ensureStarted();

    // If we already have avcC config cached, send it immediately and ask encoder for an IDR keyframe
    if (this.lastConfigPacket && ws.readyState === 1) {
      ws.send(this.lastConfigPacket, { binary: true });
      ws._sentConfig = true;
    }
    this.requestKeyframe();
  }

  removeClient(ws) {
    this.clients.delete(ws);
    if (this.clients.size === 0) {
      this.scheduleStop();
    }
  }

  scheduleStop() {
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      if (this.clients.size === 0) {
        this.stop();
      }
    }, 2500);
    if (this.stopTimer.unref) this.stopTimer.unref();
  }

  setFps(newFps) {
    const clamped = Math.max(15, Math.min(120, Math.round(Number(newFps) || 60)));
    if (clamped === this.fps && this.proc) return;
    this.fps = clamped;
    if (this.proc && this.proc.stdin && !this.proc.stdin.destroyed) {
      this.proc.stdin.write(`fps ${clamped}\n`);
    }
  }

  setScale(newScale) {
    const clamped = Math.max(0.3, Math.min(1.0, Number(newScale) || 0.65));
    if (Math.abs(clamped - this.scale) < 0.02) return;
    this.scale = clamped;
    if (this.proc) {
      this.stop();
      if (this.clients.size > 0) {
        for (const ws of this.clients) {
          ws._awaitingKeyframe = true;
          ws._sentConfig = false;
        }
        this.ensureStarted();
      }
    }
  }

  requestKeyframe() {
    if (this.proc && this.proc.stdin && !this.proc.stdin.destroyed) {
      try {
        this.proc.stdin.write("keyframe\n");
      } catch {
        // ignore
      }
    }
  }

  writeControl(line) {
    if (this.proc && this.proc.stdin && !this.proc.stdin.destroyed) {
      try {
        this.proc.stdin.write(line);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  sendTouch1(phase, rx, ry, edge = 0, rotation = 0) {
    const p = phase === "d" || phase === "u" ? phase : "m";
    const cx = Math.max(0, Math.min(1, Number(rx) || 0));
    const cy = Math.max(0, Math.min(1, Number(ry) || 0));
    const e = Math.max(0, Math.min(4, Math.round(Number(edge) || 0)));
    const r = ((Math.round(Number(rotation) || 0) % 360) + 360) % 360;
    return this.writeControl(`t1 ${p} ${cx.toFixed(5)} ${cy.toFixed(5)} ${e} ${r}\n`);
  }

  sendTouch2(phase, rx1, ry1, rx2, ry2, rotation = 0) {
    const p = phase === "d" || phase === "u" ? phase : "m";
    const x1 = Math.max(0, Math.min(1, Number(rx1) || 0));
    const y1 = Math.max(0, Math.min(1, Number(ry1) || 0));
    const x2 = Math.max(0, Math.min(1, Number(rx2) || 0));
    const y2 = Math.max(0, Math.min(1, Number(ry2) || 0));
    const r = ((Math.round(Number(rotation) || 0) % 360) + 360) % 360;
    return this.writeControl(
      `t2 ${p} ${x1.toFixed(5)} ${y1.toFixed(5)} ${x2.toFixed(5)} ${y2.toFixed(5)} ${r}\n`
    );
  }

  static resolveHardwareButtonSpec(button) {
    const key = String(button || "").toLowerCase();
    const btnMap = {
      home: { kind: "btn", source: 0 },
      lock: { kind: "btn", source: 1 },
      power: { kind: "btn", source: 1 },
      "side-button": { kind: "btn", source: 3000 },
      "apple-pay": { kind: "btn", source: 500 },
      siri: { kind: "hid", page: 0x0c, usage: 0xcf },
      volup: { kind: "hid", page: 0x0c, usage: 0xe9 },
      "volume-up": { kind: "hid", page: 0x0c, usage: 0xe9 },
      voldown: { kind: "hid", page: 0x0c, usage: 0xea },
      "volume-down": { kind: "hid", page: 0x0c, usage: 0xea },
      action: { kind: "hid", page: 0x0b, usage: 0x2d, defaultHoldMs: 700 },
      "ringer-button": { kind: "hid", page: 0x0b, usage: 0x2d, defaultHoldMs: 700 },
      mute: { kind: "switch", page: 0x0b, usage: 0x2e },
      ringer: { kind: "switch", page: 0x0b, usage: 0x2e },
      "ringer-switch": { kind: "switch", page: 0x0b, usage: 0x2e },
    };
    return btnMap[key] || null;
  }

  sendHardwareButtonState(button, state) {
    const spec = NativeH264Stream.resolveHardwareButtonSpec(button);
    if (!spec) return false;
    const isDown = state === "down" || state === "on" || state === true || state === 1;
    const op = isDown ? 1 : 2;
    if (spec.kind === "btn") {
      return this.writeControl(`btn ${spec.source} ${op}\n`);
    }
    return this.writeControl(`hid ${spec.page} ${spec.usage} ${op}\n`);
  }

  sendHardwareButton(button, holdMs) {
    const spec = NativeH264Stream.resolveHardwareButtonSpec(button);
    if (!spec) return false;
    if (spec.kind === "switch") {
      // Stateless click fallback: toggle silent state on switch
      this._switchMuted = !this._switchMuted;
      return this.writeControl(`hid ${spec.page} ${spec.usage} ${this._switchMuted ? 1 : 2}\n`);
    }
    const fallbackHold = spec.defaultHoldMs || 50;
    const ms = Math.max(20, Math.min(3000, Math.round(Number(holdMs) || fallbackHold)));
    if (spec.kind === "btn") {
      if (!this.writeControl(`btn ${spec.source} 1\n`)) return false;
      setTimeout(() => this.writeControl(`btn ${spec.source} 2\n`), ms);
      return true;
    }
    if (!this.writeControl(`hid ${spec.page} ${spec.usage} 1\n`)) return false;
    setTimeout(() => this.writeControl(`hid ${spec.page} ${spec.usage} 2\n`), ms);
    return true;
  }

  enqueueKeyTask(fn) {
    const next = this._keyQueue.catch(() => {}).then(() => fn());
    this._keyQueue = next;
    return next;
  }

  sendRawKey(code, op) {
    const c = Math.round(Number(code));
    if (!Number.isFinite(c) || c < 0 || c > 255) return false;
    if (op === 2) {
      return this.writeControl(`key ${c} 1\nkey ${c} 0\n`);
    }
    return this.writeControl(`key ${c} ${op ? 1 : 0}\n`);
  }

  sendNativeKey(keycode, modifiers = []) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return Promise.resolve(false);
    const code = Math.round(Number(keycode));
    if (!Number.isFinite(code) || code < 0 || code > 255) return Promise.resolve(false);
    const mods = Array.isArray(modifiers)
      ? modifiers.map((m) => Math.round(Number(m))).filter((m) => Number.isFinite(m) && m >= 0 && m <= 255)
      : [];

    if (mods.length === 0) {
      return Promise.resolve(this.writeControl(`key ${code} 1\nkey ${code} 0\n`));
    }

    let lines = "";
    for (const m of mods) lines += `key ${m} 1\n`;
    lines += `key ${code} 1\nkey ${code} 0\n`;
    for (let i = mods.length - 1; i >= 0; i--) lines += `key ${mods[i]} 0\n`;
    return Promise.resolve(this.writeControl(lines));
  }

  sendNativeAsciiText(text) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return Promise.resolve(false);
    const s = String(text || "");
    if (!s) return Promise.resolve(true);
    const seq = [];
    for (const ch of s) {
      const entry = ASCII_TO_HID.get(ch);
      if (!entry) return Promise.resolve(false);
      seq.push(entry);
    }
    // Single character: zero sleep, immediate write!
    if (seq.length === 1) {
      const [code, shift] = seq[0];
      const payload = shift
        ? `key ${HID_SHIFT} 1\nkey ${code} 1\nkey ${code} 0\nkey ${HID_SHIFT} 0\n`
        : `key ${code} 1\nkey ${code} 0\n`;
      return Promise.resolve(this.writeControl(payload));
    }
    // Multi-character burst: write each character atomically with minimal 2ms cadence so iOS never drops keys
    return this.enqueueKeyTask(async () => {
      if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return false;
      for (let i = 0; i < seq.length; i++) {
        const [code, shift] = seq[i];
        const payload = shift
          ? `key ${HID_SHIFT} 1\nkey ${code} 1\nkey ${code} 0\nkey ${HID_SHIFT} 0\n`
          : `key ${code} 1\nkey ${code} 0\n`;
        if (!this.writeControl(payload)) return false;
        if (i + 1 < seq.length) await sleepMs(2);
      }
      return true;
    });
  }

  broadcastMeta(metaObj) {
    const payload = JSON.stringify({ type: "meta", ...metaObj });
    for (const ws of this.clients) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  }

  ensureStarted() {
    if (this.proc && !this.proc.killed) return;
    this.buf = Buffer.alloc(0);
    this.lastError = null;

    const streamerBin = getStreamerBin();
    if (!streamerBin) {
      this.lastError = "Native sim-streamer binary unavailable";
      this.notifyError(this.lastError);
      return;
    }

    const args = [
      "--udid",
      this.udid,
      "--fps",
      String(this.fps),
      "--scale",
      String(this.scale),
    ];
    if (this.virtualMode) {
      // Right-size bitrate for Orca's 256 KiB IPC post cap so 60/120fps app transitions
      // never chunk-split or trigger congestion while staying crisp in the sidebar pane.
      args.push("--bitrate", String(this.fps >= 90 ? 5_000_000 : 3_500_000));
    }
    const proc = spawn(streamerBin, args, {
      env: EXEC_ENV,
      stdio: ["pipe", "pipe", "pipe"],
    });
    proc.stdin.on("error", () => {});
    this.proc = proc;

    proc.stderr.on("data", (d) => {
      const msg = d.toString("utf8").trim();
      if (msg && /failed|error/i.test(msg)) {
        this.lastError = msg;
      }
    });

    proc.stdout.on("data", (chunk) => {
      this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
      if (this.buf.length > 32 * 1024 * 1024) {
        this.buf = Buffer.alloc(0);
        return;
      }

      let offset = 0;
      while (this.buf.length - offset >= 17) {
        const payloadLen = this.buf.readUInt32BE(offset);
        if (payloadLen > 16 * 1024 * 1024) {
          offset = this.buf.length;
          break;
        }
        const packetLen = 17 + payloadLen;
        if (this.buf.length - offset < packetLen) break;

        // Copy exact packet slice to send cleanly over WebSocket
        const packet = Buffer.from(this.buf.subarray(offset, offset + packetLen));
        const flags = packet[4];
        offset += packetLen;

        this.broadcastPacket(packet, flags);
      }

      if (offset > 0) {
        this.buf = offset === this.buf.length ? Buffer.alloc(0) : Buffer.from(this.buf.subarray(offset));
      }
    });

    proc.on("error", (err) => {
      this.lastError = err.message;
      this.proc = null;
      this.notifyError(err.message);
    });

    proc.on("close", (code) => {
      if (this.proc === proc) {
        this.proc = null;
      }
      if (code && code !== 0 && this.clients.size > 0) {
        this.notifyError(this.lastError || `sim-streamer exited with code ${code}`);
      }
    });
  }

  broadcastPacket(packet, flags) {
    const isConfig = Boolean(flags & FLAG_CONFIG);
    const isKey = Boolean(flags & FLAG_KEYFRAME);

    if (isConfig) {
      this.lastConfigPacket = packet;
    }

    for (const ws of this.clients) {
      if (ws.readyState !== 1) continue;

      if (isConfig) {
        ws.send(packet, { binary: true });
        ws._sentConfig = true;
        continue;
      }

      // For real TCP sockets, shed early on socket backpressure and immediately ask
      // VideoToolbox for a fresh IDR keyframe so recovery takes ~4ms instead of 3s.
      // VirtualWsClient manages its own batch staging & H.264-safe congestion control.
      if (!ws.isVirtual && !isKey && ws.bufferedAmount > 128 * 1024) {
        if (!ws._awaitingKeyframe) {
          ws._awaitingKeyframe = true;
          const now = Date.now();
          if (now - this._lastAutoKeyframeAt > 400) {
            this._lastAutoKeyframeAt = now;
            this.requestKeyframe();
          }
        }
        continue;
      }

      if (ws._awaitingKeyframe) {
        if (!isKey) continue;
        if (!ws._sentConfig && this.lastConfigPacket) {
          ws.send(this.lastConfigPacket, { binary: true });
          ws._sentConfig = true;
        }
        ws._awaitingKeyframe = false;
      }

      ws.send(packet, { binary: true });
    }
  }

  notifyError(message) {
    const payload = JSON.stringify({ type: "error", message });
    for (const ws of this.clients) {
      if (ws.readyState === 1) {
        ws.send(payload);
      }
    }
  }

  stop() {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.proc) {
      try {
        if (this.proc.stdin && !this.proc.stdin.destroyed) {
          this.proc.stdin.write("quit\n");
          this.proc.stdin.end();
        }
      } catch {
        // ignore
      }
      const p = this.proc;
      this.proc = null;
      setTimeout(() => {
        try {
          if (!p.killed) p.kill("SIGTERM");
        } catch {
          // ignore
        }
      }, 300).unref();
    }
    this.buf = Buffer.alloc(0);
    this.lastConfigPacket = null;
  }
}

export class LocalStreamServer {
  constructor(simulatorManager) {
    this.sim = simulatorManager;
    this.token = crypto.randomBytes(24).toString("hex");
    this.httpServer = null;
    this.wss = null;
    this.port = 0;
    this.virtualMode = false;
    this.streams = new Map();
  }

  get nativeAvailable() {
    return Boolean(getStreamerBin());
  }

  enableVirtualMode() {
    this.virtualMode = true;
    return this.getConnectionInfo();
  }

  async start() {
    if (this.httpServer) return this.port;

    this.httpServer = http.createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, nativeAvailable: this.nativeAvailable }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    this.wss = new WebSocketServer({
      server: this.httpServer,
      perMessageDeflate: false, // H.264 is already compressed; skip deflate CPU overhead!
    });
    this.wss.on("error", () => {});

    this.wss.on("connection", (ws, req) => {
      ws.on("error", () => {});
      try {
        if (ws._socket && typeof ws._socket.setNoDelay === "function") {
          ws._socket.setNoDelay(true);
        }
        const url = new URL(req.url || "/", `http://127.0.0.1:${this.port}`);
        const params = Object.fromEntries(url.searchParams.entries());
        this.attachClient(ws, params, { skipAuth: false });
      } catch (err) {
        try { ws.close(1011, err.message); } catch {}
      }
    });

    await new Promise((resolve, reject) => {
      const onErr = (err) => {
        this.httpServer?.off("listening", onListen);
        reject(err);
      };
      const onListen = () => {
        this.httpServer?.off("error", onErr);
        const addr = this.httpServer.address();
        this.port = addr.port;
        resolve();
      };
      this.httpServer.once("error", onErr);
      this.httpServer.once("listening", onListen);
      this.httpServer.listen(0, "127.0.0.1");
    });
    this.httpServer.on("error", () => {});

    const cleanup = () => this.dispose();
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
    process.once("exit", cleanup);

    return this.port;
  }

  attachClient(ws, params = {}, { skipAuth = false } = {}) {
    try {
      if (!skipAuth) {
        const token = params.token || "";
        if (!safeTokenEqual(token, this.token)) {
          ws.close(4001, "Unauthorized");
          return;
        }
      }
      const udid = params.udid || "";
      const fps = Number(params.fps || 60);
      const scale = Number(params.scale || 0.55);

      if (!udid) {
        ws.close(4002, "Missing udid");
        return;
      }
      if (!this.nativeAvailable) {
        ws.send(JSON.stringify({ type: "error", message: "Native sim-streamer binary unavailable" }));
        ws.close(4003, "Unavailable");
        return;
      }

      // Keep only the active UDID streaming to minimize GPU/CPU load
      for (const [otherUdid, otherStream] of this.streams.entries()) {
        if (otherUdid !== udid && otherStream.clients.size === 0) {
          otherStream.stop();
          this.streams.delete(otherUdid);
        }
      }

      let stream = this.streams.get(udid);
      if (!stream) {
        stream = new NativeH264Stream(udid, { fps, scale, virtualMode: this.virtualMode });
        this.streams.set(udid, stream);
      } else {
        stream.setFps(fps);
        stream.setScale(scale);
      }

      stream.addClient(ws);

      // Send current display metadata immediately
      this.sim
        .getDisplayInfo(udid)
        .then((display) => {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: "meta", udid, display, fps: stream.fps, scale: stream.scale }));
          }
        })
        .catch(() => {});

      ws.on("message", async (raw, isBinary) => {
        if (isBinary) {
          // Zero-JSON-overhead binary real-time HID channel:
          //   0x01 (12B): single-finger touch (d/m/u)
          //   0x02 (20B): two-finger touch (d/m/u)
          //   0x03 (4B):  raw live hardware keyboard (op=1 down, op=0 up, op=2 tap, byte[2]=USB HID usage)
          const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
          if (buf.length >= 4 && buf[0] === 0x03) {
            const op = buf[1];
            const code = buf[2];
            stream.sendRawKey(code, op);
            if (op === 1) {
              if (!ws._downKeys) ws._downKeys = new Set();
              ws._downKeys.add(code);
            } else if (op === 0 && ws._downKeys) {
              ws._downKeys.delete(code);
            }
            return;
          }
          if (buf.length >= 12 && buf[0] === 0x01) {
            const phase = buf[1] === 0 ? "d" : buf[1] === 2 ? "u" : "m";
            const edge = buf[2];
            const rot = (buf[3] & 0x03) * 90;
            const rx = buf.readFloatLE(4);
            const ry = buf.readFloatLE(8);
            stream.sendTouch1(phase, rx, ry, edge, rot);
            ws._activeTouch =
              phase === "u" ? null : { mode: 1, rx, ry, edge, rotation: rot };
          } else if (buf.length >= 20 && buf[0] === 0x02) {
            const phase = buf[1] === 0 ? "d" : buf[1] === 2 ? "u" : "m";
            const rot = (buf[3] & 0x03) * 90;
            const rx1 = buf.readFloatLE(4);
            const ry1 = buf.readFloatLE(8);
            const rx2 = buf.readFloatLE(12);
            const ry2 = buf.readFloatLE(16);
            stream.sendTouch2(phase, rx1, ry1, rx2, ry2, rot);
            ws._activeTouch =
              phase === "u"
                ? null
                : { mode: 2, rx1, ry1, rx2, ry2, rotation: rot };
          }
          return;
        }
        let msg;
        try {
          msg = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }
        if (msg.type === "touch") {
          // Sub-millisecond real-time single-finger IndigoHID touch (d / m / u)
          const phase = msg.phase === "d" || msg.phase === "u" ? msg.phase : "m";
          stream.sendTouch1(phase, msg.rx, msg.ry, msg.edge || 0, msg.rotation || 0);
          ws._activeTouch =
            phase === "u"
              ? null
              : { mode: 1, rx: msg.rx, ry: msg.ry, edge: msg.edge || 0, rotation: msg.rotation || 0 };
          return;
        }
        if (msg.type === "touch2") {
          // Sub-millisecond real-time two-finger IndigoHID pinch/zoom/pan (d / m / u)
          const phase = msg.phase === "d" || msg.phase === "u" ? msg.phase : "m";
          stream.sendTouch2(phase, msg.rx1, msg.ry1, msg.rx2, msg.ry2, msg.rotation || 0);
          ws._activeTouch =
            phase === "u"
              ? null
              : {
                  mode: 2,
                  rx1: msg.rx1,
                  ry1: msg.ry1,
                  rx2: msg.rx2,
                  ry2: msg.ry2,
                  rotation: msg.rotation || 0,
                };
          return;
        }
        if (msg.type === "hidButton") {
          let ok = false;
          if (msg.state !== undefined) {
            ok = stream.sendHardwareButtonState(msg.button, msg.state);
          } else {
            ok = stream.sendHardwareButton(msg.button, msg.holdMs);
          }
          if (!ok) {
            this.sim.pressButton(udid, { button: msg.button }).catch(() => {});
          }
          return;
        }
        if (msg.type === "setFps") {
          stream.setFps(msg.fps);
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: "meta", udid, fps: stream.fps, scale: stream.scale }));
          }
        } else if (msg.type === "setScale") {
          stream.setScale(msg.scale);
        } else if (msg.type === "keyframe") {
          ws._awaitingKeyframe = true;
          stream.requestKeyframe();
        } else if (msg.type === "interact") {
          // Ultra-low-latency direct input path bypassing MCP JSON-RPC round-trip
          try {
            const result = await this.handleInteract(udid, msg, stream);
            if (msg.reqId && ws.readyState === 1) {
              ws.send(JSON.stringify({ type: "ack", reqId: msg.reqId, ok: true, result }));
            }
          } catch (err) {
            if (msg.reqId && ws.readyState === 1) {
              ws.send(JSON.stringify({ type: "ack", reqId: msg.reqId, ok: false, error: err.message }));
            }
          }
        }
      });

      const releaseClient = () => {
        // Never leave a dangling touch contact or pressed hardware key down on disconnect
        if (ws._downKeys && ws._downKeys.size > 0) {
          for (const code of ws._downKeys) {
            stream.sendRawKey(code, 0);
          }
          ws._downKeys.clear();
        }
        if (ws._activeTouch) {
          const t = ws._activeTouch;
          ws._activeTouch = null;
          if (t.mode === 1) {
            stream.sendTouch1("u", t.rx, t.ry, t.edge, t.rotation);
          } else if (t.mode === 2) {
            stream.sendTouch2("u", t.rx1, t.ry1, t.rx2, t.ry2, t.rotation);
          }
        }
        stream.removeClient(ws);
      };
      ws.on("close", releaseClient);
      ws.on("error", releaseClient);
    } catch (err) {
      try { ws.close(1011, err.message); } catch {}
    }
  }

  async handleInteract(udid, msg, stream = null) {
    switch (msg.action) {
      case "tap":
        return this.sim.tap(udid, { x: msg.x, y: msg.y, count: msg.count, hold: msg.hold });
      case "swipe":
        return this.sim.swipe(udid, {
          startX: msg.startX,
          startY: msg.startY,
          endX: msg.endX,
          endY: msg.endY,
          duration: msg.duration ?? 0.2,
        });
      case "type": {
        const text = String(msg.text ?? "");
        if (!text) return { ok: true };
        // 1) Zero-latency, lock-free native IndigoHID hardware keyboard for US ASCII
        if (stream && (await stream.sendNativeAsciiText(text))) {
          return { ok: true, nativeHid: true };
        }
        // 2) For Vietnamese / Unicode text when native HID is active, paste cleanly via iOS clipboard + Cmd+V
        if (stream && /[^\x00-\x7f]/.test(text)) {
          await this.sim.deviceSettings(udid, { clipboardText: text });
          if (await stream.sendNativeKey(25, [227])) {
            return { ok: true, nativeHid: true, pasted: true };
          }
        }
        return this.sim.typeText(udid, { text });
      }
      case "key": {
        const rawCode =
          msg.keycode !== undefined
            ? Number(msg.keycode)
            : HID_SPECIAL_KEYS[String(msg.key || "").toLowerCase()];
        if (stream && Number.isFinite(rawCode) && (await stream.sendNativeKey(rawCode, msg.modifiers))) {
          return { ok: true, nativeHid: true };
        }
        return this.sim.typeText(udid, {
          key: msg.key,
          keycode: msg.keycode,
          modifiers: msg.modifiers,
        });
      }
      case "button": {
        const holdMs = msg.duration ? Math.round(Number(msg.duration) * 1000) : msg.holdMs;
        if (stream && msg.state !== undefined && stream.sendHardwareButtonState(msg.button, msg.state)) {
          return { ok: true, button: msg.button, state: msg.state, nativeHid: true };
        }
        if (stream && stream.sendHardwareButton(msg.button, holdMs)) {
          return { ok: true, button: msg.button, nativeHid: true };
        }
        return this.sim.pressButton(udid, { button: msg.button, duration: msg.duration });
      }
      case "rotate": {
        const res = await this.sim.rotate(udid, msg.direction || "left");
        if (stream && res?.display) {
          stream.broadcastMeta({ udid, display: res.display, fps: stream.fps, scale: stream.scale });
          stream.requestKeyframe();
        }
        return res;
      }
      case "appearance":
        return this.sim.deviceSettings(udid, { appearance: msg.appearance || "dark" });
      case "clipboard":
        return this.sim.deviceSettings(udid, { clipboardText: msg.text || "" });
      default:
        throw new Error(`Unsupported WS interact action: ${msg.action}`);
    }
  }

  stopForUdid(udid) {
    const stream = this.streams.get(udid);
    if (stream) {
      stream.stop();
      this.streams.delete(udid);
    }
  }

  getConnectionInfo() {
    if (!this.nativeAvailable) return null;
    if (this.virtualMode) {
      return {
        wsOrigin: "orca://stream",
        wsUrl: "orca://stream",
        wsToken: "orca-ipc",
        supportedFps: [30, 60, 120],
        codec: "h264-avcc",
        virtual: true,
      };
    }
    if (!this.port) return null;
    return {
      wsOrigin: `ws://127.0.0.1:${this.port}`,
      wsUrl: `ws://127.0.0.1:${this.port}`,
      wsToken: this.token,
      supportedFps: [30, 60, 120],
      codec: "h264-avcc",
    };
  }

  dispose() {
    for (const s of this.streams.values()) s.stop();
    this.streams.clear();
    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // ignore
      }
      this.wss = null;
    }
    if (this.httpServer) {
      try {
        this.httpServer.close();
      } catch {
        // ignore
      }
      this.httpServer = null;
    }
  }
}
