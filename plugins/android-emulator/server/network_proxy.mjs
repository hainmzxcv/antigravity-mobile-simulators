import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import zlib from "node:zlib";

const execFileAsync = promisify(execFile);

const CA_DIR = path.join(os.homedir(), ".gemini", "antigravity-mobile-ca");
const CA_KEY_PATH = path.join(CA_DIR, "agy-mitm-ca.key");
const CA_PEM_PATH = path.join(CA_DIR, "agy-mitm-ca.pem");
const CA_CRT_PATH = path.join(CA_DIR, "agy-mitm-ca.crt");
const LEAF_KEY_PATH = path.join(CA_DIR, "agy-mitm-leaf.key");
const FOCUS_CONFIG_PATH = path.join(CA_DIR, "network-focus.json");

// Third-party social, OEM, and DoH hosts that enforce strict SSL pinning or H2-only ALPN
// and should silently passthrough in Discover ("all") mode so user apps never break.
const COMMON_SILENT_PASSTHROUGH = [
  "*.facebook.com",
  "*.fbcdn.net",
  "*.fbsbx.com",
  "*.instagram.com",
  "*.cdninstagram.com",
  "*.whatsapp.net",
  "*.whatsapp.com",
  "*.tiktokv.com",
  "*.tiktokcdn.com",
  "*.zalo.me",
  "*.zaloapp.com",
  "*.xiaomi.com",
  "*.miui.com",
  "*.mi.com",
  "dns.google.com",
  "dns.google",
  "mozilla.cloudflare-dns.com",
  "cloudflare-dns.com",
];

const MAX_ENTRIES = 500;
const MAX_REQ_CAPTURE_BYTES = 256 * 1024;
const MAX_RES_CAPTURE_BYTES = 512 * 1024;

const EXEC_ENV = {
  ...process.env,
  PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
};

const TEXT_MIME_RE =
  /^(text\/|application\/(json|javascript|ecmascript|xml|xhtml\+xml|x-www-form-urlencoded|graphql|soap\+xml|ld\+json|problem\+json|vnd\.api\+json))|\+json\b|\+xml\b/i;

function isTextContentType(contentType) {
  if (!contentType) return true;
  const base = String(contentType).split(";")[0].trim();
  return TEXT_MIME_RE.test(base);
}

function decodeBodyBuffer(buf, contentEncoding, contentType) {
  if (!buf || buf.length === 0) return { text: "", isBinary: false };
  let raw = buf;
  const enc = String(contentEncoding || "").toLowerCase().trim();
  try {
    if (enc === "gzip" || enc === "x-gzip") {
      raw = zlib.gunzipSync(buf);
    } else if (enc === "deflate") {
      try {
        raw = zlib.inflateSync(buf);
      } catch {
        raw = zlib.inflateRawSync(buf);
      }
    } else if (enc === "br") {
      raw = zlib.brotliDecompressSync(buf);
    }
  } catch {
    // Keep original buffer if partial/truncated compressed payload
    raw = buf;
  }

  if (!isTextContentType(contentType)) {
    return {
      text: `[Binary ${contentType || "data"} · ${buf.length} bytes]`,
      isBinary: true,
    };
  }

  // Heuristic check for binary bytes (NUL bytes in first 1KB)
  const sampleLen = Math.min(raw.length, 1024);
  for (let i = 0; i < sampleLen; i++) {
    if (raw[i] === 0) {
      return {
        text: `[Binary payload · ${raw.length} bytes]`,
        isBinary: true,
      };
    }
  }

  return { text: raw.toString("utf8"), isBinary: false };
}

function formatTimeStamp(ms) {
  const d = new Date(ms);
  const p = (n, l = 2) => String(n).padStart(l, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function sanitizeHost(host) {
  return String(host || "")
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
}

export function normalizeDomainPattern(raw) {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^https?:\/\//i, "").replace(/^wss?:\/\//i, "");
  const slashIdx = s.indexOf("/");
  if (slashIdx >= 0) s = s.slice(0, slashIdx);
  // Strip trailing :port (unless IPv6 bracketed)
  if (!s.startsWith("[")) {
    const colonIdx = s.lastIndexOf(":");
    if (colonIdx > 0 && /^\d+$/.test(s.slice(colonIdx + 1))) {
      s = s.slice(0, colonIdx);
    }
  }
  s = s.replace(/^\[|\]$/g, "").replace(/^\.+/, "");
  if (s.startsWith("*.") && s.length <= 2) return "";
  return s;
}

export function suggestFocusPattern(host) {
  const h = sanitizeHost(host);
  if (!h) return "";
  if (net.isIP(h) !== 0 || h === "localhost") return h;
  const parts = h.split(".").filter(Boolean);
  if (parts.length <= 2) return h;
  // Common 2-label ccSLDs like .com.vn, .co.uk, .com.au
  const last2 = parts.slice(-2).join(".");
  if (/^(com|net|org|edu|gov|co)\.[a-z]{2}$/i.test(last2) && parts.length >= 4) {
    return `*.${parts.slice(-3).join(".")}`;
  }
  return `*.${parts.slice(-2).join(".")}`;
}

export function hostMatchesPattern(host, pattern) {
  const h = sanitizeHost(host);
  const p = normalizeDomainPattern(pattern);
  if (!h || !p) return false;
  if (p.startsWith("*.")) {
    const suffix = p.slice(2);
    return h === suffix || h.endsWith("." + suffix);
  }
  if (p.includes("*")) {
    const reSrc = "^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$";
    try {
      return new RegExp(reSrc, "i").test(h);
    } catch {
      return false;
    }
  }
  return h === p;
}

export function buildCurlCommand(entry) {
  if (!entry || entry.method === "CONNECT") return "";
  const esc = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const parts = ["curl", "-X", entry.method || "GET", esc(entry.url)];
  const skipHeaders = new Set(["host", "content-length", "connection", "proxy-connection", "accept-encoding"]);
  for (const [k, v] of Object.entries(entry.reqHeaders || {})) {
    if (skipHeaders.has(k.toLowerCase())) continue;
    if (Array.isArray(v)) {
      for (const item of v) parts.push("-H", esc(`${k}: ${item}`));
    } else if (v !== undefined) {
      parts.push("-H", esc(`${k}: ${v}`));
    }
  }
  if (entry.reqBody && !entry.reqBinary) {
    parts.push("--data-raw", esc(entry.reqBody));
  }
  return parts.join(" \\\n  ");
}

async function runOpenssl(args) {
  const { stdout } = await execFileAsync("openssl", args, { env: EXEC_ENV, timeout: 15_000 });
  return stdout;
}

export class CaManager {
  constructor() {
    this.readyPromise = null;
    this.caCertPem = null;
    this.leafKeyPem = null;
    this.hostCertCache = new Map();
    this.pendingHostCerts = new Map();
  }

  getPaths() {
    return {
      caDir: CA_DIR,
      caKeyPath: CA_KEY_PATH,
      caPemPath: CA_PEM_PATH,
      caCrtPath: CA_CRT_PATH,
    };
  }

  async ensureCA() {
    if (this.caCertPem && this.leafKeyPem && fs.existsSync(CA_PEM_PATH) && fs.existsSync(CA_KEY_PATH)) {
      return this.getPaths();
    }
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this._initCA().finally(() => {
      this.readyPromise = null;
    });
    return this.readyPromise;
  }

  async _initCA() {
    await fsp.mkdir(CA_DIR, { recursive: true, mode: 0o700 });

    const hasCA = fs.existsSync(CA_KEY_PATH) && fs.existsSync(CA_PEM_PATH);
    if (!hasCA) {
      const extPath = path.join(os.tmpdir(), `agy-ca-ext-${process.pid}-${Date.now()}.cnf`);
      const caConfig = [
        "[req]",
        "distinguished_name = dn",
        "x509_extensions = v3_ca",
        "prompt = no",
        "[dn]",
        "CN = Antigravity Mobile Proxy CA",
        "O = Antigravity Mobile Simulators",
        "[v3_ca]",
        "subjectKeyIdentifier = hash",
        "authorityKeyIdentifier = keyid:always,issuer",
        "basicConstraints = critical, CA:true",
        "keyUsage = critical, digitalSignature, cRLSign, keyCertSign",
      ].join("\n");

      await fsp.writeFile(extPath, caConfig, "utf8");
      try {
        await runOpenssl(["genrsa", "-out", CA_KEY_PATH, "2048"]);
        await fsp.chmod(CA_KEY_PATH, 0o600);
        await runOpenssl([
          "req",
          "-x509",
          "-new",
          "-nodes",
          "-key",
          CA_KEY_PATH,
          "-sha256",
          "-days",
          "3650",
          "-out",
          CA_PEM_PATH,
          "-config",
          extPath,
          "-extensions",
          "v3_ca",
        ]);
      } finally {
        await fsp.unlink(extPath).catch(() => {});
      }
    }

    // Keep .crt mirror for Android Certificate Installer
    await fsp.copyFile(CA_PEM_PATH, CA_CRT_PATH);

    // Shared leaf private key for ultra-fast (~8ms) per-domain certificate signing
    if (!fs.existsSync(LEAF_KEY_PATH)) {
      await runOpenssl(["genrsa", "-out", LEAF_KEY_PATH, "2048"]);
      await fsp.chmod(LEAF_KEY_PATH, 0o600);
    }

    this.caCertPem = await fsp.readFile(CA_PEM_PATH, "utf8");
    this.leafKeyPem = await fsp.readFile(LEAF_KEY_PATH, "utf8");
    return this.getPaths();
  }

  async getCertificateForHost(rawHost) {
    const host = sanitizeHost(rawHost);
    const cached = this.hostCertCache.get(host);
    if (cached) return cached;
    if (this.pendingHostCerts.has(host)) return this.pendingHostCerts.get(host);

    const p = this._signHostCert(host)
      .then((pair) => {
        if (this.hostCertCache.size > 300) {
          const oldestKey = this.hostCertCache.keys().next().value;
          if (oldestKey) this.hostCertCache.delete(oldestKey);
        }
        this.hostCertCache.set(host, pair);
        return pair;
      })
      .finally(() => {
        this.pendingHostCerts.delete(host);
      });

    this.pendingHostCerts.set(host, p);
    return p;
  }

  async _signHostCert(host) {
    await this.ensureCA();
    const id = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const csrPath = path.join(os.tmpdir(), `agy-csr-${id}.pem`);
    const extPath = path.join(os.tmpdir(), `agy-ext-${id}.cnf`);
    const certPath = path.join(os.tmpdir(), `agy-cert-${id}.pem`);

    const isIp = net.isIP(host) !== 0;
    const sanLine = isIp ? `IP:${host}` : `DNS:${host}`;
    const cnValue = host.length > 60 ? host.slice(0, 60) : host;

    const extContent = [
      "authorityKeyIdentifier=keyid,issuer",
      "basicConstraints=CA:FALSE",
      "keyUsage=digitalSignature,keyEncipherment",
      "extendedKeyUsage=serverAuth",
      `subjectAltName=${sanLine}`,
    ].join("\n");

    await fsp.writeFile(extPath, extContent, "utf8");
    try {
      await runOpenssl([
        "req",
        "-new",
        "-key",
        LEAF_KEY_PATH,
        "-subj",
        `/CN=${cnValue}`,
        "-out",
        csrPath,
      ]);
      // Valid 365 days (satisfies Apple iOS 13+ <=398-day TLS leaf cert policy)
      const serialHex = "0x" + crypto.randomBytes(8).toString("hex");
      await runOpenssl([
        "x509",
        "-req",
        "-in",
        csrPath,
        "-CA",
        CA_PEM_PATH,
        "-CAkey",
        CA_KEY_PATH,
        "-set_serial",
        serialHex,
        "-out",
        certPath,
        "-days",
        "365",
        "-sha256",
        "-extfile",
        extPath,
      ]);
      const cert = await fsp.readFile(certPath, "utf8");
      return { key: this.leafKeyPem, cert: `${cert}\n${this.caCertPem}` };
    } finally {
      await Promise.all([
        fsp.unlink(csrPath).catch(() => {}),
        fsp.unlink(extPath).catch(() => {}),
        fsp.unlink(certPath).catch(() => {}),
      ]);
    }
  }
}

export class NetworkProxyServer {
  constructor({ defaultPassthroughHosts = [], noiseHostRegex = null } = {}) {
    this.ca = new CaManager();
    this.server = null;
    this.mitmServer = null;
    this.port = null;
    this.running = false;
    this.mitmEnabled = true;
    this.defaultPassthroughHosts = new Set(
      [...COMMON_SILENT_PASSTHROUGH, ...defaultPassthroughHosts].map(normalizeDomainPattern).filter(Boolean)
    );
    this.manualPassthroughHosts = new Set();
    this.focusDomains = [];
    this.captureMode = "all"; // "all" (Discover) | "focus" (Allowlist: only focusDomains MITM'd & recorded)
    this.silencedCount = 0;
    this.noiseHostRegex = noiseHostRegex;
    this.entries = [];
    this.entryById = new Map();
    this.nextId = 1;
    this.activeSockets = new Set();
    this._loadFocusConfigSync();
  }

  _loadFocusConfigSync() {
    try {
      if (!fs.existsSync(FOCUS_CONFIG_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(FOCUS_CONFIG_PATH, "utf8"));
      if (Array.isArray(raw?.focusDomains)) {
        this.focusDomains = Array.from(
          new Set(raw.focusDomains.map(normalizeDomainPattern).filter(Boolean))
        ).slice(0, 60);
      }
      if (raw?.captureMode === "focus" && this.focusDomains.length > 0) {
        this.captureMode = "focus";
      } else if (raw?.captureMode === "all") {
        this.captureMode = "all";
      }
    } catch {
      // ignore corrupted config
    }
  }

  _saveFocusConfigSync() {
    try {
      fs.mkdirSync(CA_DIR, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        FOCUS_CONFIG_PATH,
        JSON.stringify(
          {
            captureMode: this.captureMode,
            focusDomains: this.focusDomains,
            updatedAt: Date.now(),
          },
          null,
          2
        ),
        "utf8"
      );
    } catch {
      // ignore
    }
  }

  isFocusedHost(host) {
    if (!this.focusDomains.length) return false;
    const h = sanitizeHost(host);
    for (const pat of this.focusDomains) {
      if (hostMatchesPattern(h, pat)) return true;
    }
    return false;
  }

  setCaptureMode(mode) {
    const next = mode === "focus" ? "focus" : "all";
    this.captureMode = next;
    this._saveFocusConfigSync();
    return this.captureMode;
  }

  setFocusDomains(domains = [], { mode } = {}) {
    const list = Array.isArray(domains)
      ? domains
      : String(domains || "")
          .split(/[,\s;]+/)
          .filter(Boolean);
    this.focusDomains = Array.from(new Set(list.map(normalizeDomainPattern).filter(Boolean))).slice(0, 60);
    if (mode === "focus" || mode === "all") {
      this.captureMode = mode;
    } else if (this.focusDomains.length === 0 && this.captureMode === "focus") {
      this.captureMode = "all";
    }
    this._saveFocusConfigSync();
    return { captureMode: this.captureMode, focusDomains: [...this.focusDomains] };
  }

  addFocusDomain(pattern, { switchToFocus = true } = {}) {
    const clean = normalizeDomainPattern(pattern);
    if (!clean) return { captureMode: this.captureMode, focusDomains: [...this.focusDomains] };
    if (!this.focusDomains.includes(clean)) {
      this.focusDomains.push(clean);
    }
    // If user explicitly focuses a previously bypassed host, remove manual bypass
    this.manualPassthroughHosts.delete(clean);
    if (switchToFocus) {
      this.captureMode = "focus";
    }
    this._saveFocusConfigSync();
    return { captureMode: this.captureMode, focusDomains: [...this.focusDomains] };
  }

  removeFocusDomain(pattern) {
    const clean = normalizeDomainPattern(pattern);
    this.focusDomains = this.focusDomains.filter((d) => d !== clean);
    if (this.focusDomains.length === 0 && this.captureMode === "focus") {
      this.captureMode = "all";
    }
    this._saveFocusConfigSync();
    return { captureMode: this.captureMode, focusDomains: [...this.focusDomains] };
  }

  /**
   * Decide how to handle an HTTPS CONNECT target:
   * - "mitm": intercept TLS & record HTTP requests
   * - "tunnel": direct TLS passthrough AND record a Tunnel row (user disabled MITM or manually bypassed)
   * - "silent_tunnel": direct TLS passthrough WITHOUT recording (non-focused app / system background host)
   */
  classifyConnectTarget(host) {
    const h = sanitizeHost(host);
    if (!h || h === "localhost" || h === "127.0.0.1" || h === "::1") {
      return "silent_tunnel";
    }
    for (const pat of this.manualPassthroughHosts) {
      if (hostMatchesPattern(h, pat)) return "tunnel";
    }
    if (this.captureMode === "focus" && this.focusDomains.length > 0) {
      if (this.isFocusedHost(h)) {
        return this.mitmEnabled ? "mitm" : "tunnel";
      }
      return "silent_tunnel";
    }
    // Discover ("all") mode
    if (!this.mitmEnabled) return "tunnel";
    if (this.isFocusedHost(h)) return "mitm";
    for (const pat of this.defaultPassthroughHosts) {
      if (hostMatchesPattern(h, pat)) return "silent_tunnel";
    }
    return "mitm";
  }

  shouldRecordPlainHttp(host) {
    if (this.captureMode === "focus" && this.focusDomains.length > 0) {
      return this.isFocusedHost(host);
    }
    return true;
  }

  shouldPassthrough(host) {
    return this.classifyConnectTarget(host) !== "mitm";
  }

  addPassthroughHost(host) {
    const clean = normalizeDomainPattern(host);
    if (clean) this.manualPassthroughHosts.add(clean);
    return this.getPassthroughHosts();
  }

  removePassthroughHost(host) {
    const clean = normalizeDomainPattern(host);
    this.manualPassthroughHosts.delete(clean);
    this.defaultPassthroughHosts.delete(clean);
    return this.getPassthroughHosts();
  }

  getPassthroughHosts() {
    return Array.from(new Set([...this.manualPassthroughHosts, ...this.defaultPassthroughHosts]));
  }

  setMitmEnabled(enabled) {
    this.mitmEnabled = Boolean(enabled);
    return this.mitmEnabled;
  }

  _recordEntry(entry) {
    this.entries.push(entry);
    this.entryById.set(entry.id, entry);
    while (this.entries.length > MAX_ENTRIES) {
      const removed = this.entries.shift();
      if (removed) this.entryById.delete(removed.id);
    }
    return entry;
  }

  clear() {
    this.entries = [];
    this.entryById.clear();
    this.silencedCount = 0;
  }

  getStatus() {
    const paths = this.ca.getPaths();
    return {
      running: this.running,
      port: this.port,
      mitmEnabled: this.mitmEnabled,
      captureMode: this.captureMode,
      focusDomains: [...this.focusDomains],
      silencedCount: this.silencedCount,
      caReady: fs.existsSync(paths.caPemPath),
      caPemPath: paths.caPemPath,
      caCrtPath: paths.caCrtPath,
      entryCount: this.entries.length,
      passthroughHosts: this.getPassthroughHosts(),
      manualPassthroughHosts: Array.from(this.manualPassthroughHosts),
    };
  }

  listEntries({ host, method, statusClass, grep, hideNoise = false, limit = 150 } = {}) {
    const maxItems = Math.max(1, Math.min(MAX_ENTRIES, Number(limit) || 150));
    const hostNeedle = host ? String(host).toLowerCase() : "";
    const methodNeedle = method ? String(method).toUpperCase() : "";
    const grepNeedle = grep ? String(grep).toLowerCase() : "";

    let hiddenNoiseCount = 0;
    const matched = [];
    for (const e of this.entries) {
      if (hideNoise && e.isNoise) {
        hiddenNoiseCount++;
        continue;
      }
      if (hostNeedle && !e.host.toLowerCase().includes(hostNeedle)) continue;
      if (methodNeedle && e.method.toUpperCase() !== methodNeedle) continue;
      if (statusClass && statusClass !== "ALL") {
        if (statusClass === "2xx" && !(e.status >= 200 && e.status < 300)) continue;
        if (statusClass === "3xx" && !(e.status >= 300 && e.status < 400)) continue;
        if (statusClass === "4xx" && !(e.status >= 400 && e.status < 500)) continue;
        if (statusClass === "5xx" && !(e.status >= 500 && e.status < 600)) continue;
        if (statusClass === "ERR" && !(e.state === "error" || e.status >= 400)) continue;
      }
      if (grepNeedle) {
        const hay = `${e.method} ${e.url} ${e.host} ${e.status} ${e.contentType || ""} ${e.error || ""}`.toLowerCase();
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
        state: e.state,
        error: e.error,
        sslError: Boolean(e.sslError),
        isNoise: Boolean(e.isNoise),
        source: e.source || "proxy",
        suggestedFocus: suggestFocusPattern(e.host),
      });
    }

    return {
      total: matched.length,
      hiddenNoiseCount,
      entries: matched.slice(-maxItems),
    };
  }

  getEntryDetail(id) {
    const e = this.entryById.get(Number(id));
    if (!e) return null;
    return {
      ...e,
      source: e.source || "proxy",
      suggestedFocus: suggestFocusPattern(e.host),
      curl: buildCurlCommand(e),
    };
  }

  async start(preferredPort = 0) {
    if (this.running && this.server) {
      return this.getStatus();
    }
    await this.ca.ensureCA();

    // Internal HTTP server used for decrypted TLS sockets inside MITM
    this.mitmServer = http.createServer((req, res) => {
      const target = req.socket?._mitmTarget;
      if (!target) {
        res.writeHead(502);
        res.end("Missing MITM target");
        return;
      }
      this._handleHttpForward(req, res, {
        protocol: "https",
        host: target.host,
        port: target.port,
      });
    });

    this.mitmServer.on("upgrade", (req, socket, head) => {
      const target = socket?._mitmTarget;
      if (!target) {
        socket.destroy();
        return;
      }
      this._handleWebSocketUpgrade(req, socket, head, {
        isTls: true,
        host: target.host,
        port: target.port,
      });
    });

    this.mitmServer.on("clientError", (_err, socket) => {
      try {
        socket.destroy();
      } catch {}
    });

    // Main HTTP proxy server (handles plain HTTP requests & HTTPS CONNECT tunnels)
    this.server = http.createServer((req, res) => {
      try {
        const rawUrl = req.url || "/";
        let parsed;
        if (/^https?:\/\//i.test(rawUrl)) {
          parsed = new URL(rawUrl);
        } else {
          const hostHdr = req.headers.host || "localhost";
          parsed = new URL(`http://${hostHdr}${rawUrl.startsWith("/") ? rawUrl : "/" + rawUrl}`);
        }
        const host = parsed.hostname;
        const port = Number(parsed.port) || (parsed.protocol === "https:" ? 443 : 80);
        this._handleHttpForward(req, res, {
          protocol: parsed.protocol === "https:" ? "https" : "http",
          host,
          port,
          overridePath: `${parsed.pathname}${parsed.search}`,
        });
      } catch (err) {
        res.writeHead(400);
        res.end(`Bad proxy request: ${err?.message || err}`);
      }
    });

    this.server.on("connect", (req, clientSocket, head) => {
      this._handleConnect(req, clientSocket, head);
    });

    this.server.on("connection", (sock) => {
      this.activeSockets.add(sock);
      sock.on("close", () => this.activeSockets.delete(sock));
    });

    this.server.on("clientError", (_err, socket) => {
      try {
        socket.destroy();
      } catch {}
    });

    await new Promise((resolve, reject) => {
      const onErr = (err) => {
        this.server?.off("listening", onListen);
        reject(err);
      };
      const onListen = () => {
        this.server?.off("error", onErr);
        resolve();
      };
      this.server.once("error", onErr);
      this.server.once("listening", onListen);
      this.server.listen(preferredPort, "127.0.0.1");
    });

    this.port = this.server.address().port;
    this.running = true;
    return this.getStatus();
  }

  async stop() {
    this.running = false;
    for (const sock of this.activeSockets) {
      try {
        sock.destroy();
      } catch {}
    }
    this.activeSockets.clear();

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise((resolve) => srv.close(() => resolve()));
    }
    this.mitmServer = null;
    this.port = null;
    return this.getStatus();
  }

  _handleHttpForward(clientReq, clientRes, { protocol, host, port, overridePath } = {}) {
    const reqPath = overridePath || clientReq.url || "/";
    const isDefaultPort = (protocol === "https" && port === 443) || (protocol === "http" && port === 80);
    const fullUrl = `${protocol}://${host}${isDefaultPort ? "" : `:${port}`}${reqPath}`;
    const startedAt = Date.now();
    const isNoise = Boolean(this.noiseHostRegex && this.noiseHostRegex.test(host));
    const shouldRecord = protocol === "https" || this.shouldRecordPlainHttp(host);
    if (!shouldRecord) {
      this.silencedCount += 1;
    }

    const entry = shouldRecord
      ? this._recordEntry({
          id: this.nextId++,
          timestamp: startedAt,
          time: formatTimeStamp(startedAt),
          protocol,
          method: clientReq.method || "GET",
          url: fullUrl,
          host,
          path: reqPath,
          status: 0,
          statusText: "",
          durationMs: 0,
          reqHeaders: { ...clientReq.headers },
          resHeaders: {},
          reqSize: 0,
          resSize: 0,
          contentType: "",
          reqBody: "",
          reqBinary: false,
          reqBodyTruncated: false,
          resBody: "",
          resBinary: false,
          resBodyTruncated: false,
          state: "pending",
          error: null,
          sslError: false,
          isNoise,
          source: "proxy",
        })
      : {
          reqSize: 0,
          resSize: 0,
          status: 0,
          statusText: "",
          resHeaders: {},
          contentType: "",
          state: "pending",
          error: null,
        };

    const outHeaders = { ...clientReq.headers };
    delete outHeaders["proxy-connection"];
    delete outHeaders["proxy-authorization"];
    if (!outHeaders.host) {
      outHeaders.host = isDefaultPort ? host : `${host}:${port}`;
    }

    const reqChunks = [];
    let reqCapturedBytes = 0;

    clientReq.on("data", (chunk) => {
      entry.reqSize += chunk.length;
      if (reqCapturedBytes < MAX_REQ_CAPTURE_BYTES) {
        const slice = chunk.subarray(0, MAX_REQ_CAPTURE_BYTES - reqCapturedBytes);
        reqChunks.push(slice);
        reqCapturedBytes += slice.length;
        if (slice.length < chunk.length) entry.reqBodyTruncated = true;
      } else {
        entry.reqBodyTruncated = true;
      }
    });

    clientReq.on("end", () => {
      if (reqChunks.length > 0) {
        const decoded = decodeBodyBuffer(
          Buffer.concat(reqChunks),
          clientReq.headers["content-encoding"],
          clientReq.headers["content-type"]
        );
        entry.reqBody = decoded.text;
        entry.reqBinary = decoded.isBinary;
      }
    });

    const transport = protocol === "https" ? https : http;
    const upstreamOpts = {
      hostname: host,
      port,
      path: reqPath,
      method: clientReq.method,
      headers: outHeaders,
      ...(protocol === "https" ? { rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host } : {}),
    };

    const upstreamReq = transport.request(upstreamOpts, (upstreamRes) => {
      entry.status = upstreamRes.statusCode || 0;
      entry.statusText = upstreamRes.statusMessage || "";
      entry.resHeaders = { ...upstreamRes.headers };
      entry.contentType = String(upstreamRes.headers["content-type"] || "").split(";")[0].trim();

      if (!clientRes.headersSent) {
        clientRes.writeHead(upstreamRes.statusCode || 502, upstreamRes.statusMessage, upstreamRes.headers);
      }

      const resChunks = [];
      let resCapturedBytes = 0;

      upstreamRes.on("data", (chunk) => {
        entry.resSize += chunk.length;
        if (resCapturedBytes < MAX_RES_CAPTURE_BYTES) {
          const slice = chunk.subarray(0, MAX_RES_CAPTURE_BYTES - resCapturedBytes);
          resChunks.push(slice);
          resCapturedBytes += slice.length;
          if (slice.length < chunk.length) entry.resBodyTruncated = true;
        } else {
          entry.resBodyTruncated = true;
        }
      });

      upstreamRes.on("end", () => {
        entry.durationMs = Math.max(1, Date.now() - startedAt);
        entry.state = entry.status >= 400 ? "error" : "done";
        if (resChunks.length > 0) {
          const decoded = decodeBodyBuffer(
            Buffer.concat(resChunks),
            upstreamRes.headers["content-encoding"],
            upstreamRes.headers["content-type"]
          );
          entry.resBody = decoded.text;
          entry.resBinary = decoded.isBinary;
        }
      });

      upstreamRes.on("error", (err) => {
        entry.durationMs = Math.max(1, Date.now() - startedAt);
        entry.state = "error";
        entry.error = err?.message || "Upstream response error";
        try {
          clientRes.destroy();
        } catch {}
      });

      upstreamRes.pipe(clientRes);
    });

    upstreamReq.setTimeout(30_000, () => {
      upstreamReq.destroy(new Error("Upstream request timeout (30s)"));
    });

    upstreamReq.on("error", (err) => {
      entry.durationMs = Math.max(1, Date.now() - startedAt);
      entry.state = "error";
      entry.error = err?.message || "Upstream connection failed";
      if (!clientRes.headersSent) {
        clientRes.writeHead(502, { "content-type": "text/plain" });
        clientRes.end(`Proxy upstream error: ${entry.error}`);
      } else {
        try {
          clientRes.destroy();
        } catch {}
      }
    });

    clientReq.on("error", () => {
      upstreamReq.destroy();
    });

    clientReq.pipe(upstreamReq);
  }

  _handleWebSocketUpgrade(req, clientSocket, head, { isTls, host, port }) {
    const startedAt = Date.now();
    const isNoise = Boolean(this.noiseHostRegex && this.noiseHostRegex.test(host));
    const proto = isTls ? "wss" : "ws";
    const entry = this._recordEntry({
      id: this.nextId++,
      timestamp: startedAt,
      time: formatTimeStamp(startedAt),
      protocol: proto,
      method: "WS",
      url: `${proto}://${host}:${port}${req.url || "/"}`,
      host,
      path: req.url || "/",
      status: 101,
      statusText: "Switching Protocols",
      durationMs: 0,
      reqHeaders: { ...req.headers },
      resHeaders: {},
      reqSize: 0,
      resSize: 0,
      contentType: "websocket",
      reqBody: "",
      resBody: "[WebSocket live stream]",
      state: "tunnel",
      error: null,
      sslError: false,
      isNoise,
    });

    const upstream = isTls
      ? tls.connect({ host, port, rejectUnauthorized: false, servername: net.isIP(host) ? undefined : host })
      : net.connect(port, host);

    upstream.on("connect", () => {
      let rawReq = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        rawReq += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      }
      rawReq += "\r\n";
      upstream.write(rawReq);
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });

    upstream.on("data", (c) => {
      entry.resSize += c.length;
    });
    clientSocket.on("data", (c) => {
      entry.reqSize += c.length;
    });

    const finish = () => {
      entry.durationMs = Math.max(1, Date.now() - startedAt);
    };
    upstream.on("error", (err) => {
      entry.state = "error";
      entry.error = err?.message || "WebSocket error";
      finish();
      clientSocket.destroy();
    });
    upstream.on("close", finish);
    clientSocket.on("error", () => upstream.destroy());
  }

  _handleConnect(req, clientSocket, head) {
    const rawTarget = req.url || "";
    const lastColon = rawTarget.lastIndexOf(":");
    const host = sanitizeHost(lastColon > 0 ? rawTarget.slice(0, lastColon) : rawTarget);
    const port = Number(lastColon > 0 ? rawTarget.slice(lastColon + 1) : 443) || 443;

    if (!host) {
      clientSocket.destroy();
      return;
    }

    const mode = this.classifyConnectTarget(host);
    if (mode === "silent_tunnel") {
      this.silencedCount += 1;
      this._handleTunnel(host, port, clientSocket, head, { silent: true });
      return;
    }
    if (mode === "tunnel") {
      this._handleTunnel(host, port, clientSocket, head, { silent: false });
      return;
    }

    this._handleMitmConnect(host, port, clientSocket, head).catch((err) => {
      // Fall back to direct tunnel if certificate generation ever fails
      this._recordEntry({
        id: this.nextId++,
        timestamp: Date.now(),
        time: formatTimeStamp(Date.now()),
        protocol: "https",
        method: "CONNECT",
        url: `https://${host}:${port}`,
        host,
        path: "/",
        status: 0,
        statusText: "Cert Error",
        durationMs: 0,
        reqHeaders: {},
        resHeaders: {},
        reqSize: 0,
        resSize: 0,
        contentType: "",
        reqBody: "",
        resBody: "",
        state: "error",
        error: `MITM cert generation failed (${err?.message || err}); fell back to tunnel`,
        sslError: true,
        isNoise: false,
      });
      this._handleTunnel(host, port, clientSocket, head);
    });
  }

  _handleTunnel(host, port, clientSocket, head, { silent = false } = {}) {
    const startedAt = Date.now();
    const isNoise = Boolean(this.noiseHostRegex && this.noiseHostRegex.test(host));
    const recordTunnel = !silent && host !== "localhost" && host !== "127.0.0.1" && host !== "::1";
    const entry = recordTunnel
      ? this._recordEntry({
          id: this.nextId++,
          timestamp: startedAt,
          time: formatTimeStamp(startedAt),
          protocol: "tunnel",
          method: "CONNECT",
          url: `https://${host}${port === 443 ? "" : `:${port}`}`,
          host,
          path: "(passthrough)",
          status: 200,
          statusText: "Tunnel",
          durationMs: 0,
          reqHeaders: {},
          resHeaders: {},
          reqSize: 0,
          resSize: 0,
          contentType: "tunnel",
          reqBody: "",
          resBody: "[HTTPS Passthrough Tunnel — traffic not decrypted]",
          state: "tunnel",
          error: null,
          sslError: false,
          isNoise,
        })
      : null;

    const upstream = net.connect(port, host, () => {
      try {
        clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: Antigravity-Proxy\r\n\r\n");
        if (head && head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      } catch {
        upstream.destroy();
        clientSocket.destroy();
      }
    });

    if (entry) {
      upstream.on("data", (c) => {
        entry.resSize += c.length;
      });
      clientSocket.on("data", (c) => {
        entry.reqSize += c.length;
      });
    }

    const done = () => {
      if (entry) entry.durationMs = Math.max(1, Date.now() - startedAt);
    };

    upstream.on("error", (err) => {
      if (entry) {
        entry.state = "error";
        entry.status = 502;
        entry.error = err?.message || "Tunnel connect failed";
        done();
      }
      try {
        clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      } catch {}
    });
    upstream.on("close", done);
    clientSocket.on("error", () => upstream.destroy());
    clientSocket.on("close", () => upstream.destroy());
  }

  async _handleMitmConnect(host, port, clientSocket, head) {
    const pair = await this.ca.getCertificateForHost(host);
    if (clientSocket.destroyed) return;

    clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Agent: Antigravity-Proxy\r\n\r\n");

    const tlsSocket = new tls.TLSSocket(clientSocket, {
      isServer: true,
      key: pair.key,
      cert: pair.cert,
      ALPNProtocols: ["http/1.1"],
    });
    tlsSocket._mitmTarget = { host, port };
    this.activeSockets.add(tlsSocket);
    tlsSocket.on("close", () => this.activeSockets.delete(tlsSocket));

    let handshakeCompleted = false;
    tlsSocket.on("secure", () => {
      handshakeCompleted = true;
    });

    tlsSocket.on("error", (err) => {
      if (!handshakeCompleted) {
        const msg = String(err?.message || err || "TLS handshake failed").replace(/\s+/g, " ").trim();
        const isClientReject =
          /unknown ca|bad certificate|certificate unknown|alert|ssl|tls|handshake|ECONNRESET/i.test(msg);
        if (isClientReject) {
          this._recordEntry({
            id: this.nextId++,
            timestamp: Date.now(),
            time: formatTimeStamp(Date.now()),
            protocol: "https",
            method: "CONNECT",
            url: `https://${host}${port === 443 ? "" : `:${port}`}`,
            host,
            path: "(TLS rejected)",
            status: 0,
            statusText: "SSL Error",
            durationMs: 0,
            reqHeaders: {},
            resHeaders: {},
            reqSize: 0,
            resSize: 0,
            contentType: "",
            reqBody: "",
            resBody: `TLS handshake rejected by client (${msg}).\n\nPossible causes:\n1. Antigravity Proxy CA is not yet installed/trusted on this device.\n2. The app enforces SSL Pinning for ${host} — click "Bypass Host" to switch ${host} to Passthrough mode.`,
            state: "error",
            error: `TLS rejected (CA untrusted or SSL Pinning) — ${msg}`,
            sslError: true,
            isNoise: Boolean(this.noiseHostRegex && this.noiseHostRegex.test(host)),
          });
        }
      }
      try {
        tlsSocket.destroy();
      } catch {}
    });

    clientSocket.on("error", () => {
      try {
        tlsSocket.destroy();
      } catch {}
    });

    if (head && head.length > 0) {
      clientSocket.unshift(head);
    }

    if (this.mitmServer) {
      this.mitmServer.emit("connection", tlsSocket);
    } else {
      tlsSocket.destroy();
    }
  }
}
