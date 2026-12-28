import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import * as sqliteEngine from "./sqlite_engine.mjs";
import * as parsers from "./storage_parsers.mjs";

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  "SplashBoard",
  "Saved Application State",
  "Cookies",
  "HTTPStorages",
  "Snapshots",
  "SystemData",
  "com.apple.nsurlsessiond",
  "com.apple.dyld",
]);

function isAuxiliarySqliteFile(name) {
  return /(-wal|-shm|-journal|-mj[0-9a-f]+)$/i.test(name);
}

function isLikelySqliteExtension(name) {
  return /\.(db|sqlite|sqlite3|db3|s3db)$/i.test(name);
}

function classifyIosSqliteSource(relPath, containerLabel) {
  const lower = relPath.toLowerCase();
  if (containerLabel && containerLabel !== "data") return `App Group (${containerLabel})`;
  if (lower.includes("exponentexperiencedata") || lower.includes("/sqlite/")) return "Expo SQLite";
  if (lower.includes("localdatabase") || lower.includes("webkit") || lower.includes("websitedata")) return "WebKit / WebView";
  if (lower.includes("watermelon")) return "WatermelonDB";
  if (lower.includes("coredata") || lower.endsWith(".sqlite")) return "CoreData / SQLite";
  return "SQLite";
}

async function runCmd(bin, args, { timeout = 15_000, stdin = null } = {}) {
  if (stdin !== null && stdin !== undefined) {
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ["pipe", "pipe", "pipe"] });
      const out = [];
      const err = [];
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        reject(new Error(`Timed out: ${bin} ${args.join(" ")}`));
      }, timeout);
      child.stdout.on("data", (c) => out.push(c));
      child.stderr.on("data", (c) => err.push(c));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
        } else {
          reject(new Error(Buffer.concat(err).toString("utf8").trim() || `${bin} exited with code ${code}`));
        }
      });
      child.stdin.write(Buffer.isBuffer(stdin) ? stdin : Buffer.from(String(stdin), "utf8"));
      child.stdin.end();
    });
  }
  return execFileAsync(bin, args, { timeout, maxBuffer: 32 * 1024 * 1024 });
}

async function readPlistAsJson(plistPath) {
  try {
    const { stdout } = await runCmd("/usr/bin/plutil", ["-convert", "json", "-o", "-", plistPath], { timeout: 8000 });
    return JSON.parse(stdout);
  } catch {
    return {};
  }
}

async function writePlistFromJson(plistPath, obj) {
  const jsonStr = JSON.stringify(obj);
  await runCmd("/usr/bin/plutil", ["-convert", "binary1", "-o", plistPath, "-"], {
    timeout: 8000,
    stdin: jsonStr,
  });
}

async function walkDirectory(rootDir, maxDepth = 5) {
  const results = [];
  const walk = async (curDir, relPrefix, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await fs.readdir(curDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".DS_Store") || SKIP_DIRS.has(ent.name)) continue;
      const fullPath = path.join(curDir, ent.name);
      const relPath = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (ent.name === "RCTAsyncLocalStorage_V1") {
          results.push({ type: "async-storage-dir", fullPath, relPath, name: ent.name });
          continue;
        }
        await walk(fullPath, relPath, depth + 1);
      } else if (ent.isFile()) {
        try {
          const st = await fs.stat(fullPath);
          results.push({ type: "file", fullPath, relPath, name: ent.name, sizeBytes: st.size, mtimeMs: st.mtimeMs });
        } catch {
          // skip disappearing files
        }
      }
    }
  };
  await walk(rootDir, "", 0);
  return results;
}

function readIosKeychainMetadata(udid, bundleId) {
  const kcPath = path.join(
    os.homedir(),
    "Library/Developer/CoreSimulator/Devices",
    udid,
    "data/Library/Keychains/keychain-2-debug.db"
  );
  try {
    const res = sqliteEngine.executeScript(
      kcPath,
      `SELECT 'genp' AS cls, svce, acct, agrp, labl, cdat, mdat, length(data) AS dataLen FROM genp
       UNION ALL
       SELECT 'inet' AS cls, srvr AS svce, acct, agrp, labl, cdat, mdat, length(data) AS dataLen FROM inet`,
      { readOnly: true, maxRowsPerResult: 2000 }
    );
    const rows = res.completedResults?.[0]?.rows || [];
    const bidLower = String(bundleId || "").toLowerCase();
    const matched = rows.filter((r) => {
      const agrp = String(r.agrp || "").toLowerCase();
      const svce = String(r.svce || "").toLowerCase();
      return (bidLower && (agrp.includes(bidLower) || svce.includes(bidLower))) || (!bidLower && agrp);
    });
    return matched.map((r, i) => {
      const service = String(r.svce || r.cls || "item");
      const account = String(r.acct || `#${i}`);
      const key = service && account ? `${service} :: ${account}` : service || account;
      const metaParts = [];
      if (r.agrp) metaParts.push(`agrp=${r.agrp}`);
      if (r.labl) metaParts.push(`label=${r.labl}`);
      return {
        key,
        type: "encrypted",
        value: `Encrypted (iOS Keychain · ${r.cls || "genp"}${metaParts.length ? ` · ${metaParts.join(", ")}` : ""})`,
        preview: `Encrypted (iOS Keychain · ${r.cls || "genp"}${r.dataLen ? ` · ${r.dataLen} B` : ""})`,
        valueSize: Number(r.dataLen || 0),
        meta: {
          readOnly: true,
          keychainClass: r.cls,
          service: r.svce || "",
          account: r.acct || "",
          accessGroup: r.agrp || "",
          label: r.labl || "",
        },
      };
    });
  } catch {
    return [];
  }
}

export class IosDataInspector {
  constructor(simManager) {
    this.sim = simManager;
    this.encryptionKeys = new Map(); // `${udid}:${bundleId}:${storageId}` -> string
    this.pathIndex = new Map(); // `${udid}:${bundleId}` -> { dbMap: Map<id, fullPath>, storageMap: Map<id, descriptor> }
  }

  async _resolveTargetApp(udid, requestedBundleId) {
    const [apps, running] = await Promise.all([
      this.sim.listApps(udid, { includeSystem: false }).catch(() => []),
      this.sim.getRunningAppPids(udid).catch(() => ({ byBundleId: new Map(), byProcess: new Map() })),
    ]);

    const appList = apps
      .map((a) => {
        const id = a.bundleId || a.CFBundleIdentifier || a.id;
        const name = a.name || a.displayName || a.CFBundleDisplayName || a.CFBundleName || id?.split(".").pop();
        const isRunning = Boolean(running.byBundleId?.has?.(id));
        return {
          id,
          name,
          running: isRunning,
          foreground: isRunning,
        };
      })
      .filter((a) => Boolean(a.id))
      .sort((a, b) => Number(b.running) - Number(a.running) || a.name.localeCompare(b.name));

    const firstRunning = appList.find((a) => a.running)?.id || null;
    const req = String(requestedBundleId || "").trim();
    let chosen = null;
    if (req && req !== "auto" && req !== "__foreground__") {
      chosen = req;
    } else if (firstRunning) {
      chosen = firstRunning;
    } else if (appList.length > 0) {
      chosen = appList[0].id;
    }

    return {
      packageName: chosen,
      appName: appList.find((a) => a.id === chosen)?.name || chosen?.split(".").pop() || null,
      foregroundApp: firstRunning,
      apps: appList,
    };
  }

  async _getContainers(udid, bundleId) {
    const containers = [];
    try {
      const { stdout } = await runCmd("xcrun", ["simctl", "get_app_container", udid, bundleId, "data"], {
        timeout: 8000,
      });
      const dataPath = stdout.trim();
      if (dataPath) containers.push({ label: "data", path: dataPath });
    } catch (err) {
      throw new Error(`Could not resolve iOS data container for "${bundleId}": ${err?.message || err}`);
    }

    // Optional App Groups containers
    try {
      const { stdout } = await runCmd("xcrun", ["simctl", "get_app_container", udid, bundleId, "groups"], {
        timeout: 8000,
      });
      for (const line of stdout.split(/\r?\n/)) {
        const m = /^(\S+)\s+(.+)$/.exec(line.trim());
        if (m) {
          containers.push({ label: m[1], path: m[2].trim() });
        }
      }
    } catch {
      // No app groups configured — normal
    }
    return containers;
  }

  async discover(udid, { packageName } = {}) {
    const target = await this._resolveTargetApp(udid, packageName);
    if (!target.packageName) {
      return {
        ok: true,
        platform: "ios",
        packageName: null,
        appName: null,
        accessMode: "apfs",
        accessError: "No user app installed on this iOS Simulator. Install or launch an app to inspect its SQLite & Storage data.",
        apps: target.apps,
        foregroundApp: target.foregroundApp,
        databases: [],
        storages: [],
        revision: String(Date.now()),
      };
    }

    const bundleId = target.packageName;
    let containers;
    try {
      containers = await this._getContainers(udid, bundleId);
    } catch (err) {
      return {
        ok: false,
        platform: "ios",
        packageName: bundleId,
        appName: target.appName,
        accessMode: "apfs",
        accessError: err.message,
        apps: target.apps,
        foregroundApp: target.foregroundApp,
        databases: [],
        storages: [],
        revision: String(Date.now()),
      };
    }

    const databases = [];
    const storages = [];
    const dbMap = new Map();
    const storageMap = new Map();
    const revParts = [];

    for (const c of containers) {
      const items = await walkDirectory(c.path, 6);
      const fileFullSet = new Set(items.filter((x) => x.type === "file").map((x) => x.fullPath));

      for (const item of items) {
        const idPrefix = c.label === "data" ? "" : `group:${c.label}/`;

        // 1. iOS AsyncStorage (`RCTAsyncLocalStorage_V1` directory)
        if (item.type === "async-storage-dir") {
          const storageId = `async-storage:${idPrefix}${item.relPath}`;
          let entryCount = 0;
          try {
            const entries = await parsers.readIosAsyncStorageDir(item.fullPath);
            entryCount = entries.length;
          } catch {
            entryCount = 0;
          }
          const desc = {
            id: storageId,
            kind: "async-storage",
            fullPath: item.fullPath,
            adapterId: "async-storage",
            adapterName: "AsyncStorage",
            name: c.label === "data" ? "RCTAsyncLocalStorage_V1" : `${c.label} AsyncStorage`,
            path: `${idPrefix}${item.relPath}`,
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
          };
          storages.push(desc);
          storageMap.set(storageId, desc);
          revParts.push(`${storageId}:${entryCount}`);
          continue;
        }

        if (item.type !== "file") continue;
        revParts.push(`${idPrefix}${item.relPath}:${item.sizeBytes}:${Math.trunc(item.mtimeMs)}`);

        if (isAuxiliarySqliteFile(item.name)) continue;

        // 2. UserDefaults Plist (`Library/Preferences/*.plist`)
        if (item.relPath.startsWith("Library/Preferences/") && item.name.endsWith(".plist")) {
          const domain = item.name.replace(/\.plist$/i, "");
          const isMainDomain = c.label === "data" && domain === bundleId;
          const storageId = `user-defaults:${idPrefix}${item.relPath}`;
          const obj = await readPlistAsJson(item.fullPath);
          const entries = parsers.normalizeUserDefaultsObject(obj);
          const desc = {
            id: storageId,
            kind: "user-defaults",
            fullPath: item.fullPath,
            domain,
            isMainDomain,
            adapterId: "user-defaults",
            adapterName: "UserDefaults",
            name: isMainDomain ? "Standard UserDefaults" : domain,
            path: `${idPrefix}${item.relPath}`,
            entryCount: entries.length,
            readOnly: false,
            encrypted: false,
            locked: false,
            requiresRestartOnWrite: !isMainDomain,
            capabilities: {
              supportedTypes: ["string", "number", "boolean"],
              supportsClear: true,
              supportsDelete: true,
              supportsUnlock: false,
            },
          };
          storages.push(desc);
          storageMap.set(storageId, desc);
          continue;
        }

        // 3. MMKV (`mmkv/<id>` files, excluding `.crc`)
        if (/(?:^|\/)mmkv\/[^/]+$/i.test(item.relPath) && !item.name.endsWith(".crc")) {
          const crcPath = `${item.fullPath}.crc`;
          const storageId = `mmkv:${idPrefix}${item.relPath}`;
          const encKey = this.encryptionKeys.get(`${udid}:${bundleId}:${storageId}`) || null;
          let entryCount = null;
          let encrypted = false;
          let locked = false;
          try {
            const dataBuf = await fs.readFile(item.fullPath);
            const crcBuf = fileFullSet.has(crcPath) ? await fs.readFile(crcPath).catch(() => null) : null;
            const parsed = parsers.parseMmkvFile(dataBuf, crcBuf, { encryptionKey: encKey });
            encrypted = parsed.encrypted;
            locked = parsed.locked;
            entryCount = locked ? null : parsed.entries.length;
          } catch {
            entryCount = null;
          }
          const desc = {
            id: storageId,
            kind: "mmkv",
            fullPath: item.fullPath,
            crcPath,
            adapterId: "mmkv",
            adapterName: "MMKV",
            name: item.name,
            path: `${idPrefix}${item.relPath}`,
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
          };
          storages.push(desc);
          storageMap.set(storageId, desc);
          continue;
        }

        // 4. SQLite Databases (extension OR 16-byte magic header check)
        if (
          item.sizeBytes >= 100 &&
          !item.name.endsWith(".plist") &&
          !item.name.endsWith(".png") &&
          !item.name.endsWith(".jpg") &&
          !item.name.endsWith(".json")
        ) {
          const isDb = isLikelySqliteExtension(item.name)
            ? await sqliteEngine.isSqliteFile(item.fullPath)
            : !/\.(txt|log|xml|css|js|html|ttf|otf|woff2?|mp4|mp3|wav|pdf|zip|gz)$/i.test(item.name) &&
              (await sqliteEngine.isSqliteFile(item.fullPath));
          if (isDb) {
            const dbId = `${idPrefix}${item.relPath}`;
            databases.push({
              id: dbId,
              name: item.name,
              path: dbId,
              sourceLabel: classifyIosSqliteSource(item.relPath, c.label),
              sizeBytes: item.sizeBytes,
              mtimeMs: item.mtimeMs,
              hasWal: fileFullSet.has(`${item.fullPath}-wal`),
              hasShm: fileFullSet.has(`${item.fullPath}-shm`),
              readOnly: false,
            });
            dbMap.set(dbId, item.fullPath);
          }
        }
      }
    }

    // Ensure Standard UserDefaults entry appears even before first plist write if empty? Only if exists,
    // or show Keychain metadata if any rows match this app's bundleId!
    const kcEntries = readIosKeychainMetadata(udid, bundleId);
    if (kcEntries.length > 0) {
      const kcId = `keychain:${bundleId}`;
      const kcDesc = {
        id: kcId,
        kind: "keychain",
        adapterId: "keychain",
        adapterName: "iOS Keychain",
        name: "App Keychain",
        path: "Library/Keychains/keychain-2-debug.db",
        entryCount: kcEntries.length,
        readOnly: true,
        encrypted: true,
        locked: false,
        requiresRestartOnWrite: false,
        capabilities: {
          supportedTypes: [],
          supportsClear: false,
          supportsDelete: false,
          supportsUnlock: false,
        },
        note: "Keychain metadata (service, account, access group) is readable; secret values remain encrypted by iOS Keychain.",
      };
      storages.push(kcDesc);
      storageMap.set(kcId, kcDesc);
    }

    databases.sort((a, b) => a.name.localeCompare(b.name));
    const adapterOrder = { "async-storage": 0, mmkv: 1, "user-defaults": 2, keychain: 3 };
    storages.sort(
      (a, b) => (adapterOrder[a.adapterId] ?? 9) - (adapterOrder[b.adapterId] ?? 9) || a.name.localeCompare(b.name)
    );

    this.pathIndex.set(`${udid}:${bundleId}`, { dbMap, storageMap });

    const revHash = crypto.createHash("sha1").update(revParts.join("|")).digest("hex").slice(0, 12);

    return {
      ok: true,
      platform: "ios",
      packageName: bundleId,
      appName: target.appName,
      accessMode: "apfs",
      accessError: null,
      apps: target.apps,
      foregroundApp: target.foregroundApp,
      databases,
      storages: storages.map(({ fullPath, crcPath, ...pub }) => pub),
      revision: revHash,
    };
  }

  async _ensureIndex(udid, bundleId) {
    const key = `${udid}:${bundleId}`;
    let idx = this.pathIndex.get(key);
    if (!idx) {
      await this.discover(udid, { packageName: bundleId });
      idx = this.pathIndex.get(key);
    }
    if (!idx) throw new Error(`App "${bundleId}" container index unavailable.`);
    return idx;
  }

  async _loadStorage(udid, bundleId, storageId) {
    const idx = await this._ensureIndex(udid, bundleId);
    const desc = idx.storageMap.get(storageId);
    if (!desc) throw new Error(`Storage "${storageId}" not found for "${bundleId}".`);

    if (desc.kind === "async-storage") {
      const entries = await parsers.readIosAsyncStorageDir(desc.fullPath);
      return { desc, entries, encrypted: false, locked: false, readOnly: false };
    }

    if (desc.kind === "user-defaults") {
      const obj = await readPlistAsJson(desc.fullPath);
      const entries = parsers.normalizeUserDefaultsObject(obj);
      return { desc, obj, entries, encrypted: false, locked: false, readOnly: false };
    }

    if (desc.kind === "mmkv") {
      const dataBuf = await fs.readFile(desc.fullPath);
      const crcBuf = await fs.readFile(desc.crcPath).catch(() => null);
      const encKey = this.encryptionKeys.get(`${udid}:${bundleId}:${storageId}`) || null;
      const parsed = parsers.parseMmkvFile(dataBuf, crcBuf, { encryptionKey: encKey });
      return {
        desc,
        crcBuf,
        rawMap: parsed.rawMap,
        entries: parsed.entries,
        encrypted: parsed.encrypted,
        locked: parsed.locked,
        error: parsed.error || null,
        readOnly: parsed.locked,
      };
    }

    if (desc.kind === "keychain") {
      const entries = readIosKeychainMetadata(udid, bundleId);
      return { desc, entries, encrypted: true, locked: false, readOnly: true };
    }

    throw new Error(`Unsupported iOS storage kind: ${desc.kind}`);
  }

  async _writeUserDefaultsEntry(udid, desc, key, type, value) {
    if (desc.isMainDomain) {
      // Write live via simctl spawn defaults write so cfprefsd reflects change immediately!
      if (type === "boolean") {
        await runCmd("xcrun", ["simctl", "spawn", udid, "defaults", "write", desc.domain, key, "-bool", value ? "YES" : "NO"]);
        return { ok: true, requiresRestart: false };
      }
      if (type === "number") {
        const n = Number(value);
        const flag = Number.isInteger(n) ? "-int" : "-float";
        await runCmd("xcrun", ["simctl", "spawn", udid, "defaults", "write", desc.domain, key, flag, String(n)]);
        return { ok: true, requiresRestart: false };
      }
      await runCmd("xcrun", ["simctl", "spawn", udid, "defaults", "write", desc.domain, key, "-string", String(value ?? "")]);
      return { ok: true, requiresRestart: false };
    }

    // App Group plist direct update via plutil
    const obj = await readPlistAsJson(desc.fullPath);
    obj[key] = type === "boolean" ? Boolean(value) : type === "number" ? Number(value) : String(value ?? "");
    await writePlistFromJson(desc.fullPath, obj);
    return { ok: true, requiresRestart: true };
  }

  async _deleteUserDefaultsEntry(udid, desc, key) {
    if (desc.isMainDomain) {
      await runCmd("xcrun", ["simctl", "spawn", udid, "defaults", "delete", desc.domain, key]).catch(() => {});
      return { ok: true, requiresRestart: false };
    }
    const obj = await readPlistAsJson(desc.fullPath);
    delete obj[key];
    await writePlistFromJson(desc.fullPath, obj);
    return { ok: true, requiresRestart: true };
  }

  async _clearUserDefaults(udid, desc) {
    if (desc.isMainDomain) {
      await runCmd("xcrun", ["simctl", "spawn", udid, "defaults", "delete", desc.domain]).catch(() => {});
      return { ok: true, requiresRestart: false };
    }
    await writePlistFromJson(desc.fullPath, {});
    return { ok: true, requiresRestart: true };
  }

  async handleAction(udid, args = {}) {
    const action = args.action || "discover";

    if (action === "copy_clipboard") {
      const text = String(args.text ?? "");
      await runCmd("pbcopy", [], { stdin: text, timeout: 5000 });
      return { ok: true, copied: text.length };
    }

    if (action === "list_apps") {
      const target = await this._resolveTargetApp(udid, args.packageName);
      return { ok: true, platform: "ios", ...target };
    }

    if (action === "discover") {
      return this.discover(udid, { packageName: args.packageName });
    }

    const target = await this._resolveTargetApp(udid, args.packageName);
    if (!target.packageName) {
      throw new Error("No target iOS app selected or installed.");
    }
    const bundleId = target.packageName;

    if (action === "restart_app") {
      await this.sim.appControl(udid, { action: "terminate", bundleId }).catch(() => {});
      await this.sim.appControl(udid, { action: "launch", bundleId });
      return { ok: true, restarted: bundleId };
    }

    // ── SQLite Actions (direct APFS access — zero copy overhead!) ────────────
    if (action.startsWith("sqlite_")) {
      const dbKey = args.databaseId || args.dbId;
      const idx = await this._ensureIndex(udid, bundleId);
      const fullPath = idx.dbMap.get(dbKey);
      if (!fullPath) {
        throw new Error(`SQLite database "${dbKey}" not found for "${bundleId}".`);
      }

      if (action === "sqlite_inspect") {
        const res = sqliteEngine.inspectDatabase(fullPath, { includeRowCounts: args.includeRowCounts !== false });
        return { ok: true, databaseId: args.databaseId, packageName: bundleId, ...res };
      }
      if (action === "sqlite_structure") {
        const res = sqliteEngine.inspectEntityStructure(fullPath, args.schema || "main", args.entity);
        return { ok: true, databaseId: args.databaseId, packageName: bundleId, structure: res };
      }
      if (action === "sqlite_browse") {
        const res = sqliteEngine.browseEntity(fullPath, args);
        return { ok: true, databaseId: args.databaseId, packageName: bundleId, ...res };
      }
      if (action === "sqlite_export") {
        const res = sqliteEngine.exportEntity(fullPath, args);
        return { ok: true, databaseId: args.databaseId, packageName: bundleId, ...res };
      }
      if (action === "sqlite_query") {
        const res = sqliteEngine.executeScript(fullPath, args.sql, {
          readOnly: Boolean(args.readOnly),
          params: args.params,
          maxRowsPerResult: args.maxRows,
        });
        return { ...res, databaseId: args.databaseId, packageName: bundleId, requiresRestart: false };
      }
      if (action === "sqlite_update_row") {
        const res = sqliteEngine.updateRow(fullPath, args);
        return { ...res, databaseId: args.databaseId, packageName: bundleId, requiresRestart: false };
      }
      if (action === "sqlite_insert_row") {
        const res = sqliteEngine.insertRow(fullPath, args);
        return { ...res, databaseId: args.databaseId, packageName: bundleId, requiresRestart: false };
      }
      if (action === "sqlite_delete_row") {
        const res = sqliteEngine.deleteRow(fullPath, args);
        return { ...res, databaseId: args.databaseId, packageName: bundleId, requiresRestart: false };
      }
      if (action === "sqlite_drop_entity") {
        const res = sqliteEngine.dropEntity(fullPath, args);
        return { ...res, databaseId: args.databaseId, packageName: bundleId, requiresRestart: false };
      }
      if (action === "sqlite_drop_all") {
        const res = sqliteEngine.dropAllEntities(fullPath, args);
        return { ...res, databaseId: args.databaseId, packageName: bundleId, requiresRestart: false };
      }
      throw new Error(`Unknown SQLite action: ${action}`);
    }

    // ── Storage Actions ──────────────────────────────────────────────────────
    const storageId = String(args.storageId || "");

    if (action === "storage_unlock") {
      const key = String(args.encryptionKey || "");
      if (!key) throw new Error("Please enter an encryption key.");
      const mapKey = `${udid}:${bundleId}:${storageId}`;
      this.encryptionKeys.set(mapKey, key);
      const loaded = await this._loadStorage(udid, bundleId, storageId);
      if (loaded.locked) {
        this.encryptionKeys.delete(mapKey);
        throw new Error(loaded.error || "Failed to decrypt MMKV file with that key.");
      }
      return { ok: true, storageId, unlocked: true, entryCount: loaded.entries.length };
    }

    if (action === "storage_lock") {
      this.encryptionKeys.delete(`${udid}:${bundleId}:${storageId}`);
      return { ok: true, storageId, locked: true };
    }

    const loaded = await this._loadStorage(udid, bundleId, storageId);

    if (action === "storage_list") {
      const page = parsers.paginateStorageEntries(loaded.entries, args);
      const { fullPath, crcPath, ...pubDesc } = loaded.desc;
      return {
        ok: true,
        packageName: bundleId,
        storage: pubDesc,
        encrypted: loaded.encrypted,
        locked: loaded.locked,
        readOnly: loaded.readOnly,
        requiresRestartOnWrite: Boolean(loaded.desc.requiresRestartOnWrite),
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
        packageName: bundleId,
        storageId,
        entry: {
          ...found,
          valueSize: parsers.toStorageEntryPreview(found).valueSize,
        },
      };
    }

    if (action === "storage_set") {
      if (loaded.readOnly) throw new Error("This storage is read-only or locked.");
      const key = String(args.key ?? "");
      if (!key) throw new Error("Storage key cannot be empty.");
      const type = args.type || "string";
      const supported = loaded.desc.capabilities?.supportedTypes || [];
      if (supported.length > 0 && !supported.includes(type)) {
        throw new Error(`Storage "${loaded.desc.adapterName}" does not support type "${type}".`);
      }

      if (loaded.desc.kind === "async-storage") {
        await parsers.writeIosAsyncStorageEntry(loaded.desc.fullPath, key, args.value);
        return { ok: true, storageId, key, type, requiresRestart: false };
      }
      if (loaded.desc.kind === "user-defaults") {
        const res = await this._writeUserDefaultsEntry(udid, loaded.desc, key, type, args.value);
        return { ...res, storageId, key, type };
      }
      if (loaded.desc.kind === "mmkv") {
        const encKey = this.encryptionKeys.get(`${udid}:${bundleId}:${storageId}`) || null;
        const rawMap = new Map(loaded.rawMap || []);
        rawMap.set(key, parsers.encodeMmkvRawValue(type, args.value, args.meta?.mmkvEncoding));
        const { dataBuf, crcBuf } = parsers.serializeMmkvFile(rawMap, loaded.crcBuf, { encryptionKey: encKey });
        await fs.writeFile(loaded.desc.fullPath, dataBuf);
        await fs.writeFile(loaded.desc.crcPath, crcBuf);
        return { ok: true, storageId, key, type, requiresRestart: true };
      }
      throw new Error(`Cannot write to storage kind: ${loaded.desc.kind}`);
    }

    if (action === "storage_delete") {
      if (loaded.readOnly) throw new Error("This storage is read-only or locked.");
      const key = String(args.key ?? "");
      if (loaded.desc.kind === "async-storage") {
        await parsers.deleteIosAsyncStorageEntry(loaded.desc.fullPath, key);
        return { ok: true, storageId, deletedKey: key, requiresRestart: false };
      }
      if (loaded.desc.kind === "user-defaults") {
        const res = await this._deleteUserDefaultsEntry(udid, loaded.desc, key);
        return { ...res, storageId, deletedKey: key };
      }
      if (loaded.desc.kind === "mmkv") {
        const encKey = this.encryptionKeys.get(`${udid}:${bundleId}:${storageId}`) || null;
        const rawMap = new Map(loaded.rawMap || []);
        rawMap.delete(key);
        const { dataBuf, crcBuf } = parsers.serializeMmkvFile(rawMap, loaded.crcBuf, { encryptionKey: encKey });
        await fs.writeFile(loaded.desc.fullPath, dataBuf);
        await fs.writeFile(loaded.desc.crcPath, crcBuf);
        return { ok: true, storageId, deletedKey: key, requiresRestart: true };
      }
      throw new Error(`Cannot delete from storage kind: ${loaded.desc.kind}`);
    }

    if (action === "storage_clear") {
      if (loaded.readOnly) throw new Error("This storage is read-only or locked.");
      if (loaded.desc.kind === "async-storage") {
        await parsers.clearIosAsyncStorageDir(loaded.desc.fullPath);
        return { ok: true, storageId, cleared: true, requiresRestart: false };
      }
      if (loaded.desc.kind === "user-defaults") {
        const res = await this._clearUserDefaults(udid, loaded.desc);
        return { ...res, storageId, cleared: true };
      }
      if (loaded.desc.kind === "mmkv") {
        const encKey = this.encryptionKeys.get(`${udid}:${bundleId}:${storageId}`) || null;
        const { dataBuf, crcBuf } = parsers.serializeMmkvFile(new Map(), loaded.crcBuf, { encryptionKey: encKey });
        await fs.writeFile(loaded.desc.fullPath, dataBuf);
        await fs.writeFile(loaded.desc.crcPath, crcBuf);
        return { ok: true, storageId, cleared: true, requiresRestart: true };
      }
      throw new Error(`Cannot clear storage kind: ${loaded.desc.kind}`);
    }

    if (action === "storage_export_snapshot") {
      const snapshot = parsers.buildStorageSnapshotV1({
        storage: {
          adapterId: loaded.desc.adapterId,
          storageId,
          adapterName: loaded.desc.adapterName,
          storageName: loaded.desc.name,
          capabilities: loaded.desc.capabilities,
        },
        entries: loaded.entries,
      });
      return {
        ok: true,
        storageId,
        filename: `${loaded.desc.name.replace(/[^a-zA-Z0-9._-]+/g, "_")}-snapshot.json`,
        snapshot,
      };
    }

    if (action === "storage_import_snapshot") {
      if (loaded.readOnly) throw new Error("This storage is read-only or locked.");
      const parsed = parsers.parseStorageSnapshotV1(args.snapshot);
      if (!parsed.ok) {
        throw new Error(`Invalid Rozenite Snapshot V1: ${parsed.errors.join("; ")}`);
      }
      const modeOpt = args.mode === "replace" ? "replace" : "merge";
      const supported = new Set(loaded.desc.capabilities?.supportedTypes || ["string"]);

      if (modeOpt === "replace") {
        await this.handleAction(udid, { action: "storage_clear", packageName: bundleId, storageId });
      }
      let importedCount = 0;
      let skippedCount = 0;
      for (const item of parsed.snapshot.entries) {
        let type = item.type;
        let value = item.value;
        if (!supported.has(type)) {
          if (supported.has("string")) {
            type = "string";
            value = item.type === "buffer" ? Buffer.from(item.value).toString("base64") : String(item.value);
          } else {
            skippedCount++;
            continue;
          }
        }
        await this.handleAction(udid, {
          action: "storage_set",
          packageName: bundleId,
          storageId,
          key: item.key,
          type,
          value,
        });
        importedCount++;
      }
      return {
        ok: true,
        storageId,
        mode: modeOpt,
        importedCount,
        skippedCount,
        requiresRestart: Boolean(loaded.desc.requiresRestartOnWrite),
      };
    }

    throw new Error(`Unsupported data inspector action: ${action}`);
  }

  dispose() {
    this.encryptionKeys.clear();
    this.pathIndex.clear();
  }
}
