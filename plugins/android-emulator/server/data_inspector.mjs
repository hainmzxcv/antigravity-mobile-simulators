import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as sqliteEngine from "./sqlite_engine.mjs";
import * as parsers from "./storage_parsers.mjs";

const PKG_RE = /^[a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+$/;
const CACHE_TTL_MS = 2500;

function shQuote(str) {
  return `'${String(str ?? "").replace(/'/g, "'\\''")}'`;
}

function assertValidPackage(pkg) {
  const s = String(pkg || "").trim();
  if (!PKG_RE.test(s)) {
    throw new Error(`Invalid Android package name: "${pkg}"`);
  }
  return s;
}

function assertSafeRelPath(relPath) {
  const clean = String(relPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..") || clean.includes("\0") || clean.startsWith("-")) {
    throw new Error(`Unsafe sandbox relative path: "${relPath}"`);
  }
  return clean;
}

function runRawSpawn(bin, args, { stdinBuf = null, timeoutMs = 20_000, maxBytes = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
    const outChunks = [];
    const errChunks = [];
    let outLen = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill("SIGKILL");
      } catch {}
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${bin} ${args.slice(0, 4).join(" ")}`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      outLen += chunk.length;
      if (outLen <= maxBytes) {
        outChunks.push(chunk);
      } else if (!settled) {
        settled = true;
        clearTimeout(timer);
        try {
          child.kill("SIGKILL");
        } catch {}
        reject(new Error(`Output exceeded ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`));
      }
    });
    child.stderr.on("data", (chunk) => errChunks.push(chunk));
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? 0,
        stdout: Buffer.concat(outChunks),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });

    if (stdinBuf !== null && stdinBuf !== undefined) {
      child.stdin.write(Buffer.isBuffer(stdinBuf) ? stdinBuf : Buffer.from(String(stdinBuf), "utf8"));
    }
    child.stdin.end();
  });
}

function classifySqliteSource(relPath) {
  const lower = relPath.toLowerCase();
  const base = path.basename(relPath);
  if (base === "RKStorage") return "AsyncStorage (RKStorage)";
  if (lower.includes("/sqlite/") || lower.startsWith("files/sqlite/")) return "Expo SQLite";
  if (lower.includes("app_webview") || lower.includes("webview")) return "WebView";
  if (lower.includes("watermelon")) return "WatermelonDB";
  if (lower.includes("room") || lower.includes("androidx.work")) return "Room / AndroidX";
  if (lower.includes("google_app_measurement") || lower.includes("firebase") || lower.includes("crashlytics")) {
    return "SDK Internal";
  }
  return "SQLite";
}

function isAuxiliarySqliteFile(name) {
  return /(-wal|-shm|-journal|-mj[0-9a-f]+)$/i.test(name);
}

function isLikelySqliteExtension(name) {
  return /\.(db|sqlite|sqlite3|db3|s3db)$/i.test(name);
}

export class AndroidDataInspector {
  constructor(androidManager) {
    this.android = androidManager;
    this.cacheDir = path.join(os.tmpdir(), "agy-android-data-inspector");
    this.accessCache = new Map(); // `${serial}:${pkg}` -> { mode, checkedAt }
    this.dbPullCache = new Map(); // `${serial}:${pkg}:${relPath}` -> { localPath, dir, pulledAt }
    this.encryptionKeys = new Map(); // `${serial}:${pkg}:${storageId}` -> string
    this.discoveryCache = new Map(); // `${serial}:${pkg}` -> { result, at }
  }

  async _getAdbBin() {
    return (await this.android.resolveAdb?.()) || this.android._adbBin || "adb";
  }

  async _detectAccessMode(serial, pkg, { force = false } = {}) {
    const cacheKey = `${serial}:${pkg}`;
    const cached = this.accessCache.get(cacheKey);
    if (!force && cached && Date.now() - cached.checkedAt < 15_000) {
      return cached.mode;
    }

    const adbBin = await this._getAdbBin();

    // 1. Try `run-as <pkg>` (works on all debuggable builds without root)
    const runAsProbe = await runRawSpawn(adbBin, ["-s", serial, "shell", "run-as", pkg, "id"], {
      timeoutMs: 5000,
    }).catch(() => ({ code: 1, stdout: Buffer.alloc(0), stderr: "" }));
    const runAsOut = `${runAsProbe.stdout.toString("utf8")} ${runAsProbe.stderr}`;
    if (runAsProbe.code === 0 && /uid=/.test(runAsOut) && !/not debuggable|unknown package/i.test(runAsOut)) {
      this.accessCache.set(cacheKey, { mode: "run-as", checkedAt: Date.now() });
      return "run-as";
    }

    // 2. Check if adbd is already running as root (uid=0)
    const idProbe = await runRawSpawn(adbBin, ["-s", serial, "shell", "id"], { timeoutMs: 4000 }).catch(() => ({
      code: 1,
      stdout: Buffer.alloc(0),
      stderr: "",
    }));
    if (idProbe.code === 0 && /uid=0\b/.test(idProbe.stdout.toString("utf8"))) {
      this.accessCache.set(cacheKey, { mode: "root", checkedAt: Date.now() });
      return "root";
    }

    // 3. Check `su 0 id` (rooted emulator / Magisk)
    const suProbe = await runRawSpawn(adbBin, ["-s", serial, "shell", "su", "0", "id"], { timeoutMs: 4000 }).catch(
      () => ({ code: 1, stdout: Buffer.alloc(0), stderr: "" })
    );
    if (suProbe.code === 0 && /uid=0\b/.test(suProbe.stdout.toString("utf8"))) {
      this.accessCache.set(cacheKey, { mode: "su", checkedAt: Date.now() });
      return "su";
    }

    const reason = /not debuggable/i.test(runAsOut)
      ? `App "${pkg}" is a non-debuggable release build and this device is not rooted. Switch to a debug build (debuggable=true) or use a rooted Android emulator to inspect its private sandbox.`
      : /unknown package/i.test(runAsOut)
        ? `Package "${pkg}" is not installed on this device.`
        : `Cannot access sandbox for "${pkg}" (${runAsOut.trim() || "permission denied"}). Ensure the app is debuggable or the emulator is rooted.`;

    const err = new Error(reason);
    err.code = "SANDBOX_ACCESS_DENIED";
    throw err;
  }

  /**
   * Run a POSIX shell script inside the app's private data directory (`/data/data/<pkg>`).
   * Always passes a single remote command string so `adb exec-out` does not double-quote arguments,
   * and uses `exec-out` for raw binary stdout fidelity (zero CR/LF mangling).
   */
  async _execSandbox(serial, pkg, mode, script, { stdinBuf = null, timeoutMs = 20_000, binary = false } = {}) {
    const adbBin = await this._getAdbBin();
    const wrapped = `cd /data/data/${pkg} 2>/dev/null || cd /data/user/0/${pkg} 2>/dev/null || exit 99; ${script}`;

    let remoteCmd;
    if (mode === "run-as") {
      remoteCmd = `run-as ${pkg} sh -c ${shQuote(wrapped)}`;
    } else if (mode === "su") {
      remoteCmd = `su 0 sh -c ${shQuote(wrapped)}`;
    } else {
      remoteCmd = `sh -c ${shQuote(wrapped)}`;
    }

    const subCmd = binary ? "exec-out" : "shell";
    const args = ["-s", serial, subCmd, remoteCmd];
    const res = await runRawSpawn(adbBin, args, { stdinBuf, timeoutMs });
    return res;
  }

  async _readSandboxFile(serial, pkg, mode, relPath, { optional = false } = {}) {
    const safe = assertSafeRelPath(relPath);
    // Use an explicit OK\n / MISSING\n header because `adb exec-out` may exit 0 even on remote errors.
    const script = `if [ -f ${shQuote(safe)} ] && [ -r ${shQuote(safe)} ]; then printf 'OK\\n'; cat ${shQuote(safe)}; else printf 'MISSING\\n'; fi`;
    const res = await this._execSandbox(serial, pkg, mode, script, {
      binary: true,
      timeoutMs: 20_000,
    });
    const out = res.stdout;
    if (out.length >= 3 && out[0] === 0x4f && out[1] === 0x4b && out[2] === 0x0a) {
      return out.subarray(3);
    }
    if (out.subarray(0, 8).toString("utf8") === "MISSING\n") {
      if (optional) return null;
      const err = new Error(`File not found in sandbox: ${safe}`);
      err.code = "ENOENT";
      throw err;
    }
    throw new Error(`Failed reading ${safe}: ${out.toString("utf8").trim().slice(0, 240) || res.stderr.trim() || `exit ${res.code}`}`);
  }

  _wrapBase64(buf) {
    const b64 = (Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), "utf8")).toString("base64");
    const lines = [];
    for (let i = 0; i < b64.length; i += 76) {
      lines.push(b64.slice(i, i + 76));
    }
    return Buffer.from(lines.join("\n") + "\n", "ascii");
  }

  async _writeSandboxFile(serial, pkg, mode, relPath, contentBuf, { extraAfterMv = "" } = {}) {
    const safe = assertSafeRelPath(relPath);
    const tmp = `${safe}.agytmp.${process.pid}`;
    const dir = path.posix.dirname(safe);
    const mkdirCmd = dir && dir !== "." ? `mkdir -p ${shQuote(dir)} && ` : "";
    const afterCmd = extraAfterMv ? ` && ${extraAfterMv}` : "";
    // Pipe base64 over `adb shell` stdin to avoid PTY CR/LF binary corruption and ensure clean EOF.
    const script = `${mkdirCmd}base64 -d > ${shQuote(tmp)} && mv ${shQuote(tmp)} ${shQuote(safe)}${afterCmd} && printf '__AGY_WRITE_OK__\\n'`;
    const res = await this._execSandbox(serial, pkg, mode, script, {
      stdinBuf: this._wrapBase64(contentBuf),
      binary: false,
      timeoutMs: 30_000,
    });
    if (res.code !== 0 || !res.stdout.toString("utf8").includes("__AGY_WRITE_OK__")) {
      throw new Error(`Failed writing ${safe}: ${res.stderr.trim() || res.stdout.toString("utf8").trim() || `exit ${res.code}`}`);
    }
  }

  async _resolveTargetApp(serial, requestedPackage) {
    const [apps, fg] = await Promise.all([
      this.android.listApps(serial, { includeSystem: false }).catch(() => []),
      this.android.getForegroundPackage(serial).catch(() => null),
    ]);
    const runningMap = await this.android.getRunningProcessMap?.(serial).catch(() => new Map());

    const appList = apps
      .map((a) => {
        const id = typeof a === "string" ? a : a.packageName || a.id;
        const name = typeof a === "string" ? id.split(".").pop() : a.label || a.name || id.split(".").pop();
        return {
          id,
          name,
          running: Boolean(runningMap?.has?.(id)),
          foreground: id === fg,
        };
      })
      .filter((a) => a.id && PKG_RE.test(a.id))
      .sort((a, b) => Number(b.foreground) - Number(a.foreground) || Number(b.running) - Number(a.running) || a.id.localeCompare(b.id));

    let chosen = null;
    const req = String(requestedPackage || "").trim();
    if (req && req !== "auto" && req !== "__foreground__") {
      chosen = assertValidPackage(req);
    } else if (fg && PKG_RE.test(fg) && !/^com\.(android\.launcher|google\.android\.apps\.nexuslauncher|android\.systemui)$/i.test(fg)) {
      chosen = fg;
    } else if (appList.length > 0) {
      chosen = appList[0].id;
    }

    return {
      packageName: chosen,
      appName: appList.find((a) => a.id === chosen)?.name || chosen?.split(".").pop() || null,
      foregroundApp: fg,
      apps: appList,
    };
  }

  async _scanSandboxFiles(serial, pkg, mode) {
    // One-shot scan across standard Android app data directories; checks 15-byte SQLite header on candidates!
    const scanScript = `
for d in databases shared_prefs files no_backup app_webview; do
  if [ -d "$d" ]; then
    find "$d" -maxdepth 4 -type f 2>/dev/null
  fi
done | while IFS= read -r f; do
  sz=$(stat -c '%s' "$f" 2>/dev/null || wc -c < "$f" 2>/dev/null || echo 0)
  mt=$(stat -c '%Y' "$f" 2>/dev/null || echo 0)
  hdr=""
  case "$f" in
    *-wal|*-shm|*-journal|*.xml|*.crc|*.png|*.jpg|*.jpeg|*.webp|*.mp4|*.so|*.dex|*.oat|*.vdex|*.jar|*.apk) ;;
    *)
      if [ "$sz" -ge 100 ] 2>/dev/null; then
        h=$(dd if="$f" bs=15 count=1 2>/dev/null)
        if [ "$h" = "SQLite format 3" ]; then hdr="SQLITE"; fi
      fi
      ;;
  esac
  printf '%s\\t%s\\t%s\\t%s\\n' "$f" "$sz" "$mt" "$hdr"
done`;

    const res = await this._execSandbox(serial, pkg, mode, scanScript, { binary: false, timeoutMs: 18_000 });
    if (res.code !== 0 && res.stdout.length === 0) {
      throw new Error(`Sandbox scan failed for ${pkg}: ${res.stderr.trim() || `exit ${res.code}`}`);
    }

    const files = [];
    const lines = res.stdout.toString("utf8").split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      const relPath = parts[0].replace(/^\.\//, "");
      const sizeBytes = Number(parts[1]) || 0;
      const mtimeMs = (Number(parts[2]) || 0) * 1000;
      const headerTag = (parts[3] || "").trim();
      files.push({ relPath, sizeBytes, mtimeMs, isSqliteHeader: headerTag === "SQLITE" });
    }
    return files;
  }

  /**
   * Pulls a SQLite DB along with its `-wal` and `-shm` sidecar files into a host temp dir
   * so `node:sqlite` sees uncommitted WAL transactions accurately.
   */
  async _pullSqliteBundle(serial, pkg, mode, relPath, { force = false } = {}) {
    const safe = assertSafeRelPath(relPath);
    const cacheKey = `${serial}:${pkg}:${safe}`;
    const existing = this.dbPullCache.get(cacheKey);
    if (!force && existing && Date.now() - existing.pulledAt < CACHE_TTL_MS) {
      try {
        await fs.stat(existing.localPath);
        return existing.localPath;
      } catch {
        // re-pull
      }
    }

    const hash = crypto.createHash("sha1").update(cacheKey).digest("hex").slice(0, 16);
    const dir = path.join(this.cacheDir, hash);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    await fs.mkdir(dir, { recursive: true });

    const baseName = path.posix.basename(safe);
    const localPath = path.join(dir, baseName);

    // Pull main DB + optional -wal and -shm via exec-out
    const mainBuf = await this._readSandboxFile(serial, pkg, mode, safe);
    await fs.writeFile(localPath, mainBuf);

    for (const suffix of ["-wal", "-shm"]) {
      const sideRel = `${safe}${suffix}`;
      const sideBuf = await this._readSandboxFile(serial, pkg, mode, sideRel, { optional: true }).catch(() => null);
      if (sideBuf && sideBuf.length > 0) {
        await fs.writeFile(`${localPath}${suffix}`, sideBuf);
      }
    }

    this.dbPullCache.set(cacheKey, { localPath, dir, pulledAt: Date.now() });
    return localPath;
  }

  async _pushSqliteBundleBack(serial, pkg, mode, relPath, localPath) {
    const safe = assertSafeRelPath(relPath);
    // Merge all WAL frames into main .db file cleanly before atomic push
    sqliteEngine.checkpointWal(localPath);
    const dbBuf = await fs.readFile(localPath);
    await this._writeSandboxFile(serial, pkg, mode, safe, dbBuf, {
      extraAfterMv: `rm -f ${shQuote(`${safe}-wal`)} ${shQuote(`${safe}-shm`)}`,
    });
    this.dbPullCache.delete(`${serial}:${pkg}:${safe}`);
    this.discoveryCache.delete(`${serial}:${pkg}`);
  }

  async discover(serial, { packageName, forceRefresh = false } = {}) {
    const target = await this._resolveTargetApp(serial, packageName);
    if (!target.packageName) {
      return {
        ok: true,
        platform: "android",
        packageName: null,
        appName: null,
        accessMode: null,
        accessError: "No user app detected. Launch a debuggable app on the emulator or select one from the App Picker.",
        apps: target.apps,
        foregroundApp: target.foregroundApp,
        databases: [],
        storages: [],
        revision: String(Date.now()),
      };
    }

    const pkg = target.packageName;
    const discKey = `${serial}:${pkg}`;
    if (!forceRefresh) {
      const cached = this.discoveryCache.get(discKey);
      if (cached && Date.now() - cached.at < 2000) {
        return { ...cached.result, apps: target.apps, foregroundApp: target.foregroundApp };
      }
    }

    let mode;
    try {
      mode = await this._detectAccessMode(serial, pkg, { force: forceRefresh });
    } catch (err) {
      return {
        ok: false,
        platform: "android",
        packageName: pkg,
        appName: target.appName,
        accessMode: null,
        accessError: err.message,
        apps: target.apps,
        foregroundApp: target.foregroundApp,
        databases: [],
        storages: [],
        revision: String(Date.now()),
      };
    }

    const files = await this._scanSandboxFiles(serial, pkg, mode);
    const fileSet = new Set(files.map((f) => f.relPath));

    const databases = [];
    const storages = [];

    for (const f of files) {
      const base = path.posix.basename(f.relPath);
      if (isAuxiliarySqliteFile(base)) continue;

      // 1. SQLite Databases (including extensionless magic-header matches)
      if (f.isSqliteHeader || (isLikelySqliteExtension(base) && f.sizeBytes >= 100)) {
        databases.push({
          id: f.relPath,
          name: base,
          path: f.relPath,
          sourceLabel: classifySqliteSource(f.relPath),
          sizeBytes: f.sizeBytes,
          mtimeMs: f.mtimeMs,
          hasWal: fileSet.has(`${f.relPath}-wal`),
          hasShm: fileSet.has(`${f.relPath}-shm`),
          readOnly: false,
        });

        // Also surface React Native AsyncStorage (RKStorage) inside Key-Value Storage tab!
        if (base === "RKStorage") {
          let entryCount = null;
          try {
            const localDb = await this._pullSqliteBundle(serial, pkg, mode, f.relPath, { force: forceRefresh });
            entryCount = sqliteEngine.readRkStorageEntries(localDb).length;
          } catch {
            entryCount = null;
          }
          storages.push({
            id: `async-storage:${f.relPath}`,
            adapterId: "async-storage",
            adapterName: "AsyncStorage",
            name: "RKStorage",
            path: f.relPath,
            entryCount,
            readOnly: false,
            encrypted: false,
            locked: false,
            requiresRestartOnWrite: false,
            capabilities: {
              supportedTypes: ["string"],
              supportsClear: true,
              supportsDelete: true,
              supportsUnlock: false,
            },
          });
        }
        continue;
      }

      // 2. SharedPreferences XML (`shared_prefs/*.xml`)
      if (f.relPath.startsWith("shared_prefs/") && base.endsWith(".xml")) {
        const prefName = base.replace(/\.xml$/i, "");
        let entryCount = null;
        let encrypted = false;
        try {
          const xmlBuf = await this._readSandboxFile(serial, pkg, mode, f.relPath);
          const entries = parsers.parseSharedPrefsXml(xmlBuf.toString("utf8"));
          entryCount = entries.length;
          encrypted = parsers.isEncryptedSharedPrefs(base, entries);
        } catch {
          entryCount = null;
        }
        storages.push({
          id: `shared-prefs:${f.relPath}`,
          adapterId: encrypted ? "secure-store" : "shared-preferences",
          adapterName: encrypted ? "SecureStore / Encrypted" : "SharedPreferences",
          name: prefName,
          path: f.relPath,
          entryCount,
          readOnly: encrypted,
          encrypted,
          locked: false,
          requiresRestartOnWrite: true,
          capabilities: {
            supportedTypes: encrypted ? [] : ["string", "number", "boolean"],
            supportsClear: !encrypted,
            supportsDelete: !encrypted,
            supportsUnlock: false,
          },
          ...(encrypted ? { note: "Values are encrypted by Android Keystore (metadata & keys visible read-only)." } : {}),
        });
        continue;
      }

      // 3. MMKV (`files/mmkv/<id>` paired with `.crc` or inside `mmkv/` dir)
      if (/(?:^|\/)mmkv\/[^/]+$/i.test(f.relPath) && !base.endsWith(".crc")) {
        const crcRel = `${f.relPath}.crc`;
        const hasCrc = fileSet.has(crcRel);
        const keyKey = `${serial}:${pkg}:mmkv:${f.relPath}`;
        const encKey = this.encryptionKeys.get(keyKey) || null;
        let entryCount = null;
        let encrypted = false;
        let locked = false;
        try {
          const dataBuf = await this._readSandboxFile(serial, pkg, mode, f.relPath);
          const crcBuf = hasCrc ? await this._readSandboxFile(serial, pkg, mode, crcRel).catch(() => null) : null;
          const parsed = parsers.parseMmkvFile(dataBuf, crcBuf, { encryptionKey: encKey });
          encrypted = parsed.encrypted;
          locked = parsed.locked;
          entryCount = locked ? null : parsed.entries.length;
        } catch {
          entryCount = null;
        }
        storages.push({
          id: `mmkv:${f.relPath}`,
          adapterId: "mmkv",
          adapterName: "MMKV",
          name: base,
          path: f.relPath,
          entryCount,
          readOnly: locked,
          encrypted,
          locked,
          requiresRestartOnWrite: true,
          capabilities: {
            supportedTypes: ["string", "number", "boolean", "buffer"],
            supportsClear: !locked,
            supportsDelete: !locked,
            supportsUnlock: encrypted,
          },
          ...(locked ? { note: "MMKV file is AES-encrypted. Enter your dev encryptionKey to unlock in-memory." } : {}),
        });
        continue;
      }

      // 4. Jetpack Preferences DataStore (`files/datastore/*.preferences_pb`)
      if (base.endsWith(".preferences_pb")) {
        const dsName = base.replace(/\.preferences_pb$/i, "");
        let entryCount = null;
        try {
          const pbBuf = await this._readSandboxFile(serial, pkg, mode, f.relPath);
          entryCount = parsers.parseDataStorePb(pbBuf).length;
        } catch {
          entryCount = null;
        }
        storages.push({
          id: `datastore:${f.relPath}`,
          adapterId: "datastore",
          adapterName: "Jetpack DataStore",
          name: dsName,
          path: f.relPath,
          entryCount,
          readOnly: false,
          encrypted: false,
          locked: false,
          requiresRestartOnWrite: true,
          capabilities: {
            supportedTypes: ["string", "number", "boolean", "buffer"],
            supportsClear: true,
            supportsDelete: true,
            supportsUnlock: false,
          },
        });
      }
    }

    // Sort databases (app DBs before SDK internal) & storages (AsyncStorage, MMKV, DataStore, SharedPrefs, SecureStore)
    databases.sort((a, b) => {
      const aSdk = a.sourceLabel === "SDK Internal" ? 1 : 0;
      const bSdk = b.sourceLabel === "SDK Internal" ? 1 : 0;
      return aSdk - bSdk || a.name.localeCompare(b.name);
    });
    const adapterOrder = { "async-storage": 0, mmkv: 1, datastore: 2, "shared-preferences": 3, "secure-store": 4 };
    storages.sort(
      (a, b) => (adapterOrder[a.adapterId] ?? 9) - (adapterOrder[b.adapterId] ?? 9) || a.name.localeCompare(b.name)
    );

    const revHash = crypto
      .createHash("sha1")
      .update(files.map((f) => `${f.relPath}:${f.sizeBytes}:${f.mtimeMs}`).join("|"))
      .digest("hex")
      .slice(0, 12);

    const result = {
      ok: true,
      platform: "android",
      packageName: pkg,
      appName: target.appName,
      accessMode: mode,
      accessError: null,
      apps: target.apps,
      foregroundApp: target.foregroundApp,
      databases,
      storages,
      revision: revHash,
    };
    this.discoveryCache.set(discKey, { result, at: Date.now() });
    return result;
  }

  // ── Storage Read / Write Internals ─────────────────────────────────────────

  _parseStorageId(storageId) {
    const idx = String(storageId || "").indexOf(":");
    if (idx <= 0) throw new Error(`Invalid storageId: "${storageId}"`);
    return {
      kind: storageId.slice(0, idx),
      relPath: assertSafeRelPath(storageId.slice(idx + 1)),
    };
  }

  async _loadStorageEntries(serial, pkg, mode, storageId, { forceRefresh = false } = {}) {
    const { kind, relPath } = this._parseStorageId(storageId);

    if (kind === "async-storage") {
      const localDb = await this._pullSqliteBundle(serial, pkg, mode, relPath, { force: forceRefresh });
      const entries = sqliteEngine.readRkStorageEntries(localDb);
      return {
        kind,
        relPath,
        localDb,
        entries,
        encrypted: false,
        locked: false,
        readOnly: false,
        requiresRestartOnWrite: false,
        storageMeta: {
          id: storageId,
          adapterId: "async-storage",
          adapterName: "AsyncStorage",
          name: path.posix.basename(relPath),
          capabilities: { supportedTypes: ["string"], supportsClear: true, supportsDelete: true, supportsUnlock: false },
        },
      };
    }

    if (kind === "shared-prefs") {
      const xmlBuf = await this._readSandboxFile(serial, pkg, mode, relPath);
      const rawEntries = parsers.parseSharedPrefsXml(xmlBuf.toString("utf8"));
      const encrypted = parsers.isEncryptedSharedPrefs(path.posix.basename(relPath), rawEntries);
      const entries = encrypted
        ? rawEntries
            .filter((e) => !String(e.key).includes("__androidx_security_crypto_encrypted_prefs"))
            .map((e) => ({
              key: e.key,
              type: "encrypted",
              value: "Encrypted (Android Keystore)",
              preview: "Encrypted (Android Keystore)",
              valueSize: Buffer.byteLength(String(e.value ?? ""), "utf8"),
              meta: { readOnly: true, xmlTag: e.meta?.xmlTag },
            }))
        : rawEntries;
      return {
        kind,
        relPath,
        entries,
        encrypted,
        locked: false,
        readOnly: encrypted,
        requiresRestartOnWrite: true,
        storageMeta: {
          id: storageId,
          adapterId: encrypted ? "secure-store" : "shared-preferences",
          adapterName: encrypted ? "SecureStore / Encrypted" : "SharedPreferences",
          name: path.posix.basename(relPath).replace(/\.xml$/i, ""),
          capabilities: {
            supportedTypes: encrypted ? [] : ["string", "number", "boolean"],
            supportsClear: !encrypted,
            supportsDelete: !encrypted,
            supportsUnlock: false,
          },
        },
      };
    }

    if (kind === "mmkv") {
      const crcRel = `${relPath}.crc`;
      const dataBuf = await this._readSandboxFile(serial, pkg, mode, relPath);
      const crcBuf = await this._readSandboxFile(serial, pkg, mode, crcRel).catch(() => null);
      const encKey = this.encryptionKeys.get(`${serial}:${pkg}:${storageId}`) || null;
      const parsed = parsers.parseMmkvFile(dataBuf, crcBuf, { encryptionKey: encKey });
      return {
        kind,
        relPath,
        crcRel,
        crcBuf,
        rawMap: parsed.rawMap,
        entries: parsed.entries,
        encrypted: parsed.encrypted,
        locked: parsed.locked,
        error: parsed.error || null,
        readOnly: parsed.locked,
        requiresRestartOnWrite: true,
        storageMeta: {
          id: storageId,
          adapterId: "mmkv",
          adapterName: "MMKV",
          name: path.posix.basename(relPath),
          capabilities: {
            supportedTypes: ["string", "number", "boolean", "buffer"],
            supportsClear: !parsed.locked,
            supportsDelete: !parsed.locked,
            supportsUnlock: parsed.encrypted,
          },
        },
      };
    }

    if (kind === "datastore") {
      const pbBuf = await this._readSandboxFile(serial, pkg, mode, relPath);
      const entries = parsers.parseDataStorePb(pbBuf);
      return {
        kind,
        relPath,
        entries,
        encrypted: false,
        locked: false,
        readOnly: false,
        requiresRestartOnWrite: true,
        storageMeta: {
          id: storageId,
          adapterId: "datastore",
          adapterName: "Jetpack DataStore",
          name: path.posix.basename(relPath).replace(/\.preferences_pb$/i, ""),
          capabilities: {
            supportedTypes: ["string", "number", "boolean", "buffer"],
            supportsClear: true,
            supportsDelete: true,
            supportsUnlock: false,
          },
        },
      };
    }

    throw new Error(`Unsupported Android storage kind: "${kind}"`);
  }

  async _persistStorageEntries(serial, pkg, mode, loaded, nextEntries, { mutatedKey, mutatedEntry, deletedKey, clearAll } = {}) {
    if (loaded.readOnly) {
      throw new Error("This storage is read-only or locked.");
    }

    if (loaded.kind === "async-storage") {
      const localDb = await this._pullSqliteBundle(serial, pkg, mode, loaded.relPath, { force: true });
      if (clearAll) {
        sqliteEngine.clearRkStorage(localDb);
      } else if (deletedKey !== undefined) {
        sqliteEngine.deleteRkStorageEntry(localDb, deletedKey);
      } else if (mutatedKey !== undefined) {
        sqliteEngine.writeRkStorageEntry(localDb, mutatedKey, mutatedEntry.value);
      } else {
        sqliteEngine.clearRkStorage(localDb);
        for (const e of nextEntries) {
          sqliteEngine.writeRkStorageEntry(localDb, e.key, e.value);
        }
      }
      await this._pushSqliteBundleBack(serial, pkg, mode, loaded.relPath, localDb);
      return { ok: true, requiresRestart: false };
    }

    if (loaded.kind === "shared-prefs") {
      const xml = parsers.serializeSharedPrefsXml(nextEntries);
      await this._writeSandboxFile(serial, pkg, mode, loaded.relPath, Buffer.from(xml, "utf8"));
      this.discoveryCache.delete(`${serial}:${pkg}`);
      return { ok: true, requiresRestart: true };
    }

    if (loaded.kind === "mmkv") {
      const encKey = this.encryptionKeys.get(`${serial}:${pkg}:${loaded.storageMeta.id}`) || null;
      const rawMap = new Map(loaded.rawMap || []);
      if (clearAll) {
        rawMap.clear();
      } else if (deletedKey !== undefined) {
        rawMap.delete(deletedKey);
      } else if (mutatedKey !== undefined) {
        rawMap.set(mutatedKey, parsers.encodeMmkvRawValue(mutatedEntry.type, mutatedEntry.value, mutatedEntry.meta?.mmkvEncoding));
      } else {
        rawMap.clear();
        for (const e of nextEntries) {
          rawMap.set(e.key, parsers.encodeMmkvRawValue(e.type, e.value, e.meta?.mmkvEncoding));
        }
      }
      const { dataBuf, crcBuf } = parsers.serializeMmkvFile(rawMap, loaded.crcBuf, { encryptionKey: encKey });
      await this._writeSandboxFile(serial, pkg, mode, loaded.relPath, dataBuf);
      await this._writeSandboxFile(serial, pkg, mode, loaded.crcRel, crcBuf);
      this.discoveryCache.delete(`${serial}:${pkg}`);
      return { ok: true, requiresRestart: true };
    }

    if (loaded.kind === "datastore") {
      const pbBuf = parsers.serializeDataStorePb(nextEntries);
      await this._writeSandboxFile(serial, pkg, mode, loaded.relPath, pbBuf);
      this.discoveryCache.delete(`${serial}:${pkg}`);
      return { ok: true, requiresRestart: true };
    }

    throw new Error(`Cannot persist storage kind: ${loaded.kind}`);
  }

  // ── Unified Action Dispatcher ──────────────────────────────────────────────

  async handleAction(serial, args = {}) {
    const action = args.action || "discover";

    if (action === "copy_clipboard") {
      const text = String(args.text ?? "");
      await runRawSpawn("pbcopy", [], { stdinBuf: Buffer.from(text, "utf8"), timeoutMs: 5000 });
      return { ok: true, copied: text.length };
    }

    if (action === "list_apps") {
      const target = await this._resolveTargetApp(serial, args.packageName);
      return { ok: true, platform: "android", ...target };
    }

    if (action === "discover") {
      return this.discover(serial, {
        packageName: args.packageName,
        forceRefresh: Boolean(args.forceRefresh),
      });
    }

    const target = await this._resolveTargetApp(serial, args.packageName);
    if (!target.packageName) {
      throw new Error("No target Android app selected or running.");
    }
    const pkg = target.packageName;

    if (action === "restart_app") {
      await this.android.appControl(serial, { action: "stop", packageName: pkg }).catch(() => {});
      await this.android.appControl(serial, { action: "launch", packageName: pkg });
      this.discoveryCache.delete(`${serial}:${pkg}`);
      return { ok: true, restarted: pkg };
    }

    const mode = await this._detectAccessMode(serial, pkg);

    // ── SQLite Actions ───────────────────────────────────────────────────────
    if (action.startsWith("sqlite_")) {
      const dbRel = assertSafeRelPath(args.databaseId || args.dbId);
      const isMutation = [
        "sqlite_update_row",
        "sqlite_insert_row",
        "sqlite_delete_row",
        "sqlite_drop_entity",
        "sqlite_drop_all",
      ].includes(action);

      const localDb = await this._pullSqliteBundle(serial, pkg, mode, dbRel, {
        force: Boolean(args.forceRefresh) || isMutation || (action === "sqlite_query" && !args.readOnly),
      });

      if (action === "sqlite_inspect") {
        const res = sqliteEngine.inspectDatabase(localDb, { includeRowCounts: args.includeRowCounts !== false });
        return { ok: true, databaseId: dbRel, packageName: pkg, ...res };
      }
      if (action === "sqlite_structure") {
        const res = sqliteEngine.inspectEntityStructure(localDb, args.schema || "main", args.entity);
        return { ok: true, databaseId: dbRel, packageName: pkg, structure: res };
      }
      if (action === "sqlite_browse") {
        const res = sqliteEngine.browseEntity(localDb, args);
        return { ok: true, databaseId: dbRel, packageName: pkg, ...res };
      }
      if (action === "sqlite_export") {
        const res = sqliteEngine.exportEntity(localDb, args);
        return { ok: true, databaseId: dbRel, packageName: pkg, ...res };
      }
      if (action === "sqlite_query") {
        const res = sqliteEngine.executeScript(localDb, args.sql, {
          readOnly: Boolean(args.readOnly),
          params: args.params,
          maxRowsPerResult: args.maxRows,
        });
        if (res.mutated) {
          await this._pushSqliteBundleBack(serial, pkg, mode, dbRel, localDb);
        }
        return { ...res, databaseId: dbRel, packageName: pkg, requiresRestart: res.mutated };
      }
      if (action === "sqlite_update_row") {
        const res = sqliteEngine.updateRow(localDb, args);
        if (res.mutated) await this._pushSqliteBundleBack(serial, pkg, mode, dbRel, localDb);
        return { ...res, databaseId: dbRel, packageName: pkg, requiresRestart: res.mutated };
      }
      if (action === "sqlite_insert_row") {
        const res = sqliteEngine.insertRow(localDb, args);
        if (res.mutated) await this._pushSqliteBundleBack(serial, pkg, mode, dbRel, localDb);
        return { ...res, databaseId: dbRel, packageName: pkg, requiresRestart: res.mutated };
      }
      if (action === "sqlite_delete_row") {
        const res = sqliteEngine.deleteRow(localDb, args);
        if (res.mutated) await this._pushSqliteBundleBack(serial, pkg, mode, dbRel, localDb);
        return { ...res, databaseId: dbRel, packageName: pkg, requiresRestart: res.mutated };
      }
      if (action === "sqlite_drop_entity") {
        const res = sqliteEngine.dropEntity(localDb, args);
        if (res.mutated) await this._pushSqliteBundleBack(serial, pkg, mode, dbRel, localDb);
        return { ...res, databaseId: dbRel, packageName: pkg, requiresRestart: res.mutated };
      }
      if (action === "sqlite_drop_all") {
        const res = sqliteEngine.dropAllEntities(localDb, args);
        if (res.mutated) await this._pushSqliteBundleBack(serial, pkg, mode, dbRel, localDb);
        return { ...res, databaseId: dbRel, packageName: pkg, requiresRestart: res.mutated };
      }
      throw new Error(`Unknown SQLite action: ${action}`);
    }

    // ── Storage Actions ──────────────────────────────────────────────────────
    if (action === "storage_unlock") {
      const storageId = String(args.storageId || "");
      const key = String(args.encryptionKey || "");
      if (!key) throw new Error("Please enter an encryption key.");
      const mapKey = `${serial}:${pkg}:${storageId}`;
      this.encryptionKeys.set(mapKey, key);
      const loaded = await this._loadStorageEntries(serial, pkg, mode, storageId, { forceRefresh: true });
      if (loaded.locked) {
        this.encryptionKeys.delete(mapKey);
        throw new Error(loaded.error || "Failed to decrypt MMKV file with that key.");
      }
      this.discoveryCache.delete(`${serial}:${pkg}`);
      return {
        ok: true,
        storageId,
        unlocked: true,
        entryCount: loaded.entries.length,
      };
    }

    if (action === "storage_lock") {
      const storageId = String(args.storageId || "");
      this.encryptionKeys.delete(`${serial}:${pkg}:${storageId}`);
      this.discoveryCache.delete(`${serial}:${pkg}`);
      return { ok: true, storageId, locked: true };
    }

    const storageId = String(args.storageId || "");
    const loaded = await this._loadStorageEntries(serial, pkg, mode, storageId, {
      forceRefresh: Boolean(args.forceRefresh),
    });

    if (action === "storage_list") {
      const page = parsers.paginateStorageEntries(loaded.entries, args);
      return {
        ok: true,
        packageName: pkg,
        storage: loaded.storageMeta,
        encrypted: loaded.encrypted,
        locked: loaded.locked,
        readOnly: loaded.readOnly,
        requiresRestartOnWrite: loaded.requiresRestartOnWrite,
        error: loaded.error || null,
        ...page,
      };
    }

    if (action === "storage_get") {
      const key = String(args.key ?? "");
      const found = loaded.entries.find((e) => e.key === key);
      if (!found) throw new Error(`Key "${key}" not found in storage.`);
      return {
        ok: true,
        packageName: pkg,
        storageId,
        entry: {
          ...found,
          valueSize: parsers.toStorageEntryPreview(found).valueSize,
        },
      };
    }

    if (action === "storage_set") {
      const key = String(args.key ?? "");
      if (!key) throw new Error("Storage key cannot be empty.");
      const type = args.type || "string";
      const supported = loaded.storageMeta.capabilities?.supportedTypes || [];
      if (supported.length > 0 && !supported.includes(type)) {
        throw new Error(`Storage "${loaded.storageMeta.adapterName}" does not support type "${type}". Supported: ${supported.join(", ")}`);
      }
      const existingIdx = loaded.entries.findIndex((e) => e.key === key);
      const nextEntry = {
        key,
        type,
        value: type === "buffer" ? parsers.normalizeBufferValue(args.value) : type === "number" ? Number(args.value) : type === "boolean" ? Boolean(args.value) : String(args.value ?? ""),
        meta: args.meta || (existingIdx >= 0 ? loaded.entries[existingIdx].meta : undefined),
      };
      const nextEntries = [...loaded.entries];
      if (existingIdx >= 0) nextEntries[existingIdx] = nextEntry;
      else nextEntries.push(nextEntry);
      const res = await this._persistStorageEntries(serial, pkg, mode, loaded, nextEntries, {
        mutatedKey: key,
        mutatedEntry: nextEntry,
      });
      return { ...res, storageId, key, type };
    }

    if (action === "storage_delete") {
      const key = String(args.key ?? "");
      const nextEntries = loaded.entries.filter((e) => e.key !== key);
      const res = await this._persistStorageEntries(serial, pkg, mode, loaded, nextEntries, { deletedKey: key });
      return { ...res, storageId, deletedKey: key };
    }

    if (action === "storage_clear") {
      const res = await this._persistStorageEntries(serial, pkg, mode, loaded, [], { clearAll: true });
      return { ...res, storageId, cleared: true };
    }

    if (action === "storage_export_snapshot") {
      const snapshot = parsers.buildStorageSnapshotV1({
        storage: {
          adapterId: loaded.storageMeta.adapterId,
          storageId,
          adapterName: loaded.storageMeta.adapterName,
          storageName: loaded.storageMeta.name,
          capabilities: loaded.storageMeta.capabilities,
        },
        entries: loaded.entries,
      });
      return {
        ok: true,
        storageId,
        filename: `${loaded.storageMeta.name.replace(/[^a-zA-Z0-9._-]+/g, "_")}-snapshot.json`,
        snapshot,
      };
    }

    if (action === "storage_import_snapshot") {
      const parsed = parsers.parseStorageSnapshotV1(args.snapshot);
      if (!parsed.ok) {
        throw new Error(`Invalid Rozenite Snapshot V1: ${parsed.errors.join("; ")}`);
      }
      const modeOpt = args.mode === "replace" ? "replace" : "merge";
      const supported = new Set(loaded.storageMeta.capabilities?.supportedTypes || ["string"]);
      const map = new Map();
      if (modeOpt === "merge") {
        for (const e of loaded.entries) map.set(e.key, e);
      }
      let importedCount = 0;
      let skippedCount = 0;
      for (const item of parsed.snapshot.entries) {
        if (!supported.has(item.type)) {
          // Convert to string if target storage only supports strings (e.g. AsyncStorage)
          if (supported.has("string")) {
            map.set(item.key, {
              key: item.key,
              type: "string",
              value: item.type === "buffer" ? Buffer.from(item.value).toString("base64") : String(item.value),
            });
            importedCount++;
          } else {
            skippedCount++;
          }
        } else {
          map.set(item.key, item);
          importedCount++;
        }
      }
      const res = await this._persistStorageEntries(serial, pkg, mode, loaded, Array.from(map.values()));
      return {
        ...res,
        storageId,
        mode: modeOpt,
        importedCount,
        skippedCount,
        totalCount: map.size,
      };
    }

    throw new Error(`Unsupported data inspector action: ${action}`);
  }

  dispose() {
    this.dbPullCache.clear();
    this.encryptionKeys.clear();
    this.discoveryCache.clear();
    fs.rm(this.cacheDir, { recursive: true, force: true }).catch(() => {});
  }
}
