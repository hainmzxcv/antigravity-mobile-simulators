import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { WebSocketServer } from "ws";
import { ANDROID_KEYCODES, EXEC_ENV } from "./android.mjs";

const FLAG_KEYFRAME = 0x01;
const FLAG_CONFIG = 0x02;

// Scrcpy 3.3.4 binary control message types (verified from scrcpy 3.3.4 binary)
const CTRL_INJECT_KEYCODE = 0;
const CTRL_INJECT_TEXT = 1;
const CTRL_INJECT_TOUCH = 2;
const CTRL_INJECT_SCROLL = 3;
const CTRL_BACK_OR_SCREEN_ON = 4;
const CTRL_EXPAND_NOTIFICATIONS = 5;
const CTRL_EXPAND_SETTINGS = 6;
const CTRL_COLLAPSE_PANELS = 7;
const CTRL_SET_CLIPBOARD = 9;
const CTRL_ROTATE_DEVICE = 11;

const TOUCH_ACTION_DOWN = 0;
const TOUCH_ACTION_UP = 1;
const TOUCH_ACTION_MOVE = 2;

const KEY_ACTION_DOWN = 0;
const KEY_ACTION_UP = 1;

const SCRCPY_REMOTE_PATH = "/data/local/tmp/scrcpy-server.jar";
const SCRCPY_VERSION = "3.3.4";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function splitAnnexBNalus(buf) {
  const nalus = [];
  const len = buf.length;
  let i = 0;
  let start = -1;

  while (i < len) {
    let scLen = 0;
    if (i + 3 < len && buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 0 && buf[i + 3] === 1) {
      scLen = 4;
    } else if (i + 2 < len && buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      scLen = 3;
    }

    if (scLen > 0) {
      if (start !== -1 && i > start) {
        nalus.push(buf.subarray(start, i));
      }
      i += scLen;
      start = i;
    } else {
      i++;
    }
  }
  if (start !== -1 && start < len) {
    nalus.push(buf.subarray(start, len));
  }
  return nalus;
}

function buildAvcC(sps, pps) {
  if (!sps || sps.length < 4 || !pps || pps.length < 1) return null;
  const out = Buffer.allocUnsafe(11 + sps.length + pps.length);
  out[0] = 0x01; // configurationVersion
  out[1] = sps[1]; // AVCProfileIndication
  out[2] = sps[2]; // profile_compatibility
  out[3] = sps[3]; // AVCLevelIndication
  out[4] = 0xff; // 4-byte NALU lengthSizeMinusOne = 3
  out[5] = 0xe1; // numOfSequenceParameterSets = 1
  out.writeUInt16BE(sps.length, 6);
  sps.copy(out, 8);
  const ppsOff = 8 + sps.length;
  out[ppsOff] = 0x01; // numOfPictureParameterSets = 1
  out.writeUInt16BE(pps.length, ppsOff + 1);
  pps.copy(out, ppsOff + 3);
  return out;
}

// Parse coded dimensions from H.264 SPS NALU so orientation changes update instantaneously
function parseSpsDimensions(sps) {
  try {
    if (!sps || sps.length < 5) return null;
    // Remove emulation prevention bytes (0x00 0x00 0x03 -> 0x00 0x00)
    const rbsp = [];
    for (let i = 1; i < sps.length; i++) {
      if (i >= 3 && sps[i] === 0x03 && sps[i - 1] === 0x00 && sps[i - 2] === 0x00) continue;
      rbsp.push(sps[i]);
    }
    let bitPos = 0;
    const readBit = () => {
      const byteIdx = bitPos >> 3;
      if (byteIdx >= rbsp.length) return 0;
      const b = (rbsp[byteIdx] >> (7 - (bitPos & 7))) & 1;
      bitPos++;
      return b;
    };
    const readBits = (n) => {
      let v = 0;
      for (let i = 0; i < n; i++) v = (v << 1) | readBit();
      return v;
    };
    const readUE = () => {
      let zeros = 0;
      while (readBit() === 0 && zeros < 32) zeros++;
      let val = (1 << zeros) - 1;
      if (zeros > 0) val += readBits(zeros);
      return val;
    };
    const readSE = () => {
      const u = readUE();
      return u & 1 ? (u + 1) >> 1 : -(u >> 1);
    };

    const profileIdc = readBits(8);
    readBits(8); // constraints
    readBits(8); // level_idc
    readUE(); // seq_parameter_set_id

    let chromaFormatIdc = 1;
    let separateColourPlane = 0;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134].includes(profileIdc)) {
      chromaFormatIdc = readUE();
      if (chromaFormatIdc === 3) separateColourPlane = readBit();
      readUE(); // bit_depth_luma_minus8
      readUE(); // bit_depth_chroma_minus8
      readBit(); // qpprime_y_zero_transform_bypass_flag
      const scalingMatrixPresent = readBit();
      if (scalingMatrixPresent) {
        const count = chromaFormatIdc !== 3 ? 8 : 12;
        for (let i = 0; i < count; i++) {
          if (readBit()) {
            const size = i < 6 ? 16 : 64;
            let lastScale = 8;
            let nextScale = 8;
            for (let j = 0; j < size; j++) {
              if (nextScale !== 0) {
                const delta = readSE();
                nextScale = (lastScale + delta + 256) % 256;
              }
              lastScale = nextScale === 0 ? lastScale : nextScale;
            }
          }
        }
      }
    }

    readUE(); // log2_max_frame_num_minus4
    const picOrderCntType = readUE();
    if (picOrderCntType === 0) {
      readUE();
    } else if (picOrderCntType === 1) {
      readBit();
      readSE();
      readSE();
      const numRef = readUE();
      for (let i = 0; i < numRef; i++) readSE();
    }
    readUE(); // max_num_ref_frames
    readBit(); // gaps_in_frame_num_value_allowed_flag

    const picWidthInMbsMinus1 = readUE();
    const picHeightInMapUnitsMinus1 = readUE();
    const frameMbsOnly = readBit();
    if (!frameMbsOnly) readBit();
    readBit(); // direct_8x8_inference_flag

    let cropLeft = 0, cropRight = 0, cropTop = 0, cropBottom = 0;
    if (readBit()) {
      cropLeft = readUE();
      cropRight = readUE();
      cropTop = readUE();
      cropBottom = readUE();
    }

    const subWidthC = chromaFormatIdc === 1 || chromaFormatIdc === 2 ? 2 : 1;
    const subHeightC = chromaFormatIdc === 1 ? 2 : 1;
    const cropUnitX = separateColourPlane === 1 || chromaFormatIdc === 0 ? 1 : subWidthC;
    const cropUnitY =
      (separateColourPlane === 1 || chromaFormatIdc === 0 ? 1 : subHeightC) * (2 - frameMbsOnly);

    const width = (picWidthInMbsMinus1 + 1) * 16 - (cropLeft + cropRight) * cropUnitX;
    const height = (2 - frameMbsOnly) * (picHeightInMapUnitsMinus1 + 1) * 16 - (cropTop + cropBottom) * cropUnitY;
    if (width >= 120 && width <= 4096 && height >= 120 && height <= 4096) {
      return { width, height };
    }
    return null;
  } catch {
    return null;
  }
}

function packBinaryPacket(flags, width, height, tsUsBigInt, payload) {
  const pkt = Buffer.allocUnsafe(17 + payload.length);
  pkt.writeUInt32BE(payload.length, 0);
  pkt.writeUInt8(flags, 4);
  pkt.writeUInt16BE(width & 0xffff, 5);
  pkt.writeUInt16BE(height & 0xffff, 7);
  pkt.writeBigUInt64BE(tsUsBigInt >= 0n ? tsUsBigInt : 0n, 9);
  payload.copy(pkt, 17);
  return pkt;
}

function nalusToAvcc(nalus) {
  let total = 0;
  for (const n of nalus) total += 4 + n.length;
  const out = Buffer.allocUnsafe(total);
  let off = 0;
  for (const n of nalus) {
    out.writeUInt32BE(n.length, off);
    off += 4;
    n.copy(out, off);
    off += n.length;
  }
  return out;
}

// =============================================================================
// Scrcpy 3.3.4 Hardware H.264 Stream + Binary Input Controller
// =============================================================================
class ScrcpyH264Stream {
  constructor(serial, manager, { fps = 60, maxSize = 1600, virtualMode = false } = {}) {
    this.serial = serial;
    this.manager = manager;
    this.fps = fps;
    this.maxSize = virtualMode ? Math.min(maxSize, 1080) : maxSize;
    this.virtualMode = Boolean(virtualMode);
    this.clients = new Set();

    this.proc = null;
    this.videoSocket = null;
    this.controlSocket = null;
    this.localPort = null;
    this.scid = null;

    this.startPromise = null;
    this._startGen = 0;
    this.stopTimer = null;
    this.lastError = null;
    this.closing = false;

    this.videoWidth = 0;
    this.videoHeight = 0;
    this.lastSps = null;
    this.lastPps = null;
    this.lastConfigPacket = null;
    this.lastKeyframePacket = null;
    this.clipSeq = 1n;
    this.frameCount = 0;
    this.retryCount = 0;
    this.retryTimer = null;
    this.firstFrameWatchdog = null;
    this.onDeviceOffline = null;

    // Video stream parser state
    this._stage = "dummy"; // dummy -> deviceMeta -> codecMeta -> frameHeader -> frameBody
    this._vbuf = Buffer.alloc(0);
    this._framePtsFlags = 0n;
    this._frameSize = 0;
  }

  addClient(ws) {
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.clients.add(ws);
    ws._awaitingKeyframe = true;
    ws._sentConfig = false;

    this.ensureStarted().catch((err) => {
      this.lastError = err.message;
      this._handleStreamFailure(err);
    });

    if (this.lastConfigPacket && ws.readyState === 1) {
      ws.send(this.lastConfigPacket, { binary: true });
      ws._sentConfig = true;
      if (this.lastKeyframePacket) {
        ws.send(this.lastKeyframePacket, { binary: true });
        ws._awaitingKeyframe = false;
      }
    }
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
      if (this.clients.size === 0) this.stop();
    }, 3000);
    if (this.stopTimer.unref) this.stopTimer.unref();
  }

  setFps(newFps) {
    const clamped = clamp(Math.round(Number(newFps) || 60), 15, 120);
    if (clamped === this.fps && (this.videoSocket || this.startPromise)) return;
    this.fps = clamped;
    if (this.clients.size > 0) {
      this.restart();
    }
  }

  setMaxSize(newMaxSize) {
    const clamped = clamp(Math.round(Number(newMaxSize) || 1080), 480, 1920);
    if (clamped === this.maxSize && (this.videoSocket || this.startPromise)) return;
    this.maxSize = clamped;
    if (this.clients.size > 0) {
      this.restart();
    }
  }

  restart() {
    this.stop({ keepRetries: true });
    for (const ws of this.clients) {
      ws._awaitingKeyframe = true;
      ws._sentConfig = false;
    }
    this.ensureStarted().catch((err) => {
      this.lastError = err.message;
      this._handleStreamFailure(err);
    });
  }

  async _isDeviceOnline() {
    try {
      const { stdout } = await this.manager.adb(this.serial, ["get-state"], { timeout: 2500 });
      return stdout.trim() === "device";
    } catch {
      return false;
    }
  }

  async _handleStreamFailure(err) {
    if (this.closing || this.clients.size === 0) return;
    const online = await this._isDeviceOnline();
    if (this.closing || this.clients.size === 0) return;
    if (!online) {
      if (this.onDeviceOffline) this.onDeviceOffline(this.serial);
      return;
    }
    if (this.retryCount < 4) {
      this.retryCount += 1;
      const delay = 700 * this.retryCount;
      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (!this.closing && this.clients.size > 0 && !this.videoSocket) {
          this.ensureStarted().catch((e) => this._handleStreamFailure(e));
        }
      }, delay);
      if (this.retryTimer.unref) this.retryTimer.unref();
      return;
    }
    this.broadcastJson({ type: "error", message: err?.message || "H.264 stream failed" });
  }

  _armFirstFrameWatchdog() {
    if (this.firstFrameWatchdog) clearTimeout(this.firstFrameWatchdog);
    const startFrames = this.frameCount;
    this.firstFrameWatchdog = setTimeout(async () => {
      this.firstFrameWatchdog = null;
      if (this.closing || this.clients.size === 0) return;
      if (this.frameCount > startFrames) return;
      // Connected to scrcpy-server but zero frames arrived (e.g. asleep or static snapshot surface).
      // Wake display and restart scrcpy cleanly if device is still online.
      const online = await this._isDeviceOnline();
      if (!online) {
        if (this.onDeviceOffline) this.onDeviceOffline(this.serial);
        return;
      }
      await this.manager
        .adb(this.serial, ["shell", "input keyevent 224; true"], { timeout: 3000 })
        .catch(() => {});
      if (this.retryCount < 3 && !this.closing && this.clients.size > 0 && this.frameCount === startFrames) {
        this.retryCount += 1;
        this.restart();
      }
    }, 2800);
    if (this.firstFrameWatchdog.unref) this.firstFrameWatchdog.unref();
  }

  broadcastJson(obj) {
    const payload = JSON.stringify(obj);
    for (const ws of this.clients) {
      if (ws.readyState === 1) {
        try {
          ws.send(payload);
        } catch {
          // client socket closed mid-broadcast
        }
      }
    }
  }

  async ensureServerPushed(serverPath) {
    const localStat = await fs.stat(serverPath);
    let remoteSize = -1;
    try {
      const { stdout } = await this.manager.adb(
        this.serial,
        ["shell", `stat -c%s ${SCRCPY_REMOTE_PATH} 2>/dev/null || wc -c < ${SCRCPY_REMOTE_PATH} 2>/dev/null || echo -1`],
        { timeout: 5000 }
      );
      remoteSize = parseInt(stdout.trim(), 10);
    } catch {
      remoteSize = -1;
    }
    if (remoteSize !== localStat.size) {
      await this.manager.adb(this.serial, ["push", serverPath, SCRCPY_REMOTE_PATH], { timeout: 15_000 });
    }
  }

  async ensureStarted() {
    if (this.videoSocket && !this.videoSocket.destroyed) return;
    if (this.startPromise) return this.startPromise;

    const gen = ++this._startGen;
    const p = this._startInternal(gen).finally(() => {
      if (this.startPromise === p) this.startPromise = null;
    });
    this.startPromise = p;
    return p;
  }

  async _startInternal(gen) {
    this.closing = false;
    this.lastError = null;
    const isStale = () => this.closing || this._startGen !== gen;

    const serverPath = await this.manager.findScrcpyServer();
    if (isStale()) return;
    if (!serverPath) {
      throw new Error("scrcpy-server not found. Install scrcpy via Homebrew (`brew install scrcpy`).");
    }

    await this.ensureServerPushed(serverPath);
    if (isStale()) return;

    // Ensure display is awake before attaching scrcpy encoder (prevents black frame after Quick Boot)
    await this.manager
      .adb(
        this.serial,
        ["shell", "dumpsys power 2>/dev/null | grep -q 'mWakefulness=Awake' || input keyevent 224; true"],
        { timeout: 3500 }
      )
      .catch(() => {});
    if (isStale()) return;

    // scrcpy-server parses scid with Java Integer.parseInt(val, 16) -> must fit signed 31-bit int (<= 0x7fffffff)
    const scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, "0");
    const port = await getFreePort();
    if (isStale()) return;
    this.scid = scid;
    this.localPort = port;

    await this.manager.adb(this.serial, ["forward", `tcp:${port}`, `localabstract:scrcpy_${scid}`], {
      timeout: 6000,
    });
    if (isStale()) {
      this.manager.adb(this.serial, ["forward", "--remove", `tcp:${port}`], { timeout: 3000 }).catch(() => {});
      return;
    }

    const adbBin = await this.manager.resolveAdb();
    if (isStale()) return;
    // Right-size H.264 bitrate in Orca isolated-IPC mode so 60/120fps batches stay well
    // under Orca's 256 KiB post cap during heavy app-launch transitions without splitting.
    const bitRate = this.virtualMode
      ? (this.fps >= 90 ? 5_500_000 : 4_000_000)
      : (this.fps >= 90 ? 14_000_000 : 10_000_000);
    const effectiveMaxSize = this.virtualMode ? Math.min(this.maxSize, 1080) : this.maxSize;
    const serverArgs = [
      "-s",
      this.serial,
      "shell",
      `CLASSPATH=${SCRCPY_REMOTE_PATH}`,
      "app_process",
      "/",
      "com.genymobile.scrcpy.Server",
      SCRCPY_VERSION,
      `scid=${scid}`,
      "log_level=warn",
      "tunnel_forward=true",
      "audio=false",
      "control=true",
      "video_codec=h264",
      `max_size=${effectiveMaxSize}`,
      `max_fps=${this.fps}`,
      `video_bit_rate=${bitRate}`,
      this.virtualMode ? "video_codec_options=i-frame-interval=1" : "video_codec_options=i-frame-interval=2",
      "send_dummy_byte=true",
      "send_device_meta=true",
      "send_codec_meta=true",
      "send_frame_meta=true",
      "stay_awake=true",
      "cleanup=false",
    ];

    const proc = spawn(adbBin, serverArgs, {
      env: EXEC_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = proc;

    let stderrBuf = "";
    proc.stderr.on("data", (d) => {
      stderrBuf = (stderrBuf + d.toString("utf8")).slice(-1200);
    });
    proc.stdout.on("data", (d) => {
      stderrBuf = (stderrBuf + d.toString("utf8")).slice(-1200);
    });
    proc.on("error", (err) => {
      stderrBuf = (stderrBuf + `\nspawn error: ${err?.message || err}`).slice(-1200);
      if (this.proc === proc) {
        this.proc = null;
      }
    });
    proc.on("close", () => {
      if (this.proc === proc) {
        this.proc = null;
        if (!isStale() && this.clients.size > 0) {
          this.lastError = stderrBuf.trim() || "scrcpy-server exited";
        }
      }
    });

    // Connect video socket and wait for the 0x00 dummy byte confirming server accepted
    const videoSock = await this._connectVideoWithRetry(
      port,
      () => proc.exitCode !== null || isStale(),
      () => stderrBuf
    );
    // Guard videoSock immediately before awaiting control socket so an abrupt emulator crash cannot emit an unhandled socket error
    videoSock.on("error", () => {});
    if (isStale()) {
      videoSock.destroy();
      try { proc.kill("SIGTERM"); } catch {}
      return;
    }

    this.videoSocket = videoSock;
    this._stage = "deviceMeta";

    // Immediately connect control socket
    const ctrlSock = await this._connectRaw(port);
    ctrlSock.on("error", () => {});
    if (isStale()) {
      ctrlSock.destroy();
      videoSock.destroy();
      try { proc.kill("SIGTERM"); } catch {}
      return;
    }
    ctrlSock.setNoDelay(true);
    this._ctrlBuf = Buffer.alloc(0);
    ctrlSock.on("data", (chunk) => {
      this._onControlData(chunk);
    });
    ctrlSock.on("close", () => {
      if (this.controlSocket === ctrlSock) this.controlSocket = null;
      this._rejectAllClipAcks(new Error("Control socket closed"));
    });
    this.controlSocket = ctrlSock;

    // Attach ongoing video stream handler
    videoSock.on("data", (chunk) => this._onVideoData(chunk));
    videoSock.on("close", () => {
      if (this.videoSocket === videoSock) {
        this.videoSocket = null;
        if (!isStale() && this.clients.size > 0) {
          this._handleStreamFailure(new Error("Video stream closed"));
        }
      }
    });

    this._armFirstFrameWatchdog();

    // Process any bytes that arrived alongside the dummy byte
    if (this._vbuf.length > 0) {
      this._processVideoBuffer();
    }
  }

  _connectRaw(port) {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: "127.0.0.1", port });
      const onErr = (err) => {
        sock.destroy();
        reject(err);
      };
      sock.once("error", onErr);
      sock.once("connect", () => {
        sock.off("error", onErr);
        resolve(sock);
      });
    });
  }

  async _connectVideoWithRetry(port, isProcDead, getStderr) {
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      if (this.closing) throw new Error("Stream closed");
      if (isProcDead()) {
        throw new Error(`scrcpy-server terminated early: ${getStderr().trim()}`);
      }
      try {
        const sock = await this._connectRaw(port);
        sock.setNoDelay(true);
        const gotDummy = await new Promise((resolve) => {
          let done = false;
          const finish = (ok, leftover) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            sock.off("data", onData);
            sock.off("close", onClose);
            sock.off("error", onErr);
            if (ok && leftover && leftover.length > 0) {
              this._vbuf = leftover;
            } else {
              this._vbuf = Buffer.alloc(0);
            }
            resolve(ok);
          };
          const timer = setTimeout(() => finish(false), 600);
          const onData = (chunk) => {
            if (chunk.length >= 1) {
              finish(true, chunk.subarray(1));
            }
          };
          const onClose = () => finish(false);
          const onErr = () => finish(false);
          sock.on("data", onData);
          sock.once("close", onClose);
          sock.once("error", onErr);
        });
        if (gotDummy) return sock;
        sock.destroy();
      } catch {
        // retry
      }
      await sleep(75);
    }
    throw new Error(`Timed out connecting to scrcpy-server on ${this.serial}: ${getStderr().trim()}`);
  }

  _onVideoData(chunk) {
    this._vbuf = this._vbuf.length === 0 ? chunk : Buffer.concat([this._vbuf, chunk]);
    if (this._vbuf.length > 32 * 1024 * 1024) {
      this._vbuf = Buffer.alloc(0);
      return;
    }
    this._processVideoBuffer();
  }

  _processVideoBuffer() {
    while (true) {
      if (this._stage === "deviceMeta") {
        if (this._vbuf.length < 64) return;
        this._vbuf = this._vbuf.subarray(64);
        this._stage = "codecMeta";
      } else if (this._stage === "codecMeta") {
        if (this._vbuf.length < 12) return;
        // codecId (4B), width (4B), height (4B)
        this.videoWidth = this._vbuf.readUInt32BE(4);
        this.videoHeight = this._vbuf.readUInt32BE(8);
        this._vbuf = this._vbuf.subarray(12);
        this._stage = "frameHeader";
        this.broadcastJson({
          type: "meta",
          serial: this.serial,
          videoWidth: this.videoWidth,
          videoHeight: this.videoHeight,
          fps: this.fps,
        });
      } else if (this._stage === "frameHeader") {
        if (this._vbuf.length < 12) return;
        this._framePtsFlags = this._vbuf.readBigUInt64BE(0);
        this._frameSize = this._vbuf.readUInt32BE(8);
        this._vbuf = this._vbuf.subarray(12);
        if (this._frameSize > 16 * 1024 * 1024) {
          this._vbuf = Buffer.alloc(0);
          return;
        }
        this._stage = "frameBody";
      } else if (this._stage === "frameBody") {
        if (this._vbuf.length < this._frameSize) return;
        const payload = this._vbuf.subarray(0, this._frameSize);
        this._vbuf = this._vbuf.subarray(this._frameSize);
        this._stage = "frameHeader";
        this._handleH264Packet(this._framePtsFlags, payload);
      } else {
        return;
      }
    }
  }

  _handleH264Packet(ptsFlags, annexB) {
    const isConfig = (ptsFlags & (1n << 63n)) !== 0n;
    const isKeyFlag = (ptsFlags & (1n << 62n)) !== 0n;
    const ptsUs = ptsFlags & ((1n << 62n) - 1n);

    const nalus = splitAnnexBNalus(annexB);
    if (nalus.length === 0) return;

    let spsUpdated = false;
    const videoNalus = [];
    let hasIdr = false;

    for (const nalu of nalus) {
      if (nalu.length === 0) continue;
      const nalType = nalu[0] & 0x1f;
      if (nalType === 7) {
        this.lastSps = Buffer.from(nalu);
        spsUpdated = true;
        const dims = parseSpsDimensions(this.lastSps);
        if (dims && (dims.width !== this.videoWidth || dims.height !== this.videoHeight)) {
          this.videoWidth = dims.width;
          this.videoHeight = dims.height;
          this.manager.displayCache.delete(this.serial);
          this.manager
            .getDisplayInfo(this.serial, { forceRefresh: true })
            .then((display) => {
              this.broadcastJson({
                type: "meta",
                serial: this.serial,
                videoWidth: this.videoWidth,
                videoHeight: this.videoHeight,
                display,
                fps: this.fps,
              });
            })
            .catch(() => {
              this.broadcastJson({
                type: "meta",
                serial: this.serial,
                videoWidth: this.videoWidth,
                videoHeight: this.videoHeight,
                fps: this.fps,
              });
            });
        }
      } else if (nalType === 8) {
        this.lastPps = Buffer.from(nalu);
        spsUpdated = true;
      } else {
        if (nalType === 5) hasIdr = true;
        videoNalus.push(nalu);
      }
    }

    if ((isConfig || spsUpdated) && this.lastSps && this.lastPps) {
      const avcC = buildAvcC(this.lastSps, this.lastPps);
      if (avcC) {
        const cfgPkt = packBinaryPacket(FLAG_CONFIG, this.videoWidth, this.videoHeight, 0n, avcC);
        this.lastConfigPacket = cfgPkt;
        this.lastKeyframePacket = null;
        for (const ws of this.clients) {
          if (ws.readyState === 1) {
            try {
              ws.send(cfgPkt, { binary: true });
              ws._sentConfig = true;
              ws._awaitingKeyframe = true;
            } catch {
              // ignore closing socket
            }
          }
        }
      }
    }

    if (videoNalus.length === 0) return;

    const isKey = isKeyFlag || hasIdr;
    const avccPayload = nalusToAvcc(videoNalus);
    const framePkt = packBinaryPacket(
      isKey ? FLAG_KEYFRAME : 0,
      this.videoWidth,
      this.videoHeight,
      ptsUs,
      avccPayload
    );

    if (isKey) {
      this.lastKeyframePacket = framePkt;
    }
    this.frameCount += 1;
    this.retryCount = 0;
    if (this.firstFrameWatchdog) {
      clearTimeout(this.firstFrameWatchdog);
      this.firstFrameWatchdog = null;
    }

    for (const ws of this.clients) {
      if (ws.readyState !== 1) continue;
      if (!ws._sentConfig) {
        if (this.lastConfigPacket) {
          try {
            ws.send(this.lastConfigPacket, { binary: true });
            ws._sentConfig = true;
          } catch {
            continue;
          }
        } else {
          continue;
        }
      }
      if (ws._awaitingKeyframe) {
        if (!isKey) continue;
        ws._awaitingKeyframe = false;
      }
      // VirtualWsClient manages its own H.264-safe congestion policy; for real TCP WS,
      // if a P-frame is dropped on backpressure, wait cleanly for next IDR keyframe.
      if (!ws.isVirtual && ws.bufferedAmount > 512 * 1024 && !isKey) {
        ws._awaitingKeyframe = true;
        continue;
      }
      try {
        ws.send(framePkt, { binary: true });
      } catch {
        // ignore closing socket
      }
    }
  }

  _writeControl(buf) {
    if (!this.controlSocket || this.controlSocket.destroyed) return false;
    try {
      this.controlSocket.write(buf);
      return true;
    } catch {
      return false;
    }
  }

  sendTouch(phase, pointerId, rx, ry) {
    if (!this.videoWidth || !this.videoHeight) return false;
    const action = phase === "d" ? TOUCH_ACTION_DOWN : phase === "u" ? TOUCH_ACTION_UP : TOUCH_ACTION_MOVE;
    const x = clamp(Math.round(Number(rx || 0) * this.videoWidth), 0, Math.max(0, this.videoWidth - 1));
    const y = clamp(Math.round(Number(ry || 0) * this.videoHeight), 0, Math.max(0, this.videoHeight - 1));
    const pid = BigInt(pointerId ?? 1);
    const pressure = action === TOUCH_ACTION_UP ? 0 : 0xffff;

    const buf = Buffer.allocUnsafe(32);
    buf.writeUInt8(CTRL_INJECT_TOUCH, 0);
    buf.writeUInt8(action, 1);
    buf.writeBigUInt64BE(BigInt.asUintN(64, pid), 2);
    buf.writeInt32BE(x, 10);
    buf.writeInt32BE(y, 14);
    buf.writeUInt16BE(this.videoWidth & 0xffff, 18);
    buf.writeUInt16BE(this.videoHeight & 0xffff, 20);
    buf.writeUInt16BE(pressure, 22);
    buf.writeUInt32BE(0, 24); // action_button
    buf.writeUInt32BE(0, 28); // buttons
    return this._writeControl(buf);
  }

  sendScroll(rx, ry, hscroll, vscroll) {
    if (!this.videoWidth || !this.videoHeight) return false;
    const x = clamp(Math.round(Number(rx || 0.5) * this.videoWidth), 0, Math.max(0, this.videoWidth - 1));
    const y = clamp(Math.round(Number(ry || 0.5) * this.videoHeight), 0, Math.max(0, this.videoHeight - 1));
    // Exact scrcpy 3.3.4 fixed-point i16 scaling: clamp(val / 16, -1, 1) * 32767
    const hFixed = clamp(Math.round(clamp(Number(hscroll || 0) / 16, -1, 1) * 32767), -32768, 32767);
    const vFixed = clamp(Math.round(clamp(Number(vscroll || 0) / 16, -1, 1) * 32767), -32768, 32767);

    const buf = Buffer.allocUnsafe(21);
    buf.writeUInt8(CTRL_INJECT_SCROLL, 0);
    buf.writeInt32BE(x, 1);
    buf.writeInt32BE(y, 5);
    buf.writeUInt16BE(this.videoWidth & 0xffff, 9);
    buf.writeUInt16BE(this.videoHeight & 0xffff, 11);
    buf.writeInt16BE(hFixed, 13);
    buf.writeInt16BE(vFixed, 15);
    buf.writeInt32BE(0, 17); // buttons
    return this._writeControl(buf);
  }

  sendKeycode(action, keycode, metaState = 0, repeat = 0) {
    const code = Number(keycode);
    if (!Number.isFinite(code) || code < 0) return false;
    const act = action === "u" || action === 1 ? KEY_ACTION_UP : KEY_ACTION_DOWN;
    const buf = Buffer.allocUnsafe(14);
    buf.writeUInt8(CTRL_INJECT_KEYCODE, 0);
    buf.writeUInt8(act, 1);
    buf.writeInt32BE(code, 2);
    buf.writeInt32BE(repeat, 6);
    buf.writeInt32BE(metaState, 10);
    return this._writeControl(buf);
  }

  sendKeyPress(keycode, metaState = 0, holdMs = 0) {
    const code = Number(keycode);
    if (!Number.isFinite(code) || code < 0) return false;
    if (!this.sendKeycode("d", code, metaState)) return false;
    if (holdMs && holdMs > 30) {
      setTimeout(() => this.sendKeycode("u", code, metaState), clamp(holdMs, 30, 3000));
    } else {
      this.sendKeycode("u", code, metaState);
    }
    return true;
  }

  sendText(text, { method = "auto" } = {}) {
    const s = String(text ?? "");
    if (!s) return true;
    // Use deterministic clipboard paste for multi-char strings or non-ASCII (immune to Telex/VNI IME)
    // unless method === "keys" is explicitly requested (or single ASCII keystroke in interactive mode).
    const useKeys =
      method === "keys" ||
      (method === "interactive" && /^[\x20-\x7e]$/.test(s));
    if (useKeys && /^[\x20-\x7e]+$/.test(s) && Buffer.byteLength(s, "utf8") <= 280) {
      const payload = Buffer.from(s, "utf8");
      const buf = Buffer.allocUnsafe(5 + payload.length);
      buf.writeUInt8(CTRL_INJECT_TEXT, 0);
      buf.writeUInt32BE(payload.length, 1);
      payload.copy(buf, 5);
      return this._writeControl(buf);
    }
    return this.setClipboard(s, true);
  }

  pasteText(text) {
    return this.setClipboard(String(text ?? ""), true);
  }

  _onControlData(chunk) {
    if (!chunk || chunk.length === 0) return;
    this._ctrlBuf = this._ctrlBuf && this._ctrlBuf.length ? Buffer.concat([this._ctrlBuf, chunk]) : Buffer.from(chunk);
    while (this._ctrlBuf.length > 0) {
      const type = this._ctrlBuf[0];
      if (type === 0) {
        // DEVICE_MSG_TYPE_CLIPBOARD: type(1) + len(4) + utf8(len)
        if (this._ctrlBuf.length < 5) break;
        const len = this._ctrlBuf.readUInt32BE(1);
        if (this._ctrlBuf.length < 5 + len) break;
        this._ctrlBuf = this._ctrlBuf.subarray(5 + len);
      } else if (type === 1) {
        // DEVICE_MSG_TYPE_ACK_CLIPBOARD: type(1) + seq(8)
        if (this._ctrlBuf.length < 9) break;
        const seq = this._ctrlBuf.readBigUInt64BE(1);
        this._ctrlBuf = this._ctrlBuf.subarray(9);
        const waiter = this._clipAcks?.get(seq);
        if (waiter) {
          this._clipAcks.delete(seq);
          clearTimeout(waiter.timer);
          waiter.resolve(true);
        }
      } else if (type === 2) {
        // DEVICE_MSG_TYPE_UHID_OUTPUT: type(1) + id(2) + size(2) + data(size)
        if (this._ctrlBuf.length < 5) break;
        const size = this._ctrlBuf.readUInt16BE(3);
        if (this._ctrlBuf.length < 5 + size) break;
        this._ctrlBuf = this._ctrlBuf.subarray(5 + size);
      } else {
        // Unknown device message; discard buffer safely
        this._ctrlBuf = Buffer.alloc(0);
        break;
      }
    }
  }

  _rejectAllClipAcks(err) {
    if (!this._clipAcks) return;
    for (const w of this._clipAcks.values()) {
      clearTimeout(w.timer);
      w.reject(err);
    }
    this._clipAcks.clear();
  }

  setClipboard(text, paste = false) {
    const payload = Buffer.from(String(text ?? ""), "utf8");
    // Exact scrcpy 3.3.4 layout: type(1) + sequence(8) + paste(1) + len(4) + utf8
    const buf = Buffer.allocUnsafe(14 + payload.length);
    buf.writeUInt8(CTRL_SET_CLIPBOARD, 0);
    buf.writeBigUInt64BE(this.clipSeq++, 1);
    buf.writeUInt8(paste ? 1 : 0, 9);
    buf.writeUInt32BE(payload.length, 10);
    payload.copy(buf, 14);
    return this._writeControl(buf);
  }

  setClipboardAsync(text, paste = false, timeoutMs = 2500) {
    const payload = Buffer.from(String(text ?? ""), "utf8");
    const seq = this.clipSeq++;
    const buf = Buffer.allocUnsafe(14 + payload.length);
    buf.writeUInt8(CTRL_SET_CLIPBOARD, 0);
    buf.writeBigUInt64BE(seq, 1);
    buf.writeUInt8(paste ? 1 : 0, 9);
    buf.writeUInt32BE(payload.length, 10);
    payload.copy(buf, 14);
    if (!this._clipAcks) this._clipAcks = new Map();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._clipAcks?.delete(seq);
        // Resolve after grace timeout if write succeeded (some devices skip ACK on identical clip)
        resolve(true);
      }, timeoutMs);
      this._clipAcks.set(seq, { resolve, reject, timer });
      if (!this._writeControl(buf)) {
        clearTimeout(timer);
        this._clipAcks.delete(seq);
        reject(new Error("scrcpy control socket is not writable"));
      }
    });
  }

  sendSimpleControl(typeByte) {
    const buf = Buffer.allocUnsafe(1);
    buf.writeUInt8(typeByte & 0xff, 0);
    return this._writeControl(buf);
  }

  sendHardwareButton(button, state, holdMs = 0) {
    const b = String(button || "").toLowerCase();
    if (b === "notifications" || b === "notification-shade") {
      return this.sendSimpleControl(CTRL_EXPAND_NOTIFICATIONS);
    }
    if (b === "quick-settings" || b === "settings-panel") {
      return this.sendSimpleControl(CTRL_EXPAND_SETTINGS);
    }
    if (b === "collapse" || b === "collapse-panels") {
      return this.sendSimpleControl(CTRL_COLLAPSE_PANELS);
    }
    if (b === "back" && state === undefined && !holdMs) {
      const down = Buffer.from([CTRL_BACK_OR_SCREEN_ON, KEY_ACTION_DOWN]);
      const up = Buffer.from([CTRL_BACK_OR_SCREEN_ON, KEY_ACTION_UP]);
      return this._writeControl(down) && this._writeControl(up);
    }
    const code = ANDROID_KEYCODES[b];
    if (code === undefined) return false;
    if (state !== undefined) {
      const isDown = state === "down" || state === "d" || state === true || state === 1;
      return this.sendKeycode(isDown ? "d" : "u", code);
    }
    return this.sendKeyPress(code, 0, holdMs);
  }

  stop({ keepRetries = false, closeClients = false, reason = "Stream stopped" } = {}) {
    this.closing = true;
    this._startGen += 1;
    this.startPromise = null;
    if (!keepRetries) this.retryCount = 0;
    if (this.stopTimer) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.firstFrameWatchdog) {
      clearTimeout(this.firstFrameWatchdog);
      this.firstFrameWatchdog = null;
    }
    if (closeClients) {
      for (const ws of [...this.clients]) {
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: "device_stopped", serial: this.serial, reason }));
          }
          ws.close(1000, reason);
        } catch {
          // ignore
        }
      }
      this.clients.clear();
    }
    if (this.videoSocket) {
      try {
        this.videoSocket.destroy();
      } catch {
        // ignore
      }
      this.videoSocket = null;
    }
    if (this.controlSocket) {
      try {
        this.controlSocket.destroy();
      } catch {
        // ignore
      }
      this.controlSocket = null;
    }
    if (this.proc) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.proc = null;
    }
    if (this.localPort) {
      const p = this.localPort;
      this.localPort = null;
      this.manager.adb(this.serial, ["forward", "--remove", `tcp:${p}`], { timeout: 3000 }).catch(() => {});
    }
    this.lastConfigPacket = null;
    this.lastKeyframePacket = null;
    this._vbuf = Buffer.alloc(0);
  }
}

// =============================================================================
// Lightweight Video-less Scrcpy Control Session (IME-safe Clipboard Paste)
// Used when no live video stream is open for a serial so MCP `type_text` &
// `setClipboard` stay 100% immune to Telex/VNI IMEs on physical devices.
// =============================================================================
class ScrcpyControlSession {
  constructor(manager, serial) {
    this.manager = manager;
    this.serial = serial;
    this.proc = null;
    this.socket = null;
    this.localPort = null;
    this.clipSeq = 1n;
    this._buf = Buffer.alloc(0);
    this._acks = new Map();
    this._starting = null;
    this._idleTimer = null;
    this.closed = false;
  }

  _touchIdle() {
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => {
      this.stop();
    }, 45_000);
    if (this._idleTimer.unref) this._idleTimer.unref();
  }

  async ensureConnected() {
    if (this.socket && !this.socket.destroyed && this.socket.writable) {
      this._touchIdle();
      return;
    }
    if (this._starting) return this._starting;
    this._starting = this._connect().finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  async _connect() {
    this.closed = false;
    const serverPath = await this.manager.findScrcpyServer();
    if (!serverPath) {
      throw new Error("scrcpy-server not found");
    }
    // Reuse push check
    try {
      const localStat = await fs.stat(serverPath);
      const { stdout } = await this.manager.adb(
        this.serial,
        ["shell", `stat -c %s ${SCRCPY_REMOTE_PATH} 2>/dev/null || wc -c < ${SCRCPY_REMOTE_PATH} 2>/dev/null || echo 0`],
        { timeout: 5000 }
      );
      if (Number(stdout.trim()) !== localStat.size) {
        await this.manager.adb(this.serial, ["push", serverPath, SCRCPY_REMOTE_PATH], { timeout: 15_000 });
      }
    } catch {
      await this.manager.adb(this.serial, ["push", serverPath, SCRCPY_REMOTE_PATH], { timeout: 15_000 });
    }

    const scid = (crypto.randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, "0");
    const port = await getFreePort();
    this.localPort = port;

    await this.manager.adb(this.serial, ["forward", `tcp:${port}`, `localabstract:scrcpy_${scid}`], {
      timeout: 5000,
    });

    const adbBin = await this.manager.resolveAdb();
    const serverArgs = [
      "-s",
      this.serial,
      "shell",
      `CLASSPATH=${SCRCPY_REMOTE_PATH}`,
      "app_process",
      "/",
      "com.genymobile.scrcpy.Server",
      SCRCPY_VERSION,
      `scid=${scid}`,
      "log_level=warn",
      "tunnel_forward=true",
      "video=false",
      "audio=false",
      "control=true",
      "send_dummy_byte=true",
      "send_device_meta=false",
      "send_codec_meta=false",
      "send_frame_meta=false",
      "stay_awake=false",
      "cleanup=false",
    ];

    const proc = spawn(adbBin, serverArgs, { env: EXEC_ENV, stdio: ["ignore", "pipe", "pipe"] });
    this.proc = proc;
    let stderrBuf = "";
    proc.stderr.on("data", (d) => {
      stderrBuf = (stderrBuf + d.toString("utf8")).slice(-800);
    });
    proc.stdout.on("data", (d) => {
      stderrBuf = (stderrBuf + d.toString("utf8")).slice(-800);
    });
    proc.on("error", () => {
      if (this.proc === proc) this.proc = null;
    });
    proc.on("close", () => {
      if (this.proc === proc) this.proc = null;
    });

    // Retry connecting and wait for 0x00 dummy byte confirming control channel ready
    const deadline = Date.now() + 6000;
    let sock = null;
    while (Date.now() < deadline && !this.closed && proc.exitCode === null) {
      try {
        sock = await new Promise((resolve, reject) => {
          const s = net.createConnection({ host: "127.0.0.1", port });
          let settled = false;
          const t = setTimeout(() => {
            if (settled) return;
            settled = true;
            s.destroy();
            reject(new Error("connect timeout"));
          }, 1200);
          s.once("error", (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(t);
            s.destroy();
            reject(err);
          });
          s.once("data", (chunk) => {
            if (settled) return;
            settled = true;
            clearTimeout(t);
            if (chunk.length > 1) {
              this._buf = Buffer.from(chunk.subarray(1));
            }
            resolve(s);
          });
          s.once("close", () => {
            if (settled) return;
            settled = true;
            clearTimeout(t);
            reject(new Error("closed before dummy byte"));
          });
        });
        break;
      } catch {
        await sleep(90);
      }
    }

    if (!sock) {
      this.stop();
      throw new Error(stderrBuf.trim() || "scrcpy control-only session failed to connect");
    }

    sock.setNoDelay(true);
    sock.on("error", () => {});
    sock.on("data", (chunk) => this._onData(chunk));
    sock.on("close", () => {
      if (this.socket === sock) this.socket = null;
      for (const w of this._acks.values()) {
        clearTimeout(w.timer);
        w.reject(new Error("scrcpy control socket closed"));
      }
      this._acks.clear();
    });
    this.socket = sock;
    this._touchIdle();
    if (this._buf.length > 0) this._drainBuf();
  }

  _onData(chunk) {
    if (!chunk || chunk.length === 0) return;
    this._buf = this._buf.length ? Buffer.concat([this._buf, chunk]) : Buffer.from(chunk);
    this._drainBuf();
  }

  _drainBuf() {
    while (this._buf.length > 0) {
      const type = this._buf[0];
      if (type === 0) {
        if (this._buf.length < 5) break;
        const len = this._buf.readUInt32BE(1);
        if (this._buf.length < 5 + len) break;
        this._buf = this._buf.subarray(5 + len);
      } else if (type === 1) {
        if (this._buf.length < 9) break;
        const seq = this._buf.readBigUInt64BE(1);
        this._buf = this._buf.subarray(9);
        const w = this._acks.get(seq);
        if (w) {
          this._acks.delete(seq);
          clearTimeout(w.timer);
          w.resolve(true);
        }
      } else if (type === 2) {
        if (this._buf.length < 5) break;
        const size = this._buf.readUInt16BE(3);
        if (this._buf.length < 5 + size) break;
        this._buf = this._buf.subarray(5 + size);
      } else {
        this._buf = Buffer.alloc(0);
        break;
      }
    }
  }

  async setClipboard(text, paste = false, timeoutMs = 2500) {
    await this.ensureConnected();
    this._touchIdle();
    const payload = Buffer.from(String(text ?? ""), "utf8");
    const seq = this.clipSeq++;
    const buf = Buffer.allocUnsafe(14 + payload.length);
    buf.writeUInt8(CTRL_SET_CLIPBOARD, 0);
    buf.writeBigUInt64BE(seq, 1);
    buf.writeUInt8(paste ? 1 : 0, 9);
    buf.writeUInt32BE(payload.length, 10);
    payload.copy(buf, 14);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._acks.delete(seq);
        resolve(true);
      }, timeoutMs);
      this._acks.set(seq, { resolve, reject, timer });
      try {
        this.socket.write(buf);
      } catch (err) {
        clearTimeout(timer);
        this._acks.delete(seq);
        reject(err);
      }
    });
  }

  stop() {
    this.closed = true;
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    for (const w of this._acks.values()) {
      clearTimeout(w.timer);
      w.reject(new Error("scrcpy control session stopped"));
    }
    this._acks.clear();
    if (this.socket) {
      try { this.socket.destroy(); } catch {}
      this.socket = null;
    }
    if (this.proc) {
      try { this.proc.kill("SIGTERM"); } catch {}
      this.proc = null;
    }
    if (this.localPort) {
      const p = this.localPort;
      this.localPort = null;
      this.manager.adb(this.serial, ["forward", "--remove", `tcp:${p}`], { timeout: 2500 }).catch(() => {});
    }
    this._buf = Buffer.alloc(0);
  }
}

// =============================================================================
// Localhost WebSocket Server (127.0.0.1 — Video Streams + Multi-Instance Event Bus)
// =============================================================================
export class AndroidStreamServer {
  constructor(manager) {
    this.manager = manager;
    this.httpServer = null;
    this.wss = null;
    this.port = null;
    this.virtualMode = false;
    this.streams = new Map(); // serial -> ScrcpyH264Stream
    this.controlSessions = new Map(); // serial -> ScrcpyControlSession
    this.eventClients = new Set(); // WS clients subscribed to ?channel=events
    this._watcherTimer = null;
    this._lastAdbSig = null;
    this._watching = false;
  }

  async setClipboard(serial, text, paste = false) {
    const active = this.streams.get(serial);
    if (active && active.controlSocket && !active.controlSocket.destroyed && active.controlSocket.writable) {
      await active.setClipboardAsync(text, paste);
      return { ok: true, method: paste ? "scrcpy-stream-paste" : "scrcpy-stream-clipboard" };
    }
    let session = this.controlSessions.get(serial);
    if (!session) {
      session = new ScrcpyControlSession(this.manager, serial);
      this.controlSessions.set(serial, session);
    }
    try {
      await session.setClipboard(text, paste);
      return { ok: true, method: paste ? "scrcpy-control-paste" : "scrcpy-control-clipboard" };
    } catch (err) {
      session.stop();
      if (this.controlSessions.get(serial) === session) {
        this.controlSessions.delete(serial);
      }
      throw err;
    }
  }

  enableVirtualMode() {
    this.virtualMode = true;
    return this.getConnectionInfo();
  }

  getConnectionInfo() {
    if (this.virtualMode) {
      return {
        port: 0,
        wsOrigin: "orca://stream",
        virtual: true,
      };
    }
    if (!this.port) return null;
    return {
      port: this.port,
      wsOrigin: `ws://127.0.0.1:${this.port}`,
    };
  }

  broadcastEvent(evt) {
    const payload = JSON.stringify({ ...evt, ts: Date.now() });
    for (const ws of this.eventClients) {
      if (ws.readyState === 1) {
        try {
          ws.send(payload);
        } catch {
          // ignore
        }
      }
    }
  }

  _updateWatcher() {
    const activeCount = this.eventClients.size + this.streams.size;
    if (activeCount > 0 && !this._watcherTimer) {
      this._watcherTimer = setInterval(() => this._pollAdbSignature(), 2500);
      if (this._watcherTimer.unref) this._watcherTimer.unref();
      this._pollAdbSignature();
    } else if (activeCount === 0 && this._watcherTimer) {
      clearInterval(this._watcherTimer);
      this._watcherTimer = null;
      this._lastAdbSig = null;
    }
  }

  async _pollAdbSignature() {
    if (this._watching) return;
    this._watching = true;
    try {
      const { stdout } = await this.manager.adb(null, ["devices"], { timeout: 2500 });
      const rows = [];
      const onlineSerials = new Set();
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.trim().match(/^(\S+)\s+(device|offline|unauthorized)$/);
        if (!m) continue;
        rows.push(`${m[1]}:${m[2]}`);
        if (m[2] === "device") onlineSerials.add(m[1]);
      }
      rows.sort();
      const sig = rows.join(",");
      if (this._lastAdbSig !== null && sig !== this._lastAdbSig) {
        this._lastAdbSig = sig;
        // Cleanly close any active streams whose serial disappeared or went offline
        for (const serial of [...this.streams.keys()]) {
          if (!onlineSerials.has(serial)) {
            this.stopForSerial(serial, { notify: false, reason: "Device stopped" });
          }
        }
        this.broadcastEvent({ type: "state_changed", reason: "device_list_changed" });
      } else {
        this._lastAdbSig = sig;
      }
    } catch {
      // ignore transient adb hiccups
    } finally {
      this._watching = false;
    }
  }

  async _listenPreferredPort() {
    const candidates = [];
    for (let p = 47821; p <= 47839; p++) candidates.push(p);
    candidates.push(0);

    for (const candidate of candidates) {
      try {
        await new Promise((resolve, reject) => {
          const onErr = (err) => {
            this.httpServer.off("listening", onListen);
            reject(err);
          };
          const onListen = () => {
            this.httpServer.off("error", onErr);
            resolve();
          };
          this.httpServer.once("error", onErr);
          this.httpServer.once("listening", onListen);
          this.httpServer.listen(candidate, "127.0.0.1");
        });
        this.port = this.httpServer.address().port;
        return this.port;
      } catch (err) {
        if (err?.code !== "EADDRINUSE" || candidate === 0) throw err;
      }
    }
    throw new Error("Unable to bind Android stream WebSocket server port");
  }

  async ensureRunning() {
    if (this.port) return this.port;

    this.httpServer = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "antigravity-android-emulator-stream" }));
    });

    // Bind the HTTP port BEFORE attaching WebSocketServer so EADDRINUSE retries on
    // 47821..47839 do not trigger an unhandled 'error' event on `this.wss`.
    await this._listenPreferredPort();
    this.httpServer.on("error", () => {
      // Keep server process alive on transient socket/server errors
    });

    this.wss = new WebSocketServer({ server: this.httpServer, perMessageDeflate: false });
    this.wss.on("error", () => {
      // Handled via httpServer lifecycle; prevent uncaught error event crashes
    });

    this.wss.on("connection", async (ws, req) => {
      // Always attach error listener immediately before any await so abrupt client resets never crash Node
      ws.on("error", () => {});
      try {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        const params = Object.fromEntries(url.searchParams.entries());
        await this.attachClient(ws, params);
      } catch (err) {
        try { ws.close(1011, err.message); } catch {}
      }
    });

    const cleanup = () => this.dispose();
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
    process.once("exit", cleanup);

    return this.port;
  }

  async attachClient(ws, params = {}) {
    try {
      const channel = params.channel || null;

      // Multi-instance Event Sync Channel (?channel=events)
      if (channel === "events") {
        this.eventClients.add(ws);
        this._updateWatcher();
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: "events_ready", ts: Date.now() }));
        }
        ws.on("close", () => {
          this.eventClients.delete(ws);
          this._updateWatcher();
        });
        ws.on("error", () => {
          this.eventClients.delete(ws);
          this._updateWatcher();
        });
        return;
      }

      const serial = params.serial || null;
      const fps = clamp(Number(params.fps) || 60, 15, 120);
      const maxSize = clamp(Number(params.maxSize) || 1600, 480, 1920);
      if (!serial) {
        ws.close(1008, "Missing serial");
        return;
      }

      // Reject connections immediately if device is shutting down or already offline
      if (this.manager.stoppingSerials?.has(serial)) {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: "device_stopped", serial, reason: "AVD stopping" }));
        }
        ws.close(1000, "AVD stopping");
        return;
      }
      const stateRes = await this.manager.adb(serial, ["get-state"], { timeout: 2500 }).catch(() => null);
      if (!stateRes || stateRes.stdout.trim() !== "device") {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: "device_stopped", serial, reason: "Device offline" }));
        }
        ws.close(1000, "Device offline");
        return;
      }

      const display = await this.manager.getDisplayInfo(serial).catch(() => null);
      let stream = this.streams.get(serial);
      if (!stream) {
        stream = new ScrcpyH264Stream(serial, this.manager, {
          fps,
          maxSize,
          virtualMode: this.virtualMode,
        });
        stream.onDeviceOffline = (offSerial) => {
          this.stopForSerial(offSerial, { notify: true, reason: "Device went offline" });
        };
        this.streams.set(serial, stream);
      } else if (fps !== stream.fps) {
        stream.setFps(fps);
      }

      if (ws.readyState === 1) {
        ws.send(
          JSON.stringify({
            type: "meta",
            serial,
            display,
            videoWidth: stream.videoWidth,
            videoHeight: stream.videoHeight,
            fps: stream.fps,
            maxSize: stream.maxSize,
          })
        );
      }

      ws._downPointers = new Set();
      stream.addClient(ws);
      this._updateWatcher();

      ws.on("message", async (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }

        if (msg.type === "touch") {
          const pid = msg.pointerId ?? 1;
          if (msg.phase === "u") ws._downPointers.delete(pid);
          else ws._downPointers.add(pid);
          stream.sendTouch(msg.phase, pid, msg.rx, msg.ry);
          return;
        }
        if (msg.type === "touch2") {
          if (msg.phase === "u") {
            ws._downPointers.delete(1);
            ws._downPointers.delete(2);
          } else {
            ws._downPointers.add(1);
            ws._downPointers.add(2);
          }
          stream.sendTouch(msg.phase, 1, msg.rx1, msg.ry1);
          stream.sendTouch(msg.phase, 2, msg.rx2, msg.ry2);
          return;
        }
        if (msg.type === "scroll") {
          stream.sendScroll(msg.rx, msg.ry, msg.hscroll, msg.vscroll);
          return;
        }
        if (msg.type === "key") {
          if (msg.phase) {
            stream.sendKeycode(msg.phase, msg.keycode, msg.metaState || 0);
          } else {
            stream.sendKeyPress(msg.keycode, msg.metaState || 0);
          }
          return;
        }
        if (msg.type === "text") {
          if (!stream.sendText(msg.text, { method: "interactive" })) {
            this.manager.typeText(serial, { text: msg.text }).catch(() => {});
          }
          return;
        }
        if (msg.type === "button") {
          const b = String(msg.button || "").toLowerCase();
          if (
            b === "notifications" ||
            b === "notification-shade" ||
            b === "toggle-notifications" ||
            b === "quick-settings" ||
            b === "settings-panel" ||
            b === "toggle-quick-settings"
          ) {
            const quickSettings = b === "quick-settings" || b === "settings-panel" || b === "toggle-quick-settings";
            this.manager.toggleNotificationShade(serial, { quickSettings, stream }).catch(() => {});
            return;
          }
          const ok = stream.sendHardwareButton(msg.button, msg.state, msg.holdMs || 0);
          if (!ok) {
            this.manager.pressButton(serial, { button: msg.button, longPress: (msg.holdMs || 0) >= 500 }).catch(() => {});
          }
          return;
        }
        if (msg.type === "setFps") {
          stream.setFps(msg.fps);
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({ type: "meta", serial, fps: stream.fps, maxSize: stream.maxSize }));
          }
          return;
        }
        if (msg.type === "setMaxSize") {
          stream.setMaxSize(msg.maxSize);
          return;
        }
        if (msg.type === "restart") {
          stream.restart();
          return;
        }
        if (msg.type === "interact") {
          try {
            const result = await this.handleInteract(serial, msg, stream);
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
        // Release any held touch contacts on disconnect
        for (const pid of ws._downPointers || []) {
          stream.sendTouch("u", pid, 0.5, 0.5);
        }
        ws._downPointers?.clear();
        stream.removeClient(ws);
        this._updateWatcher();
      };
      ws.on("close", releaseClient);
      ws.on("error", releaseClient);
    } catch (err) {
      try { ws.close(1011, err.message); } catch {}
    }
  }

  async handleInteract(serial, msg, stream = null) {
    switch (msg.action) {
      case "tap":
        return this.manager.tap(serial, { x: msg.x, y: msg.y, count: msg.count, hold: msg.hold });
      case "swipe":
        return this.manager.swipe(serial, {
          gesture: msg.gesture,
          startX: msg.startX,
          startY: msg.startY,
          endX: msg.endX,
          endY: msg.endY,
          duration: msg.duration ?? 0.25,
        });
      case "type": {
        const text = String(msg.text ?? "");
        if (!text) return { ok: true };
        if (stream && stream.sendText(text)) {
          return { ok: true, nativeScrcpy: true };
        }
        return this.manager.typeText(serial, { text });
      }
      case "key": {
        const code =
          msg.keycode !== undefined
            ? Number(msg.keycode)
            : ANDROID_KEYCODES[String(msg.key || "").toLowerCase()];
        if (stream && Number.isFinite(code) && stream.sendKeyPress(code, msg.metaState || 0)) {
          return { ok: true, nativeScrcpy: true };
        }
        return this.manager.typeText(serial, { key: msg.key, keycode: msg.keycode });
      }
      case "button": {
        const b = String(msg.button || "").toLowerCase();
        if (
          b === "notifications" ||
          b === "notification-shade" ||
          b === "toggle-notifications" ||
          b === "quick-settings" ||
          b === "settings-panel" ||
          b === "toggle-quick-settings"
        ) {
          const quickSettings = b === "quick-settings" || b === "settings-panel" || b === "toggle-quick-settings";
          return this.manager.toggleNotificationShade(serial, { quickSettings, stream });
        }
        if (stream && stream.sendHardwareButton(msg.button, msg.state, msg.holdMs || 0)) {
          return { ok: true, button: msg.button, nativeScrcpy: true };
        }
        return this.manager.pressButton(serial, { button: msg.button, longPress: Boolean(msg.longPress) });
      }
      case "rotate": {
        const res = await this.manager.rotate(serial, msg.direction || "left");
        if (stream && res?.display) {
          stream.broadcastJson({
            type: "meta",
            serial,
            display: res.display,
            videoWidth: stream.videoWidth,
            videoHeight: stream.videoHeight,
            fps: stream.fps,
          });
        }
        return res;
      }
      default:
        throw new Error(`Unsupported WS interact action: ${msg.action}`);
    }
  }

  stopForSerial(serial, { notify = true, reason = "Device stopped" } = {}) {
    const s = this.streams.get(serial);
    if (s) {
      this.streams.delete(serial);
      s.stop({ closeClients: true, reason });
    }
    const ctrl = this.controlSessions.get(serial);
    if (ctrl) {
      this.controlSessions.delete(serial);
      ctrl.stop();
    }
    if (notify) {
      this.broadcastEvent({ type: "device_stopped", serial, reason });
      this.broadcastEvent({ type: "state_changed", reason: "device_stopped", serial });
    }
    this._updateWatcher();
  }

  dispose() {
    if (this._watcherTimer) {
      clearInterval(this._watcherTimer);
      this._watcherTimer = null;
    }
    for (const s of this.streams.values()) s.stop({ closeClients: true, reason: "Server shutting down" });
    this.streams.clear();
    for (const c of this.controlSessions.values()) c.stop();
    this.controlSessions.clear();
    for (const ws of this.eventClients) {
      try {
        ws.close(1001, "Server shutting down");
      } catch {
        // ignore
      }
    }
    this.eventClients.clear();
    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // ignore
      }
    }
    if (this.httpServer) {
      try {
        this.httpServer.close();
      } catch {
        // ignore
      }
    }
  }
}
