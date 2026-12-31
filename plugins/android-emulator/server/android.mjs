import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { NetworkProxyServer, writeHostClipboard } from "./network_proxy.mjs";
import {
  CdpNetworkInspector,
  discoverMetroTargets,
  discoverAndroidWebViewTargets,
} from "./cdp_network.mjs";

const execFileAsync = promisify(execFile);

const ANDROID_DEFAULT_PASSTHROUGH = [
  "mtalk.google.com",
  "android.clients.google.com",
  "play.googleapis.com",
  "android.googleapis.com",
];

const ANDROID_NOISE_HOST_RE =
  /(^|\.)(connectivitycheck\.gstatic\.com|mtalk\.google\.com|play\.googleapis\.com|android\.clients\.google\.com|firebaselogging-pa\.googleapis\.com|app-measurement\.com|crashlyticsreports-pa\.googleapis\.com|clients\d*\.google\.com|data\.mistat\.xiaomi\.com|tracking\.miui\.com|safebrowsing\.googleapis\.com|ocsp\..+)$/i;

const ANDROID_NETWORK_SECURITY_SNIPPET = `<network-security-config>
  <debug-overrides>
    <trust-anchors>
      <certificates src="user" />
    </trust-anchors>
  </debug-overrides>
</network-security-config>`;

export const ANDROID_SDK =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  path.join(os.homedir(), "Library", "Android", "sdk");

export const EXEC_ENV = {
  ...process.env,
  ANDROID_HOME: ANDROID_SDK,
  ANDROID_SDK_ROOT: ANDROID_SDK,
  PATH: `${path.join(ANDROID_SDK, "platform-tools")}:${path.join(ANDROID_SDK, "emulator")}:${path.join(
    ANDROID_SDK,
    "cmdline-tools",
    "latest",
    "bin"
  )}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
};

export const ANDROID_KEYCODES = {
  home: 3,
  back: 4,
  call: 5,
  endcall: 6,
  up: 19,
  arrowup: 19,
  down: 20,
  arrowdown: 20,
  left: 21,
  arrowleft: 21,
  right: 22,
  arrowright: 22,
  center: 23,
  "volume-up": 24,
  volup: 24,
  "volume-down": 25,
  voldown: 25,
  power: 26,
  lock: 26,
  camera: 27,
  clear: 28,
  tab: 61,
  space: 62,
  enter: 66,
  return: 66,
  backspace: 67,
  del: 67,
  forward_del: 112,
  delete: 112,
  menu: 82,
  search: 84,
  media_play_pause: 85,
  mute: 164,
  volume_mute: 164,
  escape: 111,
  esc: 111,
  move_home: 122,
  move_end: 123,
  screenshot: 120,
  sysrq: 120,
  recents: 187,
  overview: 187,
  "app-switch": 187,
  app_switch: 187,
  assist: 219,
  wakeup: 224,
  sleep: 223,
  paste: 279,
  copy: 278,
  cut: 277,
};

export function runCmd(cmd, args, opts = {}) {
  const { stdin, timeout = 30000, maxBuffer = 24 * 1024 * 1024, encoding = "utf8" } = opts;
  if (stdin !== undefined) {
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, args, { env: EXEC_ENV, stdio: ["pipe", "pipe", "pipe"] });
      child.stdin.on("error", () => {});
      const stdoutChunks = [];
      const stderrChunks = [];
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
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
        const stdout =
          encoding === "buffer"
            ? Buffer.concat(stdoutChunks)
            : Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        if (code !== 0) {
          reject(new Error(stderr.trim() || `Command failed (${code}): ${cmd} ${args.join(" ")}`));
        } else {
          resolve({ stdout, stderr });
        }
      });
      child.stdin.end(stdin);
    });
  }
  return execFileAsync(cmd, args, {
    env: EXEC_ENV,
    timeout,
    maxBuffer,
    encoding: encoding === "buffer" ? "buffer" : "utf8",
  });
}

function parseIni(text) {
  const out = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    out[k] = v;
  }
  return out;
}

function xmlUnescape(str) {
  return String(str || "")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function parseXmlAttrs(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = xmlUnescape(m[2]);
  }
  return attrs;
}

function parseBounds(boundsStr) {
  const m = String(boundsStr || "").match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  if (!m) return null;
  const x1 = Number(m[1]);
  const y1 = Number(m[2]);
  const x2 = Number(m[3]);
  const y2 = Number(m[4]);
  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

function shortClassName(cls) {
  const s = String(cls || "");
  if (!s) return "View";
  const parts = s.split(".");
  return parts[parts.length - 1] || s;
}

function androidVersionFromApi(api) {
  const n = Number(api);
  const map = {
    36: "16",
    35: "15",
    34: "14",
    33: "13",
    32: "12L",
    31: "12",
    30: "11",
    29: "10",
    28: "9",
    27: "8.1",
    26: "8.0",
  };
  return map[n] || (Number.isFinite(n) && n > 0 ? `${n - 20}` : "");
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function escapeAdbInputText(str) {
  // adb shell input text expects %s for spaces and shell-escaped specials
  return String(str).replace(/ /g, "%s").replace(/([\\"'`$&|;<>()!*?[\]#~{}])/g, "\\$1");
}

// =============================================================================
// Pure Helpers (exported for unit tests & reuse across MCP handlers)
// =============================================================================
export const LOGCAT_TIME_LINE_RE =
  /^(\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}\.\d{3})\s+([VDIWEFA])\/([^(]+?)\s*\(\s*(\d+)\):\s?(.*)$/;

const LOG_PRIORITY_RANK = { V: 0, D: 1, I: 2, W: 3, E: 4, F: 5, A: 5 };

const GENERIC_LAYOUT_ROLES = new Set([
  "FrameLayout",
  "LinearLayout",
  "RelativeLayout",
  "ConstraintLayout",
  "CoordinatorLayout",
  "ViewGroup",
  "View",
  "DecorView",
  "ContentFrameLayout",
  "ActionBarOverlayLayout",
  "FitWindowsLinearLayout",
  "FitWindowsFrameLayout",
  "ReactRootView",
  "ReactViewGroup",
  "Screen",
  "ScreenStack",
  "ScreenContainer",
  "DrawerLayout",
  "SwipeRefreshLayout",
  "NestedScrollView",
]);

const GENERIC_FRAMEWORK_IDS = new Set([
  "android:id/content",
  "content",
  "action_bar_root",
  "navigationBarBackground",
  "statusBarBackground",
  "decor_content_parent",
  "action_bar_container",
  "custom",
  "parentPanel",
  "contentPanel",
  "topPanel",
  "customPanel",
]);

const INTERACTIVE_ROLE_RE =
  /EditText|Button|ImageButton|Switch|CheckBox|RadioButton|ToggleButton|Tab|WebView|SeekBar|Spinner|FloatingActionButton|^<(input|button|a|select|textarea|summary|option)>$/i;

export function compileSearchMatcher(pattern, { regex } = {}) {
  if (pattern === undefined || pattern === null) return null;
  const raw = String(pattern);
  if (!raw) return null;
  if (regex === false) {
    const needle = raw.toLowerCase();
    return {
      mode: "literal",
      test: (line) => String(line).toLowerCase().includes(needle),
    };
  }
  try {
    const re = new RegExp(raw, "i");
    return {
      mode: "regex",
      test: (line) => re.test(String(line)),
    };
  } catch (err) {
    if (regex === true) {
      throw new Error(`Invalid regex pattern "${raw}": ${err?.message || err}`);
    }
    const needle = raw.toLowerCase();
    return {
      mode: "literal-fallback",
      test: (line) => String(line).toLowerCase().includes(needle),
    };
  }
}

export function parseLogcatTimestampMs(dateStr, timeStr, refYear = new Date().getFullYear()) {
  const dm = /^(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
  const tm = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(String(timeStr || "").trim());
  if (!dm || !tm) return null;
  const month = Number(dm[1]) - 1;
  const day = Number(dm[2]);
  const hour = Number(tm[1]);
  const min = Number(tm[2]);
  const sec = Number(tm[3]);
  const ms = tm[4] ? Number(tm[4].padEnd(3, "0")) : 0;
  return Date.UTC(refYear, month, day, hour, min, sec, ms);
}

function normalizeTagList(input) {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : String(input).split(",");
  return raw
    .map((t) => String(t || "").trim().toLowerCase())
    .filter(Boolean);
}

export function filterLogcatLines(rawText, opts = {}) {
  const {
    level = "I",
    exactLevel = false,
    tag = null,
    excludeTag = null,
    grep = null,
    regex = undefined,
    excludeGrep = null,
    since = null,
    sinceSeconds = null,
    referenceNowMs = null,
    refYear = new Date().getUTCFullYear(),
    allowedPids = null,
    packageMention = null,
    lines = 220,
  } = opts;

  const maxLines = Math.max(1, Math.min(1000, Math.round(Number(lines) || 220)));
  const lvl = /^[VDIWEF]$/i.test(String(level || "")) ? String(level).toUpperCase() : "I";
  const minRank = LOG_PRIORITY_RANK[lvl] ?? 2;
  const isExact = Boolean(exactLevel);

  const includeTags = normalizeTagList(tag);
  const excludeTags = normalizeTagList(excludeTag);
  const grepMatcher = compileSearchMatcher(grep, { regex });
  const excludeMatcher = compileSearchMatcher(excludeGrep, { regex });
  const pidSet = allowedPids && allowedPids.length > 0 ? new Set(allowedPids.map(String)) : null;
  const pkgNeedle = packageMention ? String(packageMention).toLowerCase() : null;

  const rawRows = String(rawText || "")
    .split(/\r?\n/)
    .filter((r) => r.trim().length > 0 && !r.startsWith("--------- beginning of"));

  const totalScanned = rawRows.length;

  // Parse headers once (carrying header context to multiline continuation lines)
  let newestTsMs = null;
  let newestDateStr = null;
  const parsedRows = [];
  let prevMeta = null;

  for (const r of rawRows) {
    const m = LOGCAT_TIME_LINE_RE.exec(r);
    if (m) {
      const tsMs = parseLogcatTimestampMs(m[1], m[2], refYear);
      if (tsMs !== null && (newestTsMs === null || tsMs > newestTsMs)) {
        newestTsMs = tsMs;
        newestDateStr = m[1];
      }
      const meta = {
        raw: r,
        date: m[1],
        time: m[2],
        tsMs,
        level: m[3] === "A" ? "F" : m[3],
        tag: m[4].trim(),
        tagLower: m[4].trim().toLowerCase(),
        pid: m[5],
        msg: m[6],
        structured: true,
      };
      prevMeta = meta;
      parsedRows.push(meta);
    } else {
      parsedRows.push({
        raw: r,
        date: prevMeta?.date || null,
        time: prevMeta?.time || null,
        tsMs: prevMeta?.tsMs ?? null,
        level: prevMeta?.level || "I",
        tag: prevMeta?.tag || "",
        tagLower: prevMeta?.tagLower || "",
        pid: prevMeta?.pid || null,
        msg: r,
        structured: false,
      });
    }
  }

  // Resolve time cutoff (device-local clock or newest buffer timestamp)
  let cutoffMs = null;
  if (typeof sinceSeconds === "number" && Number.isFinite(sinceSeconds) && sinceSeconds > 0) {
    const anchor = referenceNowMs ?? newestTsMs;
    if (anchor !== null) cutoffMs = anchor - sinceSeconds * 1000;
  } else if (since && String(since).trim()) {
    const s = String(since).trim();
    const fullM = /^(\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)$/.exec(s);
    const timeOnlyM = /^(\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)$/.exec(s);
    if (fullM) {
      cutoffMs = parseLogcatTimestampMs(fullM[1], fullM[2], refYear);
    } else if (timeOnlyM && newestDateStr) {
      cutoffMs = parseLogcatTimestampMs(newestDateStr, timeOnlyM[1], refYear);
    }
  }

  // Apply all non-level filters first, then track levelCounts before exact/min level filtering
  let filtered = [];
  let captureStack = 0;

  for (const row of parsedRows) {
    if (cutoffMs !== null && row.tsMs !== null) {
      // Handle year rollover gracefully (e.g. Dec 31 vs Jan 1 > 180d gap)
      let rowTs = row.tsMs;
      if (cutoffMs - rowTs > 180 * 86400 * 1000) rowTs += 365 * 86400 * 1000;
      else if (rowTs - cutoffMs > 180 * 86400 * 1000) rowTs -= 365 * 86400 * 1000;
      if (rowTs < cutoffMs) continue;
    }

    if (pidSet || pkgNeedle) {
      if (row.tagLower === "adbd" && /adbd service requested 'shell,v2/i.test(row.msg)) continue;
      const pidMatch = pidSet ? row.pid !== null && pidSet.has(row.pid) : false;
      const textMatch = pkgNeedle ? row.raw.toLowerCase().includes(pkgNeedle) : false;
      if (pidMatch || textMatch) {
        if (textMatch) captureStack = 12;
        else captureStack = 0;
      } else if (
        pkgNeedle &&
        captureStack > 0 &&
        /AndroidRuntime|FATAL EXCEPTION|\sat\s+|Caused by:/i.test(row.raw)
      ) {
        captureStack--;
      } else {
        captureStack = 0;
        continue;
      }
    }

    if (includeTags.length > 0 && !includeTags.includes(row.tagLower)) continue;
    if (excludeTags.length > 0 && excludeTags.includes(row.tagLower)) continue;
    if (excludeMatcher && excludeMatcher.test(row.raw)) continue;
    if (grepMatcher && !grepMatcher.test(row.raw)) continue;

    filtered.push(row);
  }

  const levelCounts = { V: 0, D: 0, I: 0, W: 0, E: 0 };
  for (const row of filtered) {
    if (!row.structured) continue;
    const lv = row.level === "F" ? "E" : row.level;
    if (levelCounts[lv] !== undefined) levelCounts[lv]++;
  }

  // Apply level / exactLevel filter AFTER grep/tag/exclude/time
  const levelFiltered = filtered.filter((row) => {
    const rank = LOG_PRIORITY_RANK[row.level] ?? 2;
    if (isExact) {
      if (lvl === "E" || lvl === "F") return row.level === "E" || row.level === "F";
      return row.level === lvl;
    }
    return rank >= minRank;
  });

  const totalMatched = levelFiltered.length;
  const sliced = levelFiltered.slice(-maxLines);
  const truncated = totalMatched > sliced.length;

  const matchedPidSet = new Set();
  for (const row of levelFiltered) {
    if (row.pid) matchedPidSet.add(row.pid);
  }

  const text = sliced.map((r) => r.raw).join("\n").trim();
  return {
    totalScanned,
    totalMatched,
    lineCount: sliced.length,
    truncated,
    matchedPids: Array.from(matchedPidSet),
    levelCounts,
    logs: text,
  };
}

export function summarizeUiNode(el) {
  if (!el) return null;
  const out = {
    role: el.role,
    className: el.className,
    id: el.id,
    shortId: el.shortId,
    text: el.text,
    desc: el.contentDesc,
    hint: el.hint || el.placeholder,
    bounds: { x: el.x, y: el.y, width: el.width, height: el.height },
    x: el.cx,
    y: el.cy,
  };
  if (el.clickable) out.clickable = true;
  if (el.focused) out.focused = true;
  // Strip undefined properties cleanly
  for (const k of Object.keys(out)) {
    if (out[k] === undefined) delete out[k];
  }
  return out;
}

export function matchUiElements(elements, { id, text, desc, hint, exact } = {}) {
  const list = Array.isArray(elements) ? elements : [];
  const hasId = id !== undefined && id !== null && String(id) !== "";
  const hasText = text !== undefined && text !== null && String(text) !== "";
  const hasDesc = desc !== undefined && desc !== null && String(desc) !== "";
  const hasHint = hint !== undefined && hint !== null && String(hint) !== "";

  if (!hasId && !hasText && !hasDesc && !hasHint) {
    return { matches: [], tier: "none", matchedBy: null };
  }

  const sId = hasId ? String(id) : null;
  const sText = hasText ? String(text) : null;
  const sDesc = hasDesc ? String(desc) : null;
  const sHint = hasHint ? String(hint) : null;

  const lId = sId ? sId.toLowerCase() : null;
  const lText = sText ? sText.toLowerCase() : null;
  const lDesc = sDesc ? sDesc.toLowerCase() : null;
  const lHint = sHint ? sHint.toLowerCase() : null;

  const getHint = (el) => String(el.hint || el.placeholder || "");
  const isInputLike = (el) =>
    Boolean(el.hint || el.placeholder) || /EditText|AutoCompleteTextView|^<(input|textarea)>$/i.test(el.role || "");

  const matchOne = (el, field, rawQ, lowerQ, mode) => {
    if (field === "id") {
      const fid = String(el.id || "");
      const sid = String(el.shortId || (fid.includes(":id/") ? fid.split(":id/")[1] : fid));
      if (mode === "exact_cs") return fid === rawQ || sid === rawQ;
      if (mode === "exact_ci") return fid.toLowerCase() === lowerQ || sid.toLowerCase() === lowerQ;
      return fid.toLowerCase().includes(lowerQ) || sid.toLowerCase().includes(lowerQ);
    }
    if (field === "text") {
      const val = String(el.text || "");
      if (mode === "exact_cs") return val === rawQ;
      if (mode === "exact_ci") return val.toLowerCase() === lowerQ;
      return val.toLowerCase().includes(lowerQ);
    }
    if (field === "desc") {
      const val = String(el.contentDesc || "");
      if (mode === "exact_cs") return val === rawQ;
      if (mode === "exact_ci") return val.toLowerCase() === lowerQ;
      return val.toLowerCase().includes(lowerQ);
    }
    if (field === "hint") {
      const val = getHint(el);
      if (!val) return false;
      if (mode === "exact_cs") return val === rawQ;
      if (mode === "exact_ci") return val.toLowerCase() === lowerQ;
      return val.toLowerCase().includes(lowerQ);
    }
    return false;
  };

  const matchAll = (el, mode, textAgainstHint = false) => {
    if (hasId && !matchOne(el, "id", sId, lId, mode)) return false;
    if (hasDesc && !matchOne(el, "desc", sDesc, lDesc, mode)) return false;
    if (hasHint && !matchOne(el, "hint", sHint, lHint, mode)) return false;
    if (hasText) {
      if (textAgainstHint) {
        if (!isInputLike(el) || !matchOne(el, "hint", sText, lText, mode)) return false;
      } else if (!matchOne(el, "text", sText, lText, mode)) {
        return false;
      }
    }
    return true;
  };

  const activeFields = [hasId && "id", hasText && "text", hasDesc && "desc", hasHint && "hint"].filter(Boolean);
  const labelFor = (suffix, viaHint = false) =>
    viaHint
      ? `${activeFields.map((f) => (f === "text" ? "hint" : f)).join("+")}:${suffix}`
      : `${activeFields.join("+")}:${suffix}`;

  // Tier 1: Case-sensitive exact
  let hits = list.filter((el) => matchAll(el, "exact_cs", false));
  if (hits.length > 0) return { matches: hits, tier: "exact", matchedBy: labelFor("exact") };

  // Tier 2: Case-insensitive exact
  hits = list.filter((el) => matchAll(el, "exact_ci", false));
  if (hits.length > 0) return { matches: hits, tier: "exact_ci", matchedBy: labelFor("exact_ci") };

  // Tier 3: EditText / input `hint` exact fallback when caller passed `text` without `hint`
  if (hasText && !hasHint) {
    hits = list.filter((el) => matchAll(el, "exact_cs", true));
    if (hits.length > 0) return { matches: hits, tier: "hint_exact", matchedBy: labelFor("exact", true) };
    hits = list.filter((el) => matchAll(el, "exact_ci", true));
    if (hits.length > 0) return { matches: hits, tier: "hint_exact_ci", matchedBy: labelFor("exact_ci", true) };
  }

  // Tier 4: Substring fallback (disabled when exact === true)
  if (exact !== true) {
    hits = list.filter((el) => matchAll(el, "substr", false));
    if (hits.length > 0) return { matches: hits, tier: "substring", matchedBy: labelFor("substring") };

    if (hasText && !hasHint) {
      hits = list.filter((el) => matchAll(el, "substr", true));
      if (hits.length > 0) return { matches: hits, tier: "hint_substring", matchedBy: labelFor("substring", true) };
    }
  }

  return { matches: [], tier: "none", matchedBy: null };
}

export function detectTapOcclusion(allNodes, targetNode, tx, ty, display = null) {
  if (!Array.isArray(allNodes) || !targetNode || targetNode.index === undefined) return null;
  const byIdx = new Map();
  for (const n of allNodes) byIdx.set(n.index, n);

  const isDescendantOf = (node, ancestorIdx) => {
    let p = node.parentIndex;
    let guard = 0;
    while (p !== null && p !== undefined && guard++ < 80) {
      if (p === ancestorIdx) return true;
      p = byIdx.get(p)?.parentIndex;
    }
    return false;
  };

  const displayArea =
    display && display.width > 0 && display.height > 0 ? display.width * display.height : 1080 * 2400;

  const blockers = [];
  for (const other of allNodes) {
    if (other.index <= targetNode.index) continue;
    if (tx < other.x || tx > other.x + other.width || ty < other.y || ty > other.y + other.height) continue;
    if (isDescendantOf(other, targetNode.index)) continue;
    if (isDescendantOf(targetNode, other.index)) continue;
    const area = other.width * other.height;
    if (area <= 0 || area >= displayArea * 0.85) continue;
    const looksOverlay =
      other.clickable ||
      Boolean(other.text || other.contentDesc) ||
      /Banner|Toast|Snackbar|Overlay|Dialog|Popup|StatusBar|Alert|Diagnostic/i.test(
        `${other.id || ""} ${other.className || ""} ${other.role || ""}`
      );
    if (!looksOverlay) continue;
    blockers.push(other);
  }

  if (blockers.length === 0) return null;
  // Pick the topmost (highest index, then smallest specific bounding box)
  blockers.sort((a, b) => b.index - a.index || a.width * a.height - b.width * b.height);
  return summarizeUiNode(blockers[0]);
}

function isMeaningfulCompactNode(n) {
  if (!n) return false;
  const hasContent = Boolean(n.text || n.contentDesc || n.hint || n.placeholder || n.href || n.testId);
  const hasInteractiveState = Boolean(
    n.clickable || n.longClickable || n.scrollable || n.checkable || n.checked || n.focused || n.selected
  );
  if (hasContent || hasInteractiveState) return true;
  if (INTERACTIVE_ROLE_RE.test(n.role || "")) return true;
  // Keep nodes with app-specific resource-id, drop meaningless generic layout wrappers with framework IDs
  const sid = n.shortId || "";
  const fid = n.id || "";
  if (fid && !GENERIC_FRAMEWORK_IDS.has(fid) && !GENERIC_FRAMEWORK_IDS.has(sid) && !GENERIC_LAYOUT_ROLES.has(n.role)) {
    return true;
  }
  return false;
}

function isInteractiveUiNode(n) {
  return Boolean(
    n.clickable ||
      n.longClickable ||
      n.scrollable ||
      n.checkable ||
      n.focused ||
      INTERACTIVE_ROLE_RE.test(n.role || "")
  );
}

function escQuote(s, maxLen = 100) {
  const clean = String(s || "").replace(/\r?\n/g, "\\n").trim();
  const clipped = clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean;
  return JSON.stringify(clipped);
}

export function formatCompactUi(
  res,
  { deviceName, serial, format = "tree", interactiveOnly = false, query = null, maxNodes = 150, runtimeState = null } = {}
) {
  const sourceNodes = Array.isArray(res?.allNodes) ? res.allNodes : Array.isArray(res?.elements) ? res.elements : [];
  let filtered = sourceNodes.filter(isMeaningfulCompactNode);
  if (filtered.length === 0 && sourceNodes.length > 0 && !interactiveOnly && !query) {
    filtered = sourceNodes;
  }

  if (interactiveOnly) {
    filtered = filtered.filter(isInteractiveUiNode);
  }

  if (query && String(query).trim()) {
    const matcher = compileSearchMatcher(String(query).trim());
    filtered = filtered.filter((n) => {
      const hay = [n.id, n.shortId, n.text, n.contentDesc, n.hint, n.placeholder, n.role, n.className, n.testId]
        .filter(Boolean)
        .join(" ");
      return matcher.test(hay);
    });
  }

  const limit = Math.max(10, Math.min(500, Math.round(Number(maxNodes) || 150)));
  const totalMatched = filtered.length;
  const shown = filtered.slice(0, limit);
  const truncated = totalMatched > shown.length;

  const display = res?.display || {};
  const meta = res?.inspectMeta || {};

  if (format === "json") {
    const compactEls = shown.map((n) => {
      const item = { role: n.role };
      if (n.shortId || n.id) item.id = n.shortId || n.id;
      if (n.id && n.shortId && n.id !== n.shortId) item.fullId = n.id;
      if (n.text) item.text = n.text;
      if (n.contentDesc) item.desc = n.contentDesc;
      if (n.hint || n.placeholder) item.hint = n.hint || n.placeholder;
      if (n.testId) item.testId = n.testId;
      item.b = [n.x, n.y, n.width, n.height];
      item.c = [n.cx, n.cy];
      if (n.clickable) item.clickable = true;
      if (n.longClickable) item.longClickable = true;
      if (n.scrollable) item.scrollable = true;
      if (n.checkable) item.checkable = true;
      if (n.checked) item.checked = true;
      if (n.focused) item.focused = true;
      if (n.selected) item.selected = true;
      if (n.enabled === false) item.disabled = true;
      if (n.source === "webview") item.source = "webview";
      return item;
    });
    const envelope = {
      device: deviceName,
      serial,
      appPackage: res?.appPackage || runtimeState?.foregroundPackage || null,
      display: {
        width: display.width,
        height: display.height,
        density: display.density,
        orientation: display.orientation,
      },
      ...(runtimeState
        ? {
            screenOn: runtimeState.screenOn,
            keyguardLocked: runtimeState.keyguardLocked,
            foregroundActivity: runtimeState.foregroundActivity,
          }
        : {}),
      elementCount: shown.length,
      totalMatched,
      truncated,
      ...(meta.source ? { source: meta.source, elapsedMs: meta.elapsedMs } : {}),
    };
    // Single-line per element keeps JSON compact (~85 lines for 80 nodes instead of 1,850+ lines)
    const headerJson = JSON.stringify(envelope);
    const elLines = compactEls.map((el) => `  ${JSON.stringify(el)}`).join(",\n");
    return `${headerJson.slice(0, -1)},\n"elements": [\n${elLines}\n]}`;
  }

  // format === "tree" (default for compact): ultra-readable 1 line per node
  const headerParts = [
    `Device: ${deviceName || serial || "Android"}${serial ? ` (${serial})` : ""}`,
    display.width && display.height ? `${display.width}x${display.height} ${display.orientation || "portrait"}` : null,
    `pkg=${res?.appPackage || runtimeState?.foregroundPackage || "unknown"}`,
    runtimeState ? `screenOn=${runtimeState.screenOn} locked=${runtimeState.keyguardLocked}` : null,
    `nodes=${shown.length}/${totalMatched}${truncated ? " (truncated)" : ""}`,
    meta.source ? `${meta.source} ${meta.elapsedMs ?? 0}ms` : null,
  ].filter(Boolean);

  const lines = [headerParts.join(" | ")];
  if (runtimeState?.foregroundActivity) {
    lines.push(`Activity: ${runtimeState.foregroundActivity}`);
  }
  if (shown.length === 0) {
    lines.push("(no matching UI elements)");
    return lines.join("\n");
  }

  for (let i = 0; i < shown.length; i++) {
    const n = shown[i];
    const parts = [`[${i}]`, n.role || "View"];
    if (n.shortId || n.id) parts.push(`id=${n.shortId || n.id}`);
    if (n.text) parts.push(`text=${escQuote(n.text)}`);
    if (n.contentDesc) parts.push(`desc=${escQuote(n.contentDesc)}`);
    if (n.hint || n.placeholder) parts.push(`hint=${escQuote(n.hint || n.placeholder)}`);
    if (n.testId) parts.push(`testId=${escQuote(n.testId, 60)}`);
    parts.push(`@(${n.cx},${n.cy})`);
    parts.push(`[${n.x},${n.y},${n.width},${n.height}]`);
    const flags = [];
    if (n.clickable) flags.push("clickable");
    if (n.longClickable) flags.push("longClick");
    if (n.scrollable) flags.push("scrollable");
    if (n.checkable) flags.push(n.checked ? "checked" : "checkable");
    if (n.focused) flags.push("focused");
    if (n.selected) flags.push("selected");
    if (n.enabled === false) flags.push("disabled");
    if (n.source === "webview") flags.push("web");
    if (flags.length > 0) parts.push(flags.join(","));
    lines.push(parts.join(" "));
  }
  return lines.join("\n");
}

export function parseDeviceRuntimeState(stdout) {
  const text = String(stdout || "");
  let wakefulness = "Unknown";
  const wakeM = /mWakefulness=([A-Za-z]+)/.exec(text);
  if (wakeM) wakefulness = wakeM[1];
  const dispM = /Display Power:\s*state=([A-Z_]+)/.exec(text);

  let screenOn = true;
  if (wakeM) {
    screenOn = wakefulness === "Awake";
  } else if (dispM) {
    screenOn = dispM[1] === "ON";
    wakefulness = screenOn ? "Awake" : dispM[1];
  }

  let keyguardLocked = false;
  const kgBoolPatterns = [
    /isStatusBarKeyguard=(true|false)/i,
    /mShowingLockscreen=(true|false)/i,
    /mDreamingLockscreen=(true|false)/i,
    /keyguardShowing=(true|false)/i,
    /KeyguardServiceDelegate[\s\S]{0,180}?\bshowing=(true|false)/i,
  ];
  for (const re of kgBoolPatterns) {
    const m = re.exec(text);
    if (m && m[1].toLowerCase() === "true") {
      keyguardLocked = true;
      break;
    }
  }

  let foregroundPackage = null;
  let foregroundActivity = null;
  const actPatterns = [
    /topResumedActivity=ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+\/[^\s}]+)/,
    /mResumedActivity:\s*ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+\/[^\s}]+)/,
    /ResumedActivity:\s*ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+\/[^\s}]+)/,
    /mCurrentFocus=Window\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+\/[^\s}]+)/,
    /mFocusedApp=ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+\/[^\s}]+)/,
  ];
  for (const re of actPatterns) {
    const m = re.exec(text);
    if (m?.[1] && !m[1].startsWith("NotificationShade")) {
      foregroundActivity = m[1];
      foregroundPackage = m[1].split("/")[0];
      break;
    }
  }

  if (!keyguardLocked && /mCurrentFocus=Window\{[^\n]*(?:Keyguard|Bouncer)/i.test(text)) {
    keyguardLocked = true;
  }

  return {
    wakefulness,
    screenOn,
    keyguardLocked,
    foregroundPackage,
    foregroundActivity,
  };
}

export function filterDumpsysOutput(
  stdout,
  { packageName = null, grep = null, regex = undefined, contextLines = 0, maxLines = 200, tail = false } = {}
) {
  const allLines = String(stdout || "").split(/\r?\n/);
  const totalLines = allLines.length;
  let working = allLines;

  // Package filter preserves indented child fields of matched blocks (critical for NotificationRecord / BubbleController!)
  if (packageName && String(packageName).trim()) {
    const pkgNeedle = String(packageName).trim().toLowerCase();
    const kept = [];
    let blockIndent = null;
    let remainingChildLines = 0;

    for (let i = 0; i < working.length; i++) {
      const line = working[i];
      const indent = line.length - line.trimStart().length;
      if (line.toLowerCase().includes(pkgNeedle)) {
        kept.push(line);
        // If we are already inside an outer matched block, preserve the outer indent
        // so sibling fields after a nested package mention (e.g. groupKey=...) are still kept!
        if (blockIndent === null || indent <= blockIndent) {
          blockIndent = indent;
        }
        remainingChildLines = 60;
      } else if (blockIndent !== null && remainingChildLines > 0) {
        if (line.trim().length > 0 && indent > blockIndent) {
          kept.push(line);
          remainingChildLines--;
        } else {
          blockIndent = null;
          remainingChildLines = 0;
        }
      }
    }
    working = kept;
  }

  // Optional grep / regex with contextLines (like grep -C N)
  if (grep && String(grep).trim()) {
    const matcher = compileSearchMatcher(String(grep).trim(), { regex });
    const ctx = Math.max(0, Math.min(20, Math.round(Number(contextLines) || 0)));
    const includeIdx = new Set();
    for (let i = 0; i < working.length; i++) {
      if (matcher.test(working[i])) {
        const start = Math.max(0, i - ctx);
        const end = Math.min(working.length - 1, i + ctx);
        for (let j = start; j <= end; j++) includeIdx.add(j);
      }
    }
    const sorted = Array.from(includeIdx).sort((a, b) => a - b);
    const out = [];
    let prev = -2;
    for (const idx of sorted) {
      if (ctx > 0 && prev >= 0 && idx > prev + 1) out.push("--");
      out.push(working[idx]);
      prev = idx;
    }
    working = out;
  }

  const limit = Math.max(10, Math.min(800, Math.round(Number(maxLines) || 200)));
  const matchedLines = working.length;
  const sliced = tail ? working.slice(-limit) : working.slice(0, limit);
  return {
    totalLines,
    matchedLines,
    returnedLines: sliced.length,
    truncated: matchedLines > sliced.length,
    output: sliced.join("\n").trim(),
  };
}

function buildChromeProfile({ name = "", width = 1080, height = 2400, density = 420 } = {}) {
  const lower = String(name).toLowerCase();
  const minDim = Math.min(width, height);
  const maxDim = Math.max(width, height);
  const minDp = (minDim * 160) / (density || 420);
  const isTablet = /tablet|pad|pixel_tablet/.test(lower) || minDp >= 600;
  const isFoldable = /fold|flip/.test(lower);
  const isSmallOrLegacy = /small_phone|nexus|medium_phone/.test(lower) || maxDim / Math.max(1, minDim) < 1.85;
  const isPixel = /pixel/.test(lower);

  return {
    isTablet,
    isFoldable,
    isPixel,
    nativeWidth: minDim,
    nativeHeight: maxDim,
    density: density || 420,
    hasPunchHole: !isTablet && !isSmallOrLegacy,
    cornerRadiusRatio: isTablet ? 0.036 : isSmallOrLegacy ? 0.055 : 0.112,
    bezelThicknessRatio: isTablet ? 0.044 : 0.042,
  };
}

export class AndroidManager {
  constructor() {
    this.activeId = null; // serial (when running) or "avd:<name>" (when stopped)
    this.streamServer = null;
    this.displayCache = new Map();
    this.recordings = new Map(); // serial -> { proc, remotePath, localPath, startedAt }
    this.notifShadeState = new Map(); // serial -> boolean fallback
    this.stoppingSerials = new Set(); // serials actively shutting down via emu kill
    this.networkProxy = new NetworkProxyServer({
      defaultPassthroughHosts: ANDROID_DEFAULT_PASSTHROUGH,
      noiseHostRegex: ANDROID_NOISE_HOST_RE,
    });
    this.cdpNetwork = new CdpNetworkInspector();
    this.networkSource = "proxy"; // "proxy" | "cdp"
    this.cdpTargets = [];
    this.cdpActiveMetroPorts = [];
    this.cdpMetroPorts = [8081, 8082, 19000, 19001];
    this.cdpForwardCache = new Map(); // `${serial}:${socketName}` -> { serial, socketName, localPort }
    this.networkTargetSerial = null;
    this.networkTargetPort = null;
    this.networkCaPushedSerials = new Set();
    this.bootingAvds = new Set(); // AVD names currently booting
    this._scrcpyServerPath = undefined;
    this._adbBin = null;
    this._emuBin = null;

    const cleanup = () => this.dispose();
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
    process.once("exit", cleanup);
  }

  dispose() {
    this.stopNetworkCaptureSync();
    this._cleanupWebViewForwardsSync();
    if (this.cdpNetwork?.ws) {
      try {
        this.cdpNetwork.ws.close();
      } catch {}
    }
    for (const rec of this.recordings.values()) {
      try {
        rec.proc?.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    this.recordings.clear();
  }

  async resolveAdb() {
    if (this._adbBin) return this._adbBin;
    const candidates = [
      path.join(ANDROID_SDK, "platform-tools", "adb"),
      "/opt/homebrew/bin/adb",
      "/usr/local/bin/adb",
      "adb",
    ];
    for (const c of candidates) {
      if (c === "adb") {
        this._adbBin = "adb";
        return c;
      }
      try {
        await fs.access(c);
        this._adbBin = c;
        return c;
      } catch {
        // try next
      }
    }
    this._adbBin = "adb";
    return "adb";
  }

  async resolveEmulator() {
    if (this._emuBin) return this._emuBin;
    const candidates = [
      path.join(ANDROID_SDK, "emulator", "emulator"),
      "emulator",
    ];
    for (const c of candidates) {
      if (c === "emulator") {
        this._emuBin = "emulator";
        return c;
      }
      try {
        await fs.access(c);
        this._emuBin = c;
        return c;
      } catch {
        // next
      }
    }
    this._emuBin = "emulator";
    return "emulator";
  }

  async findScrcpyServer() {
    if (this._scrcpyServerPath !== undefined) return this._scrcpyServerPath;
    const candidates = [
      process.env.SCRCPY_SERVER_PATH,
      "/opt/homebrew/share/scrcpy/scrcpy-server",
      "/usr/local/share/scrcpy/scrcpy-server",
    ].filter(Boolean);

    for (const p of candidates) {
      try {
        await fs.access(p);
        this._scrcpyServerPath = p;
        return p;
      } catch {
        // next
      }
    }
    try {
      const { stdout } = await runCmd("which", ["scrcpy"], { timeout: 3000 });
      const bin = stdout.trim();
      if (bin) {
        const real = await fs.realpath(bin);
        const candidate = path.resolve(path.dirname(real), "../share/scrcpy/scrcpy-server");
        await fs.access(candidate);
        this._scrcpyServerPath = candidate;
        return candidate;
      }
    } catch {
      // ignore
    }
    this._scrcpyServerPath = null;
    return null;
  }

  async adb(serial, args, opts = {}) {
    const adbBin = await this.resolveAdb();
    const fullArgs = serial ? ["-s", serial, ...args] : args;
    return runCmd(adbBin, fullArgs, opts);
  }

  async emuCmd(serial, args, opts = {}) {
    if (!serial || !/^emulator-\d+$/.test(serial)) {
      throw new Error("This Extended Control command is only supported on Android Emulators.");
    }
    const { stdout } = await this.adb(serial, ["emu", ...args], { timeout: 10_000, ...opts });
    if (/^KO:/m.test(stdout)) {
      throw new Error(stdout.trim());
    }
    return stdout.replace(/\r?\nOK\s*$/, "").trim();
  }

  async listAvds() {
    const avdRoot = path.join(os.homedir(), ".android", "avd");
    const avds = [];
    let entries = [];
    try {
      entries = await fs.readdir(avdRoot);
    } catch {
      return avds;
    }

    for (const entry of entries) {
      if (!entry.endsWith(".ini")) continue;
      const avdName = entry.slice(0, -4);
      try {
        const iniText = await fs.readFile(path.join(avdRoot, entry), "utf8");
        const ini = parseIni(iniText);
        const avdDir = ini.path || path.join(avdRoot, `${avdName}.avd`);
        let cfg = {};
        try {
          cfg = parseIni(await fs.readFile(path.join(avdDir, "config.ini"), "utf8"));
        } catch {
          // ignore missing config.ini
        }
        const target = ini.target || "";
        const sysdir = cfg["image.sysdir.1"] || "";
        const apiMatch = target.match(/android-(\d+)/) || sysdir.match(/android-(\d+)/);
        const apiLevel = apiMatch ? Number(apiMatch[1]) : null;
        const androidVer = apiLevel ? androidVersionFromApi(apiLevel) : "";
        const width = Number(cfg["hw.lcd.width"]) || 1080;
        const height = Number(cfg["hw.lcd.height"]) || 2400;
        const density = Number(cfg["hw.lcd.density"]) || 420;
        const displayName = cfg["avd.ini.displayname"] || avdName.replace(/_/g, " ");
        const playStore = String(cfg["PlayStore.enabled"] || "").toLowerCase() === "true";
        const deviceName = cfg["hw.device.name"] || avdName;

        avds.push({
          avdName,
          name: displayName,
          deviceName,
          manufacturer: cfg["hw.device.manufacturer"] || "Google",
          apiLevel,
          androidVersion: androidVer,
          runtime: apiLevel
            ? `Android ${androidVer || "?"} · API ${apiLevel}`
            : "Android AVD",
          width,
          height,
          density,
          playStore,
          avdDir,
          chrome: buildChromeProfile({ name: `${deviceName} ${displayName}`, width, height, density }),
        });
      } catch {
        // skip unreadable AVD ini
      }
    }

    avds.sort((a, b) => a.name.localeCompare(b.name));
    return avds;
  }

  async listAdbDevices() {
    let stdout = "";
    try {
      const res = await this.adb(null, ["devices", "-l"], { timeout: 8000 });
      stdout = res.stdout;
    } catch {
      return [];
    }

    const lines = stdout
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.trim())
      .filter(Boolean);

    const parsed = [];
    for (const line of lines) {
      const parts = line.split(/\s+/);
      if (parts.length < 2) continue;
      const serial = parts[0];
      const adbState = parts[1];
      const kv = {};
      for (const tok of parts.slice(2)) {
        const idx = tok.indexOf(":");
        if (idx > 0) kv[tok.slice(0, idx)] = tok.slice(idx + 1);
      }
      parsed.push({
        serial,
        adbState,
        isEmulator: /^emulator-\d+$/.test(serial),
        model: (kv.model || "").replace(/_/g, " "),
        product: kv.product || "",
        deviceProp: kv.device || "",
      });
    }

    // Query live metadata in parallel for connected devices
    return Promise.all(
      parsed.map(async (d) => {
        if (d.adbState !== "device") {
          return {
            ...d,
            state: d.adbState === "offline" ? "Booting" : d.adbState,
            bootCompleted: false,
            avdName: null,
            apiLevel: null,
            androidVersion: "",
          };
        }
        let avdName = null;
        if (d.isEmulator) {
          try {
            const raw = await this.emuCmd(d.serial, ["avd", "name"], { timeout: 4000 });
            avdName = raw.split(/\r?\n/)[0]?.trim() || null;
          } catch {
            avdName = null;
          }
        }
        let props = {};
        try {
          const { stdout: propOut } = await this.adb(
            d.serial,
            [
              "shell",
              "echo model=$(getprop ro.product.model); echo rel=$(getprop ro.build.version.release); echo sdk=$(getprop ro.build.version.sdk); echo boot=$(getprop sys.boot_completed); echo mfg=$(getprop ro.product.manufacturer)",
            ],
            { timeout: 5000 }
          );
          props = parseIni(propOut);
        } catch {
          // ignore
        }
        const bootCompleted = props.boot === "1";
        const apiLevel = props.sdk ? Number(props.sdk) : null;
        const androidVersion = props.rel || (apiLevel ? androidVersionFromApi(apiLevel) : "");
        return {
          ...d,
          avdName,
          model: props.model || d.model || d.serial,
          manufacturer: props.mfg || "",
          apiLevel,
          androidVersion,
          bootCompleted,
          state: bootCompleted ? "Running" : "Booting",
        };
      })
    );
  }

  async listDevices({ onlyRunning = false, includeState = false } = {}) {
    const [avds, running] = await Promise.all([this.listAvds(), this.listAdbDevices()]);
    const avdByName = new Map(avds.map((a) => [a.avdName, a]));
    const matchedAvds = new Set();
    const stoppingAvds = new Set();
    const devices = [];

    for (const run of running) {
      const matched = run.avdName ? avdByName.get(run.avdName) : null;
      if (this.stoppingSerials.has(run.serial)) {
        if (matched) stoppingAvds.add(matched.avdName);
        continue;
      }
      if (matched) matchedAvds.add(matched.avdName);

      const width = matched?.width || 1080;
      const height = matched?.height || 2400;
      const density = matched?.density || 420;
      const name = matched?.name || run.model || run.avdName || run.serial;
      const api = run.apiLevel || matched?.apiLevel || null;
      const ver = run.androidVersion || matched?.androidVersion || "";

      devices.push({
        id: run.serial,
        serial: run.serial,
        avdName: run.avdName || matched?.avdName || null,
        name,
        runtime: api ? `Android ${ver || "?"} · API ${api}` : ver ? `Android ${ver}` : "Android",
        apiLevel: api,
        androidVersion: ver,
        state: run.state,
        isRunning: run.adbState === "device" && run.bootCompleted,
        isBooting: run.adbState === "device" && !run.bootCompleted,
        isStopping: false,
        bootCompleted: run.bootCompleted,
        isEmulator: run.isEmulator,
        kind: run.isEmulator ? "emulator" : "device",
        playStore: Boolean(matched?.playStore),
        chrome:
          matched?.chrome ||
          buildChromeProfile({ name: `${run.model} ${run.deviceProp}`, width, height, density }),
      });
    }

    if (!onlyRunning) {
      for (const avd of avds) {
        if (matchedAvds.has(avd.avdName)) continue;
        const isStopping = stoppingAvds.has(avd.avdName);
        const isBooting = !isStopping && this.bootingAvds.has(avd.avdName);
        devices.push({
          id: `avd:${avd.avdName}`,
          serial: null,
          avdName: avd.avdName,
          name: avd.name,
          runtime: avd.runtime,
          apiLevel: avd.apiLevel,
          androidVersion: avd.androidVersion,
          state: isStopping ? "Stopping" : isBooting ? "Booting" : "Stopped",
          isRunning: false,
          isBooting,
          isStopping,
          bootCompleted: false,
          isEmulator: true,
          kind: "emulator",
          playStore: avd.playStore,
          chrome: avd.chrome,
        });
      }
    }

    // Keep activeId synced cleanly if an AVD just booted into a serial
    if (this.activeId && this.activeId.startsWith("avd:")) {
      const targetAvd = this.activeId.slice(4);
      const booted = devices.find((d) => d.avdName === targetAvd && d.serial);
      if (booted) this.activeId = booted.id;
    }

    if (!this.activeId || !devices.some((d) => d.id === this.activeId)) {
      const preferred =
        devices.find((d) => d.state === "Running") ||
        devices.find((d) => d.isRunning) ||
        devices.find((d) => d.isBooting) ||
        devices[0] ||
        null;
      this.activeId = preferred ? preferred.id : null;
    }

    if (includeState) {
      await Promise.all(
        devices
          .filter((d) => d.serial && d.isRunning)
          .map(async (d) => {
            try {
              const st = await this.getDeviceRuntimeState(d.serial);
              d.screenOn = st.screenOn;
              d.keyguardLocked = st.keyguardLocked;
              d.wakefulness = st.wakefulness;
              d.foregroundPackage = st.foregroundPackage;
              d.foregroundActivity = st.foregroundActivity;
            } catch {
              // keep device entry even if runtime probe fails
            }
          })
      );
    }

    return devices;
  }

  async resolveDevice(deviceQuery, { requireRunning = true } = {}) {
    const devices = await this.listDevices({ onlyRunning: false });
    let match = null;

    if (deviceQuery) {
      const q = String(deviceQuery).trim();
      const qLower = q.toLowerCase();
      const cleanAvd = q.startsWith("avd:") ? q.slice(4) : q;
      match =
        devices.find((d) => d.id === q || d.serial === q || d.avdName === cleanAvd) ||
        devices.find(
          (d) =>
            d.name.toLowerCase() === qLower ||
            (d.avdName && d.avdName.toLowerCase() === qLower)
        ) ||
        devices.find(
          (d) =>
            d.name.toLowerCase().includes(qLower) ||
            (d.avdName && d.avdName.toLowerCase().includes(qLower))
        );
      if (!match) {
        throw new Error(`Android device or AVD "${deviceQuery}" not found.`);
      }
    } else if (this.activeId) {
      match = devices.find((d) => d.id === this.activeId) || devices[0] || null;
    } else {
      match =
        devices.find((d) => d.state === "Running") ||
        devices.find((d) => d.isRunning) ||
        devices[0] ||
        null;
    }

    if (!match) {
      throw new Error(
        "No Android Emulators (AVDs) or connected Android devices found. Create an AVD in Android Studio or connect a device via ADB."
      );
    }

    if (requireRunning && !match.serial) {
      throw new Error(
        `AVD "${match.name}" (${match.avdName}) is stopped. Call boot_emulator first (or click Boot in the side pane).`
      );
    }

    this.activeId = match.id;
    return match;
  }

  async bootEmulator({ avd, headless = true, coldBoot = false, wipeData = false, wait = true } = {}) {
    const devices = await this.listDevices({ onlyRunning: false });
    let target = null;

    if (avd) {
      const q = String(avd).replace(/^avd:/, "").trim().toLowerCase();
      target =
        devices.find((d) => d.avdName && d.avdName.toLowerCase() === q) ||
        devices.find((d) => d.name.toLowerCase() === q) ||
        devices.find((d) => d.avdName && d.avdName.toLowerCase().includes(q)) ||
        devices.find((d) => d.name.toLowerCase().includes(q));
    } else {
      target =
        devices.find((d) => d.isEmulator && d.state === "Running") ||
        devices.find((d) => d.isEmulator && /pixel/i.test(d.name)) ||
        devices.find((d) => d.isEmulator);
    }

    if (!target || !target.avdName) {
      throw new Error(
        avd
          ? `AVD "${avd}" not found. Available AVDs: ${devices
              .filter((d) => d.avdName)
              .map((d) => d.avdName)
              .join(", ") || "none"}`
          : "No Android Virtual Devices (AVDs) found in ~/.android/avd."
      );
    }

    // If already running and not requesting wipe/coldBoot, reuse it immediately
    if (target.serial && target.bootCompleted && !coldBoot && !wipeData) {
      this.activeId = target.serial;
      return target;
    }

    // Wait briefly if a previous shutdown is still saving Quick Boot snapshot
    if (this.stoppingSerials.size > 0) {
      const stopWaitUntil = Date.now() + 7000;
      while (this.stoppingSerials.size > 0 && Date.now() < stopWaitUntil) {
        await sleep(300);
      }
    }

    // If running and user asked for Cold Boot or Wipe Data, shut down first
    if (target.serial && (coldBoot || wipeData)) {
      await this.shutdownEmulator(target.serial).catch(() => {});
      await sleep(800);
    }

    const alreadyBooting = Boolean(
      (target.isBooting || this.bootingAvds.has(target.avdName)) && !coldBoot && !wipeData
    );

    this.bootingAvds.add(target.avdName);
    try {
      if (!alreadyBooting) {
        const emuBin = await this.resolveEmulator();
        const args = ["-avd", target.avdName, "-no-boot-anim", "-gpu", "host"];
        if (headless) args.push("-no-window");
        if (coldBoot) args.push("-no-snapshot-load");
        if (wipeData) args.push("-wipe-data");

        const child = spawn(emuBin, args, {
          env: EXEC_ENV,
          detached: true,
          stdio: "ignore",
        });
        child.unref();
      }

      if (!wait) {
        this.activeId = `avd:${target.avdName}`;
        return { ...target, state: "Booting", isBooting: true };
      }

      const deadline = Date.now() + 95_000;
      while (Date.now() < deadline) {
        await sleep(1200);
        const list = await this.listDevices({ onlyRunning: true });
        const booted = list.find(
          (d) => d.avdName === target.avdName && d.serial && d.bootCompleted
        );
        if (booted) {
          this.activeId = booted.serial;
          this.displayCache.delete(booted.serial);
          // Wait briefly for SurfaceFlinger/DisplayManager to settle after boot_completed=1
          // and wake the screen if Quick Boot snapshot resumed asleep/dozing.
          await sleep(750);
          await this.adb(
            booted.serial,
            [
              "shell",
              "dumpsys power 2>/dev/null | grep -q 'mWakefulness=Awake' || input keyevent 224; wm size >/dev/null 2>&1; true",
            ],
            { timeout: 5000 }
          ).catch(() => {});
          return booted;
        }
      }

      // Return whatever serial came up if still booting
      const finalList = await this.listDevices({ onlyRunning: true });
      const partial = finalList.find((d) => d.avdName === target.avdName && d.serial);
      if (partial) {
        this.activeId = partial.serial;
        return partial;
      }
      throw new Error(`Timed out waiting for AVD "${target.avdName}" to finish booting.`);
    } finally {
      this.bootingAvds.delete(target.avdName);
    }
  }

  async _waitSerialGone(serial, timeoutMs = 9000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const { stdout } = await this.adb(null, ["devices"], { timeout: 2500 });
        const stillThere = stdout
          .split(/\r?\n/)
          .some((line) => line.trim().startsWith(`${serial}\t`) || line.trim().startsWith(`${serial} `));
        if (!stillThere) return true;
      } catch {
        return true;
      }
      await sleep(350);
    }
    return false;
  }

  async shutdownEmulator(deviceQuery) {
    if (deviceQuery && String(deviceQuery).toLowerCase() === "all") {
      if (this.networkTargetSerial) {
        await this.stopNetworkCapture().catch(() => {});
      }
      const running = await this.listAdbDevices();
      const emus = running.filter((d) => d.isEmulator && d.serial);
      for (const e of emus) this.stoppingSerials.add(e.serial);
      try {
        for (const e of emus) {
          await this.emuCmd(e.serial, ["kill"]).catch(() => {});
          this.displayCache.delete(e.serial);
        }
        await Promise.all(emus.map((e) => this._waitSerialGone(e.serial, 8000)));
      } finally {
        for (const e of emus) this.stoppingSerials.delete(e.serial);
      }
      this.activeId = null;
      return { ok: true, stopped: emus.map((e) => e.serial) };
    }

    // Look directly at live ADB devices first (so a pre-marked stoppingSerial still resolves!)
    let targetSerial = null;
    let targetAvd = null;
    let targetName = null;
    const liveAdb = await this.listAdbDevices();
    if (deviceQuery) {
      const q = String(deviceQuery).trim();
      const qClean = q.replace(/^avd:/, "").toLowerCase();
      const found = liveAdb.find(
        (d) =>
          d.serial === q ||
          (d.avdName && d.avdName.toLowerCase() === qClean) ||
          (d.model && d.model.toLowerCase() === qClean)
      );
      if (found) {
        if (!found.isEmulator) {
          throw new Error(`"${found.model || found.serial}" is a physical device and cannot be shut down via emu kill.`);
        }
        targetSerial = found.serial;
        targetAvd = found.avdName;
        targetName = found.model || found.avdName || found.serial;
      }
    } else {
      const found =
        liveAdb.find((d) => d.isEmulator && d.serial === this.activeId) ||
        liveAdb.find((d) => d.isEmulator);
      if (found) {
        targetSerial = found.serial;
        targetAvd = found.avdName;
        targetName = found.model || found.avdName || found.serial;
      }
    }

    if (!targetSerial) {
      if (deviceQuery) this.stoppingSerials.delete(String(deviceQuery).trim());
      return { ok: true, serial: null, alreadyStopped: true };
    }

    this.stoppingSerials.add(targetSerial);
    try {
      if (this.networkTargetSerial === targetSerial) {
        await this.stopNetworkCapture().catch(() => {});
      }
      await this.emuCmd(targetSerial, ["kill"]).catch(async () => {
        await this.adb(targetSerial, ["shell", "reboot", "-p"]).catch(() => {});
      });
      this.displayCache.delete(targetSerial);
      if (this.activeId === targetSerial) {
        this.activeId = targetAvd ? `avd:${targetAvd}` : null;
      }
      await this._waitSerialGone(targetSerial, 9000);
      return { ok: true, serial: targetSerial, avdName: targetAvd, name: targetName };
    } finally {
      this.stoppingSerials.delete(targetSerial);
    }
  }

  async getDisplayInfo(serial, { forceRefresh = false } = {}) {
    if (!forceRefresh && this.displayCache.has(serial)) {
      const cached = this.displayCache.get(serial);
      if (Date.now() - cached.ts < 3500) return cached.info;
    }

    let physW = 1080;
    let physH = 2400;
    let density = 420;
    let rotation = 0;

    try {
      const { stdout } = await this.adb(
        serial,
        [
          "shell",
          "wm size; wm density; dumpsys window displays 2>/dev/null | grep -m1 'mCurrentRotation='; dumpsys input 2>/dev/null | grep -m1 SurfaceOrientation; true",
        ],
        { timeout: 6000 }
      );
      const overrideSize = stdout.match(/Override size:\s*(\d+)x(\d+)/i);
      const physSize = stdout.match(/Physical size:\s*(\d+)x(\d+)/i);
      const sizeMatch = overrideSize || physSize;
      if (sizeMatch) {
        physW = Number(sizeMatch[1]);
        physH = Number(sizeMatch[2]);
      }
      const overrideDens = stdout.match(/Override density:\s*(\d+)/i);
      const physDens = stdout.match(/Physical density:\s*(\d+)/i);
      const densMatch = overrideDens || physDens;
      if (densMatch) density = Number(densMatch[1]);

      const rotWord = stdout.match(/mCurrentRotation=ROTATION_(\d+)/);
      const surfOrient = stdout.match(/SurfaceOrientation:\s*(\d)/);
      if (rotWord) {
        rotation = Number(rotWord[1]) % 360;
      } else if (surfOrient) {
        rotation = (Number(surfOrient[1]) % 4) * 90;
      }
    } catch {
      // keep defaults
    }

    const isLandscape = rotation === 90 || rotation === 270;
    const width = isLandscape ? Math.max(physW, physH) : Math.min(physW, physH);
    const height = isLandscape ? Math.min(physW, physH) : Math.max(physW, physH);
    const scale = Number((density / 160).toFixed(2));
    const info = {
      width,
      height,
      physicalWidth: physW,
      physicalHeight: physH,
      density,
      scale,
      dpWidth: Math.round((width * 160) / density),
      dpHeight: Math.round((height * 160) / density),
      rotation,
      orientation: isLandscape ? "landscape" : "portrait",
    };

    this.displayCache.set(serial, { ts: Date.now(), info });
    return info;
  }

  async captureScreenshot(
    serial,
    { format = "png", savePath, maxWidth = 820, quality = 75, includeState = false } = {}
  ) {
    const [display, runtimeState] = await Promise.all([
      this.getDisplayInfo(serial, { forceRefresh: true }),
      includeState ? this.getDeviceRuntimeState(serial).catch(() => null) : Promise.resolve(null),
    ]);
    const fmt = format === "jpeg" ? "jpeg" : "png";
    const q = Math.max(10, Math.min(100, Math.round(Number(quality) || 75)));
    const tmpPng = path.join(
      os.tmpdir(),
      `agy-android-shot-${Date.now()}-${Math.random().toString(36).slice(2)}.png`
    );
    const outTmp = `${tmpPng}.out.${fmt}`;

    try {
      const { stdout: pngBuf } = await this.adb(serial, ["exec-out", "screencap", "-p"], {
        encoding: "buffer",
        timeout: 15_000,
      });
      if (!Buffer.isBuffer(pngBuf) || pngBuf.length < 64) {
        throw new Error("adb screencap returned empty image");
      }
      await fs.writeFile(tmpPng, pngBuf);

      if (savePath) {
        await fs.mkdir(path.dirname(savePath), { recursive: true });
        if (savePath.toLowerCase().endsWith(".jpg") || savePath.toLowerCase().endsWith(".jpeg")) {
          await runCmd("sips", ["-s", "format", "jpeg", "-s", "formatOptions", String(q), tmpPng, "--out", savePath], {
            timeout: 10_000,
          }).catch(async () => {
            await fs.copyFile(tmpPng, savePath);
          });
        } else {
          await fs.copyFile(tmpPng, savePath);
        }
      }

      let readPath = tmpPng;
      let actualMime = "image/png";
      if ((maxWidth && maxWidth > 0) || fmt === "jpeg") {
        const sipsArgs = [];
        if (fmt === "jpeg") sipsArgs.push("-s", "format", "jpeg", "-s", "formatOptions", String(q));
        if (maxWidth && maxWidth > 0) sipsArgs.push("-Z", String(Math.round(maxWidth)));
        sipsArgs.push(tmpPng, "--out", outTmp);
        try {
          await runCmd("sips", sipsArgs, { timeout: 10_000 });
          readPath = outTmp;
          actualMime = fmt === "jpeg" ? "image/jpeg" : "image/png";
        } catch {
          // Cross-platform fallback via ffmpeg when sips isn't installed
          try {
            const ffArgs = ["-y", "-i", tmpPng];
            if (maxWidth && maxWidth > 0) {
              const mw = Math.round(maxWidth);
              ffArgs.push("-vf", `scale='min(${mw},iw)':'min(${mw},ih)':force_original_aspect_ratio=decrease`);
            }
            if (fmt === "jpeg") {
              const qScale = Math.max(2, Math.min(31, Math.round(31 - (q / 100) * 29)));
              ffArgs.push("-q:v", String(qScale));
            }
            ffArgs.push(outTmp);
            await runCmd("ffmpeg", ffArgs, { timeout: 10_000 });
            readPath = outTmp;
            actualMime = fmt === "jpeg" ? "image/jpeg" : "image/png";
          } catch {
            readPath = tmpPng;
            actualMime = "image/png";
          }
        }
      }

      const data = await fs.readFile(readPath);
      return {
        base64: data.toString("base64"),
        mimeType: actualMime,
        byteLength: data.length,
        display,
        runtimeState,
        savedPath: savePath || null,
      };
    } finally {
      await fs.rm(tmpPng, { force: true }).catch(() => {});
      await fs.rm(outTmp, { force: true }).catch(() => {});
    }
  }

  parseUiAutomatorXml(xmlText, display) {
    const startIdx = xmlText.indexOf("<hierarchy");
    const endIdx = xmlText.lastIndexOf("</hierarchy>");
    if (startIdx === -1) {
      throw new Error("uiautomator dump did not return a valid XML hierarchy.");
    }
    const xml = endIdx !== -1 ? xmlText.slice(startIdx, endIdx + "</hierarchy>".length) : xmlText.slice(startIdx);

    const nodes = [];
    const stack = [];
    const tagRe = /<(\/?)node\b([^>]*?)(\/?)>/g;
    let m;

    while ((m = tagRe.exec(xml)) !== null) {
      const isClose = m[1] === "/";
      const attrStr = m[2];
      const selfClose = m[3] === "/";

      if (isClose) {
        stack.pop();
        continue;
      }

      const attrs = parseXmlAttrs(attrStr);
      const rect = parseBounds(attrs.bounds);
      const parentIndex = stack.length > 0 ? stack[stack.length - 1] : null;
      const depth = stack.length;

      let myIdx = parentIndex;
      if (rect && rect.width > 0 && rect.height > 0) {
        const resourceId = attrs["resource-id"] || "";
        const shortId = resourceId.includes(":id/") ? resourceId.split(":id/")[1] : resourceId;
        const text = attrs.text || "";
        const contentDesc = attrs["content-desc"] || "";
        const hint = attrs.hint || "";
        const cls = attrs.class || "";
        const role = shortClassName(cls);
        const clickable = attrs.clickable === "true";
        const enabled = attrs.enabled !== "false";
        const scrollable = attrs.scrollable === "true";
        const checkable = attrs.checkable === "true";
        const checked = attrs.checked === "true";
        const focused = attrs.focused === "true";
        const selected = attrs.selected === "true";
        const longClickable = attrs["long-clickable"] === "true";

        const idx = nodes.length;
        nodes.push({
          index: idx,
          parentIndex,
          depth,
          role,
          className: cls,
          id: resourceId || undefined,
          shortId: shortId || undefined,
          label: text || contentDesc || hint || undefined,
          text: text || undefined,
          contentDesc: contentDesc || undefined,
          hint: hint || undefined,
          packageName: attrs.package || undefined,
          clickable,
          longClickable,
          enabled,
          scrollable,
          checkable,
          checked,
          focused,
          selected,
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          cx: Math.round(rect.x + rect.width / 2),
          cy: Math.round(rect.y + rect.height / 2),
        });
        myIdx = idx;
      }

      if (!selfClose) {
        stack.push(myIdx);
      }
    }

    // Detect foreground package name from non-systemui nodes
    const appPkg =
      nodes.find((n) => n.packageName && n.packageName !== "com.android.systemui")?.packageName ||
      nodes[0]?.packageName ||
      undefined;

    // Compact filter: keep meaningful nodes (interactive, text/desc/hint, non-wrapper resource-id, or controls)
    const compact = nodes.filter(isMeaningfulCompactNode);

    const effectiveList = compact.length > 0 ? compact : nodes;
    return {
      appPackage: appPkg,
      display,
      elementCount: effectiveList.length,
      elements: effectiveList,
      allNodes: nodes,
    };
  }

  async describeUI(serial, { mode = "compact", x, y } = {}) {
    const fetchXml = async () => {
      try {
        const { stdout } = await this.adb(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"], {
          timeout: 15_000,
        });
        if (stdout && stdout.includes("<hierarchy")) return stdout;
      } catch {
        // fall back below
      }
      const { stdout } = await this.adb(
        serial,
        ["shell", "uiautomator dump /sdcard/.agy_ui_dump.xml >/dev/null 2>&1 && cat /sdcard/.agy_ui_dump.xml && rm -f /sdcard/.agy_ui_dump.xml"],
        { timeout: 15_000 }
      );
      return stdout;
    };

    const [display, xml] = await Promise.all([
      this.getDisplayInfo(serial, { forceRefresh: false }),
      fetchXml(),
    ]);

    if (mode === "raw") {
      return { mode, display, xml };
    }

    const parsed = this.parseUiAutomatorXml(xml, display);

    if (mode === "point" && x !== undefined && y !== undefined) {
      const px = Number(x);
      const py = Number(y);
      const hits = parsed.elements
        .filter((el) => px >= el.x && px <= el.x + el.width && py >= el.y && py <= el.y + el.height)
        .sort((a, b) => a.width * a.height - b.width * b.height || b.depth - a.depth);
      return {
        mode: "point",
        display,
        point: { x: px, y: py },
        element: hits[0] || null,
        ancestors: hits.slice(1, 6),
      };
    }

    if (mode === "full") {
      return {
        mode: "full",
        appPackage: parsed.appPackage,
        display,
        elementCount: parsed.allNodes.length,
        elements: parsed.allNodes,
      };
    }

    return {
      mode: "compact",
      appPackage: parsed.appPackage,
      display,
      elementCount: parsed.elementCount,
      elements: parsed.elements,
    };
  }

  async tap(
    serial,
    { x, y, id, text, desc, hint, exact, index, strict = false, count = 1, hold = 0 } = {}
  ) {
    let tx = x;
    let ty = y;
    let matched = null;
    let matchCount = undefined;
    let matchedBy = undefined;
    let ambiguous = undefined;
    let candidates = undefined;
    let occludedBy = undefined;
    const warnings = [];

    if (tx === undefined || ty === undefined) {
      if (!id && !text && !desc && !hint) {
        throw new Error("tap requires either (x, y) coordinates or one of id, text, desc, hint");
      }
      const ui = this.layoutInspector
        ? await this.layoutInspector.inspect(serial, { mode: "full", strategy: "full_wait" })
        : await this.describeUI(serial, { mode: "full" });
      const allNodes = Array.isArray(ui.elements) ? ui.elements : [];

      const { matches, matchedBy: mBy } = matchUiElements(allNodes, { id, text, desc, hint, exact });
      matchCount = matches.length;
      matchedBy = mBy;

      if (matchCount === 0) {
        const state = await this.getDeviceRuntimeState(serial).catch(() => null);
        const stateHint = state
          ? ` [screenOn=${state.screenOn}, keyguardLocked=${state.keyguardLocked}, foreground=${state.foregroundActivity || state.foregroundPackage || "unknown"}]`
          : "";
        throw new Error(
          `No UI element found matching ${JSON.stringify({ id, text, desc, hint, exact })}${stateHint}`
        );
      }

      if (index !== undefined && index !== null) {
        const idx = Math.trunc(Number(index));
        if (!Number.isInteger(idx) || idx < 0 || idx >= matchCount) {
          throw new Error(
            `Selector index ${index} out of range (matchCount=${matchCount}). Candidates: ${JSON.stringify(
              matches.slice(0, 6).map(summarizeUiNode)
            )}`
          );
        }
        matched = matches[idx];
      } else if (matchCount > 1) {
        ambiguous = true;
        candidates = matches.slice(0, 6).map(summarizeUiNode);
        if (strict) {
          throw new Error(
            `Ambiguous tap selector (matchCount=${matchCount}, matchedBy=${matchedBy}). Pass index, exact: true, or a more specific selector. Candidates: ${JSON.stringify(
              candidates
            )}`
          );
        }
        matched = matches[0];
        warnings.push(
          `Multiple elements matched (${matchCount} via ${matchedBy}); tapped index 0. Pass index, exact: true, or strict: true to disambiguate.`
        );
      } else {
        matched = matches[0];
      }

      tx = matched.cx;
      ty = matched.cy;

      // Best-effort z-order occlusion check against higher-index overlays/banners covering (tx, ty)
      const blocker = detectTapOcclusion(allNodes, matched, tx, ty, ui.display);
      if (blocker) {
        occludedBy = blocker;
        warnings.push(
          `Tap point (${tx}, ${ty}) may be covered by an overlapping element (${blocker.role}${blocker.id ? ` id=${blocker.id}` : ""}${blocker.text ? ` text=${JSON.stringify(blocker.text)}` : ""}).`
        );
      }
    }

    const rx = Math.round(Number(tx));
    const ry = Math.round(Number(ty));
    if (hold && hold > 0) {
      const holdMs = Math.max(150, Math.min(5000, Math.round(hold * 1000)));
      await this.adb(serial, ["shell", "input", "swipe", String(rx), String(ry), String(rx), String(ry), String(holdMs)]);
    } else {
      const n = Math.max(1, Math.min(5, Math.round(count || 1)));
      for (let i = 0; i < n; i++) {
        await this.adb(serial, ["shell", "input", "tap", String(rx), String(ry)]);
        if (i + 1 < n) await sleep(80);
      }
    }

    const out = { ok: true, x: rx, y: ry };
    if (matchCount !== undefined) out.matchCount = matchCount;
    if (matched) {
      out.matched = { ...summarizeUiNode(matched), matchedBy };
    }
    if (ambiguous) out.ambiguous = true;
    if (candidates) out.candidates = candidates;
    if (occludedBy) out.occludedBy = occludedBy;
    if (warnings.length > 0) out.warning = warnings.join(" ");
    return out;
  }

  async swipe(serial, opts = {}) {
    const { gesture, startX, startY, endX, endY, duration = 0.25 } = opts;
    const ms = Math.max(40, Math.min(4000, Math.round(Number(duration || 0.25) * 1000)));

    let sx = startX;
    let sy = startY;
    let ex = endX;
    let ey = endY;

    if (gesture) {
      const d = await this.getDisplayInfo(serial);
      const w = d.width;
      const h = d.height;
      switch (gesture) {
        case "up":
          sx = w * 0.5; sy = h * 0.78; ex = w * 0.5; ey = h * 0.24;
          break;
        case "down":
          sx = w * 0.5; sy = h * 0.26; ex = w * 0.5; ey = h * 0.78;
          break;
        case "left":
          sx = w * 0.84; sy = h * 0.5; ex = w * 0.16; ey = h * 0.5;
          break;
        case "right":
          sx = w * 0.16; sy = h * 0.5; ex = w * 0.84; ey = h * 0.5;
          break;
        case "back-edge":
          sx = 8; sy = h * 0.5; ex = w * 0.45; ey = h * 0.5;
          break;
        case "home-bar":
          sx = w * 0.5; sy = h - 12; ex = w * 0.5; ey = h * 0.55;
          break;
        case "notifications":
          sx = w * 0.5; sy = 12; ex = w * 0.5; ey = h * 0.65;
          break;
        default:
          throw new Error(`Unknown swipe gesture "${gesture}"`);
      }
    }

    if (sx === undefined || sy === undefined || ex === undefined || ey === undefined) {
      throw new Error("swipe requires either gesture preset or startX, startY, endX, endY");
    }

    await this.adb(serial, [
      "shell",
      "input",
      "swipe",
      String(Math.round(sx)),
      String(Math.round(sy)),
      String(Math.round(ex)),
      String(Math.round(ey)),
      String(ms),
    ]);

    return { ok: true, startX: Math.round(sx), startY: Math.round(sy), endX: Math.round(ex), endY: Math.round(ey), durationMs: ms };
  }

  async _tryAdbCmdClipboard(serial, text) {
    const safe = String(text ?? "");
    // Android 13+/OEM shells may support `cmd clipboard set text ...`; verify stdout/stderr for real acceptance
    const variants = [
      ["shell", "cmd", "clipboard", "set", "text", safe],
      ["shell", "cmd", "clipboard", "set-text", safe],
    ];
    for (const args of variants) {
      try {
        const { stdout, stderr } = await this.adb(serial, args, { timeout: 5000 });
        const combined = `${stdout || ""}\n${stderr || ""}`;
        if (!/Unknown command|No shell command|Can't find service|Exception|Error|Usage:/i.test(combined)) {
          return true;
        }
      } catch {
        // try next variant
      }
    }
    return false;
  }

  async _tryAdbKeyboardInput(serial, text) {
    try {
      const { stdout } = await this.adb(serial, ["shell", "settings", "get", "secure", "default_input_method"], {
        timeout: 3000,
      });
      if (!/adbkeyboard/i.test(stdout || "")) return false;
      const b64 = Buffer.from(String(text ?? ""), "utf8").toString("base64");
      await this.adb(serial, ["shell", "am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", b64], {
        timeout: 5000,
      });
      return true;
    } catch {
      return false;
    }
  }

  async typeText(
    serial,
    { text, key, keycode, clearFirst = false, pressEnter = false, method = "auto" } = {}
  ) {
    let methodUsed = null;
    let warning = undefined;

    if (clearFirst) {
      // Ctrl+A + Del (works across Android EditText / WebView)
      await this.adb(serial, ["shell", "input", "keycombination", "113", "29"]).catch(() => {});
      await this.adb(serial, ["shell", "input", "keyevent", "67"]).catch(() => {});
    }

    if (text !== undefined && text !== "") {
      const s = String(text);
      const isAscii = /^[\x20-\x7e]+$/.test(s);
      const preferPaste = method === "paste" || (method !== "keys" && (s.length > 1 || !isAscii));

      if (preferPaste) {
        let pasted = false;
        // 1. Primary IME-bypass path: scrcpy control channel SET_CLIPBOARD + paste=true
        // Works deterministically on Android 7–16 (MIUI/HyperOS/Pixel/Emulator) even with Telex/VNI IME active!
        if (this.streamServer) {
          try {
            const r = await this.streamServer.setClipboard(serial, s, true);
            methodUsed = r.method || "scrcpy-paste";
            pasted = true;
          } catch {
            // fall through to ADB clipboard / ADBKeyBoard
          }
        }

        // 2. Fallback: verified `cmd clipboard` + KEYCODE_PASTE (279)
        if (!pasted && (await this._tryAdbCmdClipboard(serial, s))) {
          await sleep(60);
          await this.adb(serial, ["shell", "input", "keyevent", "279"]);
          methodUsed = "cmd-clipboard-paste";
          pasted = true;
        }

        // 3. Fallback: ADBKeyBoard broadcast if enabled as active IME
        if (!pasted && (await this._tryAdbKeyboardInput(serial, s))) {
          methodUsed = "adbkeyboard";
          pasted = true;
        }

        if (!pasted) {
          if (method === "paste" || !isAscii) {
            throw new Error(
              "Deterministic clipboard paste failed (scrcpy-server and `cmd clipboard` unavailable). Install scrcpy (`brew install scrcpy`) or enable USB debugging (Security settings) on the device, or pass method='keys' for raw ASCII key events."
            );
          }
          // Last-resort fallback for ASCII in `auto` mode — explicitly warn caller about IME risk
          await this.adb(serial, ["shell", "input", "text", escapeAdbInputText(s)]);
          methodUsed = "keys-fallback";
          warning =
            "Clipboard paste transport unavailable; fell back to `input text` key events (active Telex/VNI IME may transform ASCII sequences).";
        }
      } else {
        if (!isAscii) {
          throw new Error("method='keys' only supports printable ASCII. Use method='auto' or method='paste' for Unicode text.");
        }
        const activeStream = this.streamServer?.streams?.get(serial);
        if (activeStream && activeStream.sendText(s, { method: "keys" })) {
          methodUsed = "scrcpy-keys";
        } else {
          await this.adb(serial, ["shell", "input", "text", escapeAdbInputText(s)]);
          methodUsed = "adb-keys";
        }
      }
    }

    if (key !== undefined || keycode !== undefined) {
      const code =
        keycode !== undefined
          ? Number(keycode)
          : ANDROID_KEYCODES[String(key).toLowerCase()];
      if (!Number.isFinite(code)) {
        throw new Error(`Unknown Android key "${key}".`);
      }
      await this.adb(serial, ["shell", "input", "keyevent", String(code)]);
      if (!methodUsed) methodUsed = "keyevent";
    }

    if (pressEnter) {
      await this.adb(serial, ["shell", "input", "keyevent", "66"]);
    }

    const res = { ok: true };
    if (methodUsed) res.methodUsed = methodUsed;
    if (warning) res.warning = warning;
    return res;
  }

  async setClipboard(serial, text) {
    const safe = String(text ?? "");
    if (this.streamServer) {
      try {
        return await this.streamServer.setClipboard(serial, safe, false);
      } catch {
        // fall through
      }
    }
    if (await this._tryAdbCmdClipboard(serial, safe)) {
      return { ok: true, method: "cmd-clipboard" };
    }
    const escaped = safe.replace(/'/g, "'\\''");
    await this.adb(
      serial,
      ["shell", `am broadcast -a clipper.set -e text '${escaped}' >/dev/null 2>&1 || true`],
      { timeout: 5000 }
    ).catch(() => {});
    return { ok: true, method: "fallback" };
  }

  async isNotificationShadeOpen(serial) {
    try {
      const { stdout } = await this.adb(serial, ["shell", "dumpsys", "window", "displays"], { timeout: 3000 });
      const matches = [...stdout.matchAll(/mCurrentFocus=([^\r\n]+)/g)]
        .map((m) => m[1].trim())
        .filter((v) => v && v !== "null");
      if (matches.length > 0) {
        const focusedShade = matches.some((m) =>
          /NotificationShade|ControlCenter|StatusBarExpanded|QuickSettings|\bStatusBar\b/i.test(m)
        );
        this.notifShadeState.set(serial, focusedShade);
        return focusedShade;
      }
    } catch {
      // Fall back to tracked toggle state
    }
    return Boolean(this.notifShadeState.get(serial));
  }

  async toggleNotificationShade(serial, { quickSettings = false, stream = null } = {}) {
    const isOpen = await this.isNotificationShadeOpen(serial);
    const label = quickSettings ? "quick-settings" : "notifications";
    if (isOpen) {
      if (!(stream && stream.sendHardwareButton("collapse"))) {
        await this.adb(serial, ["shell", "cmd", "statusbar", "collapse"]);
      }
      this.notifShadeState.set(serial, false);
      return { ok: true, button: label, expanded: false, action: "collapsed" };
    }
    if (!(stream && stream.sendHardwareButton(label))) {
      await this.adb(serial, ["shell", "cmd", "statusbar", quickSettings ? "expand-settings" : "expand-notifications"]);
    }
    this.notifShadeState.set(serial, true);
    return { ok: true, button: label, expanded: true, action: "expanded" };
  }

  async pressButton(serial, { button, longPress = false } = {}) {
    const b = String(button || "").toLowerCase();
    if (b === "notifications" || b === "notification-shade" || b === "toggle-notifications") {
      return this.toggleNotificationShade(serial, { quickSettings: false });
    }
    if (b === "quick-settings" || b === "settings-panel" || b === "toggle-quick-settings") {
      return this.toggleNotificationShade(serial, { quickSettings: true });
    }
    if (b === "expand-notifications") {
      await this.adb(serial, ["shell", "cmd", "statusbar", "expand-notifications"]);
      this.notifShadeState.set(serial, true);
      return { ok: true, button: b, expanded: true };
    }
    if (b === "expand-settings") {
      await this.adb(serial, ["shell", "cmd", "statusbar", "expand-settings"]);
      this.notifShadeState.set(serial, true);
      return { ok: true, button: b, expanded: true };
    }
    if (b === "collapse" || b === "collapse-panels") {
      await this.adb(serial, ["shell", "cmd", "statusbar", "collapse"]);
      this.notifShadeState.set(serial, false);
      return { ok: true, button: b, expanded: false };
    }
    if (b === "wake" || b === "wakeup") {
      await this.adb(serial, ["shell", "input", "keyevent", "224"]);
      const state = await this.getDeviceRuntimeState(serial).catch(() => null);
      return { ok: true, button: "wake", keycode: 224, idempotent: true, ...(state || {}) };
    }
    if (b === "unlock") {
      await this.adb(serial, ["shell", "input keyevent 224; wm dismiss-keyguard 2>/dev/null || true"]);
      const state = await this.getDeviceRuntimeState(serial).catch(() => null);
      return { ok: true, button: "unlock", ...(state || {}) };
    }
    if (b === "sleep") {
      await this.adb(serial, ["shell", "input", "keyevent", "223"]);
      const state = await this.getDeviceRuntimeState(serial).catch(() => null);
      return { ok: true, button: "sleep", keycode: 223, idempotent: true, ...(state || {}) };
    }
    const code = ANDROID_KEYCODES[b];
    if (code === undefined) {
      throw new Error(`Unknown hardware button "${button}".`);
    }
    const args = ["shell", "input", "keyevent"];
    if (longPress) args.push("--longpress");
    args.push(String(code));
    await this.adb(serial, args);
    return { ok: true, button: b, keycode: code, longPress };
  }

  async rotate(serial, direction) {
    const dir = String(direction || "left").toLowerCase();
    let cur = 0;
    try {
      const { stdout } = await this.adb(serial, ["shell", "settings get system user_rotation"], { timeout: 4000 });
      const n = parseInt(stdout.trim(), 10);
      if (Number.isFinite(n)) cur = ((n % 4) + 4) % 4;
    } catch {
      // fallback from displayCache
      const info = await this.getDisplayInfo(serial);
      cur = Math.round((info.rotation || 0) / 90) % 4;
    }

    let next = cur;
    if (dir === "left") next = (cur + 1) % 4;
    else if (dir === "right") next = (cur + 3) % 4;
    else if (dir === "portrait") next = 0;
    else if (dir === "landscape") next = 1;
    else if (dir === "landscape-right") next = 3;
    else if (dir === "portrait-upside-down") next = 2;

    await this.adb(serial, [
      "shell",
      `(wm user-rotation lock ${next} 2>/dev/null || true); settings put system accelerometer_rotation 0; settings put system user_rotation ${next}`,
    ]);
    if (/^emulator-\d+$/.test(serial)) {
      // Also update virtual accelerometer like Android Studio Running Devices
      const accelVectors = ["0:9.81:0", "9.81:0:0", "0:-9.81:0", "-9.81:0:0"];
      await this.emuCmd(serial, ["sensor", "set", "acceleration", accelVectors[next]], { timeout: 3000 }).catch(() => {});
    }
    await sleep(550);
    this.displayCache.delete(serial);
    const display = await this.getDisplayInfo(serial, { forceRefresh: true });
    return { ok: true, direction: dir, userRotation: next, display };
  }

  async listApps(serial, { includeSystem = false } = {}) {
    const args = ["shell", "pm", "list", "packages"];
    if (!includeSystem) args.push("-3");
    const { stdout } = await this.adb(serial, args, { timeout: 10_000 });
    const userPkgs = stdout
      .split(/\r?\n/)
      .map((l) => l.replace(/^package:/, "").trim())
      .filter(Boolean);

    const pinned = [
      { packageName: "com.android.chrome", name: "Chrome", type: "System" },
      { packageName: "com.android.settings", name: "Settings", type: "System" },
      { packageName: "com.google.android.apps.maps", name: "Maps", type: "System" },
      { packageName: "com.android.vending", name: "Play Store", type: "System" },
      { packageName: "com.google.android.apps.photos", name: "Photos", type: "System" },
      { packageName: "com.google.android.dialer", name: "Phone", type: "System" },
      { packageName: "com.google.android.apps.messaging", name: "Messages", type: "System" },
      { packageName: "com.android.camera2", name: "Camera", type: "System" },
      { packageName: "com.google.android.youtube", name: "YouTube", type: "System" },
    ];

    const seen = new Set();
    const apps = [];

    const genericTail = new Set(["dev", "prod", "uat", "stg", "staging", "debug", "release", "beta", "android", "app", "mobile", "free", "pro", "lite"]);
    const prettyPkgName = (pkg) => {
      const parts = pkg.split(".").filter(Boolean);
      let label = parts[parts.length - 1] || pkg;
      if (parts.length >= 2 && genericTail.has(label.toLowerCase())) {
        const prev = parts[parts.length - 2];
        label = label.toLowerCase() === "android" || label.toLowerCase() === "app" ? prev : `${prev} ${label}`;
      }
      return label.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    };

    for (const pkg of userPkgs) {
      seen.add(pkg);
      apps.push({
        packageName: pkg,
        name: prettyPkgName(pkg),
        type: includeSystem ? "Installed" : "User",
      });
    }

    if (!includeSystem) {
      // Check which pinned system apps actually exist on this device
      let allSet = null;
      try {
        const { stdout: allOut } = await this.adb(serial, ["shell", "pm", "list", "packages"], { timeout: 8000 });
        allSet = new Set(
          allOut
            .split(/\r?\n/)
            .map((l) => l.replace(/^package:/, "").trim())
            .filter(Boolean)
        );
      } catch {
        allSet = null;
      }
      for (const p of pinned) {
        if (seen.has(p.packageName)) continue;
        if (allSet && !allSet.has(p.packageName)) continue;
        apps.push(p);
      }
    }

    apps.sort((a, b) => {
      if (a.type !== b.type) return a.type === "User" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return apps;
  }

  async appControl(serial, { action, packageName, activity, apkPath, url, permission, includeSystem } = {}) {
    switch (action) {
      case "list": {
        const apps = await this.listApps(serial, { includeSystem: Boolean(includeSystem) });
        return { ok: true, count: apps.length, apps };
      }
      case "install": {
        if (!apkPath) throw new Error("apkPath is required for install");
        const { stdout } = await this.adb(serial, ["install", "-r", "-g", apkPath], { timeout: 120_000 });
        return { ok: true, action, apkPath, output: stdout.trim() };
      }
      case "uninstall": {
        if (!packageName) throw new Error("packageName is required for uninstall");
        const { stdout } = await this.adb(serial, ["uninstall", packageName], { timeout: 30_000 });
        return { ok: true, action, packageName, output: stdout.trim() };
      }
      case "launch": {
        if (!packageName) throw new Error("packageName is required for launch");
        if (activity) {
          const component = activity.includes("/") ? activity : `${packageName}/${activity}`;
          const { stdout } = await this.adb(serial, ["shell", "am", "start", "-n", component], { timeout: 15_000 });
          return { ok: true, action, packageName, component, output: stdout.trim() };
        }
        // Prefer deterministic launcher activity resolution (`cmd package resolve-activity --brief`)
        try {
          const { stdout: resOut } = await this.adb(
            serial,
            ["shell", "cmd", "package", "resolve-activity", "--brief", packageName],
            { timeout: 6000 }
          );
          const compLine = resOut
            .split(/\r?\n/)
            .map((l) => l.trim())
            .reverse()
            .find((l) => l.includes("/") && !l.startsWith("No activity"));
          if (compLine) {
            const { stdout } = await this.adb(serial, ["shell", "am", "start", "-n", compLine], { timeout: 15_000 });
            return { ok: true, action, packageName, component: compLine, output: stdout.trim() };
          }
        } catch {
          // fallback to monkey
        }
        const { stdout } = await this.adb(
          serial,
          ["shell", "monkey", "-p", packageName, "-c", "android.intent.category.LAUNCHER", "1"],
          { timeout: 15_000 }
        );
        return { ok: true, action, packageName, output: stdout.trim() };
      }
      case "force-stop":
      case "terminate": {
        if (!packageName) throw new Error("packageName is required for force-stop");
        await this.adb(serial, ["shell", "am", "force-stop", packageName], { timeout: 10_000 });
        return { ok: true, action: "force-stop", packageName };
      }
      case "kill": {
        if (!packageName) throw new Error("packageName is required for kill");
        const pidsBefore = await this.getPackagePids(serial, packageName);
        await this.adb(serial, ["shell", "am", "kill", packageName], { timeout: 10_000 });
        await sleep(120);
        const pidsAfter = await this.getPackagePids(serial, packageName);
        return {
          ok: true,
          action: "kill",
          packageName,
          pidsBefore,
          pidsAfter,
          note:
            pidsAfter.length > 0 && pidsBefore.length > 0
              ? "Process is still running (am kill only kills background/cached processes; send app to background first or use force-stop)."
              : "Killed background process without setting STOPPED state (preserves notifications & FCM wakeability).",
        };
      }
      case "top_activity":
      case "top-activity": {
        const state = await this.getDeviceRuntimeState(serial);
        return { ok: true, action: "top_activity", ...state };
      }
      case "clear-data": {
        if (!packageName) throw new Error("packageName is required for clear-data");
        const { stdout } = await this.adb(serial, ["shell", "pm", "clear", packageName], { timeout: 15_000 });
        return { ok: true, action, packageName, output: stdout.trim() };
      }
      case "open_url": {
        if (!url) throw new Error("url is required for open_url");
        const { stdout } = await this.adb(
          serial,
          ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", url],
          { timeout: 15_000 }
        );
        return { ok: true, action, url, output: stdout.trim() };
      }
      case "grant-permission": {
        if (!packageName || !permission) throw new Error("packageName and permission are required");
        await this.adb(serial, ["shell", "pm", "grant", packageName, permission]);
        return { ok: true, action, packageName, permission };
      }
      case "revoke-permission": {
        if (!packageName || !permission) throw new Error("packageName and permission are required");
        await this.adb(serial, ["shell", "pm", "revoke", packageName, permission]);
        return { ok: true, action, packageName, permission };
      }
      default:
        throw new Error(`Unsupported app_control action: ${action}`);
    }
  }

  async getExtendedState(serial) {
    const isEmu = /^emulator-\d+$/.test(serial);
    const result = {
      isEmulator: isEmu,
      appearance: "light",
      layoutBounds: false,
      animationScale: 1,
      battery: { level: 100, status: "charging", ac: true },
      snapshots: [],
      recording: this.recordings.has(serial),
    };

    try {
      const { stdout } = await this.adb(
        serial,
        [
          "shell",
          "echo night=$(cmd uimode night 2>/dev/null); echo layout=$(getprop debug.layout); echo anim=$(settings get global animator_duration_scale); dumpsys battery | grep -E 'level:|status:|AC powered:|USB powered:'; true",
        ],
        { timeout: 6000 }
      );
      if (/night=.*yes/i.test(stdout)) result.appearance = "dark";
      if (/layout=true/i.test(stdout)) result.layoutBounds = true;
      const animM = stdout.match(/anim=([0-9.]+)/);
      if (animM) result.animationScale = Number(animM[1]);
      const lvlM = stdout.match(/level:\s*(\d+)/);
      if (lvlM) result.battery.level = Number(lvlM[1]);
      const acM = stdout.match(/AC powered:\s*(true|false)/i);
      const usbM = stdout.match(/USB powered:\s*(true|false)/i);
      result.battery.ac = acM?.[1] === "true" || usbM?.[1] === "true";
      const stM = stdout.match(/status:\s*(\d+)/);
      if (stM) {
        const map = { 2: "charging", 3: "discharging", 4: "not-charging", 5: "full" };
        result.battery.status = map[Number(stM[1])] || "unknown";
      }
    } catch {
      // ignore
    }

    if (isEmu) {
      try {
        const raw = await this.emuCmd(serial, ["avd", "snapshot", "list"], { timeout: 6000 });
        const snaps = [];
        for (const line of raw.split(/\r?\n/)) {
          const t = line.trim();
          if (!t || /^List of snapshots/i.test(t) || /^ID\s+TAG/i.test(t) || /^---/.test(t)) continue;
          const cols = t.split(/\s+/);
          if (cols.length >= 2) {
            snaps.push({
              id: cols[0],
              tag: cols[1],
              size: cols[2] || "",
              date: cols.slice(3, 5).join(" "),
            });
          }
        }
        result.snapshots = snaps;
      } catch {
        result.snapshots = [];
      }
    }

    return result;
  }

  async deviceSettings(serial, opts = {}) {
    const results = {};

    if (opts.appearance === "dark" || opts.appearance === "light") {
      await this.adb(serial, ["shell", "cmd", "uimode", "night", opts.appearance === "dark" ? "yes" : "no"]);
      results.appearance = opts.appearance;
    }

    if (opts.location && typeof opts.location.lat === "number" && typeof opts.location.lng === "number") {
      const { lat, lng, altitude, speed } = opts.location;
      const args = ["geo", "fix", String(lng), String(lat)];
      if (typeof altitude === "number") args.push(String(altitude));
      if (typeof speed === "number") args.push("1", String(speed));
      await this.emuCmd(serial, args);
      results.location = { lat, lng, altitude };
    }

    if (opts.battery && typeof opts.battery === "object") {
      const { level, status, ac } = opts.battery;
      if (typeof level === "number") {
        const clamped = Math.max(0, Math.min(100, Math.round(level)));
        await this.emuCmd(serial, ["power", "capacity", String(clamped)]);
      }
      if (typeof ac === "boolean") {
        await this.emuCmd(serial, ["power", "ac", ac ? "on" : "off"]);
      }
      if (status) {
        await this.emuCmd(serial, ["power", "status", String(status)]);
      }
      results.battery = opts.battery;
    }

    if (opts.network && typeof opts.network === "object") {
      const { speed, delay, signal, data, voice, airplane } = opts.network;
      if (speed) await this.emuCmd(serial, ["network", "speed", String(speed)]);
      if (delay) await this.emuCmd(serial, ["network", "delay", String(delay)]);
      if (signal !== undefined) {
        const s = Math.max(0, Math.min(4, Math.round(Number(signal))));
        await this.emuCmd(serial, ["gsm", "signal-profile", String(s)]);
      }
      if (data) await this.emuCmd(serial, ["gsm", "data", String(data)]);
      if (voice) await this.emuCmd(serial, ["gsm", "voice", String(voice)]);
      if (typeof airplane === "boolean") {
        await this.adb(serial, ["shell", "cmd", "connectivity", "airplane-mode", airplane ? "enable" : "disable"]);
      }
      results.network = opts.network;
    }

    if (opts.phone && opts.phone.action) {
      const num = String(opts.phone.number || "5551234567").replace(/[^\d+*#]/g, "");
      const act = String(opts.phone.action).toLowerCase();
      if (!["call", "accept", "cancel", "hold"].includes(act)) {
        throw new Error(`Unsupported phone action: ${act}`);
      }
      await this.emuCmd(serial, ["gsm", act, num]);
      results.phone = { action: act, number: num };
    }

    if (opts.sms && opts.sms.message) {
      const num = String(opts.sms.number || "5551234567").replace(/[^\d+*#]/g, "");
      await this.emuCmd(serial, ["sms", "send", num, String(opts.sms.message)]);
      results.sms = { number: num, sent: true };
    }

    if (opts.fingerprint) {
      const fingerId = Math.max(1, Math.min(10, Math.round(Number(opts.fingerprint.fingerId || 1))));
      await this.emuCmd(serial, ["finger", "touch", String(fingerId)]);
      await sleep(180);
      await this.emuCmd(serial, ["finger", "remove"]).catch(() => {});
      results.fingerprint = { fingerId, touched: true };
    }

    if (opts.snapshot && opts.snapshot.action) {
      const act = String(opts.snapshot.action).toLowerCase();
      const name = String(opts.snapshot.name || "quick_snap").replace(/[^a-zA-Z0-9._-]/g, "_");
      if (act === "list") {
        const ext = await this.getExtendedState(serial);
        results.snapshot = { action: "list", snapshots: ext.snapshots };
      } else if (act === "save") {
        await this.emuCmd(serial, ["avd", "snapshot", "save", name], { timeout: 30_000 });
        results.snapshot = { action: "save", name, ok: true };
      } else if (act === "load") {
        await this.emuCmd(serial, ["avd", "snapshot", "load", name], { timeout: 30_000 });
        this.displayCache.delete(serial);
        results.snapshot = { action: "load", name, ok: true };
      } else if (act === "delete") {
        await this.emuCmd(serial, ["avd", "snapshot", "delete", name], { timeout: 20_000 });
        results.snapshot = { action: "delete", name, ok: true };
      } else {
        throw new Error(`Unsupported snapshot action: ${act}`);
      }
    }

    if (typeof opts.layoutBounds === "boolean") {
      await this.adb(serial, [
        "shell",
        `setprop debug.layout ${opts.layoutBounds ? "true" : "false"} && service call activity 1599295570 >/dev/null 2>&1 || true`,
      ]);
      results.layoutBounds = opts.layoutBounds;
    }

    if (opts.demoStatusBar === "demo") {
      await this.adb(serial, [
        "shell",
        [
          "settings put global sysui_demo_allowed 1",
          "am broadcast -a com.android.systemui.demo -e command enter",
          "am broadcast -a com.android.systemui.demo -e command clock -e hhmm 1200",
          "am broadcast -a com.android.systemui.demo -e command battery -e level 100 -e plugged false",
          "am broadcast -a com.android.systemui.demo -e command network -e wifi show -e level 4",
          "am broadcast -a com.android.systemui.demo -e command notifications -e visible false",
        ].join(" && "),
      ]);
      results.demoStatusBar = "demo";
    } else if (opts.demoStatusBar === "clear") {
      await this.adb(serial, ["shell", "am broadcast -a com.android.systemui.demo -e command exit"]);
      results.demoStatusBar = "clear";
    }

    if (typeof opts.animationScale === "number") {
      const sc = Math.max(0, Math.min(5, opts.animationScale));
      await this.adb(serial, [
        "shell",
        `settings put global window_animation_scale ${sc} && settings put global transition_animation_scale ${sc} && settings put global animator_duration_scale ${sc}`,
      ]);
      results.animationScale = sc;
    }

    if (typeof opts.clipboardText === "string") {
      await this.setClipboard(serial, opts.clipboardText);
      results.clipboard = "updated";
    }

    if (opts.wake === true) {
      await this.adb(serial, ["shell", "input keyevent 224; wm dismiss-keyguard 2>/dev/null || true"], {
        timeout: 5000,
      });
      const st = await this.getDeviceRuntimeState(serial).catch(() => null);
      results.wake = { ok: true, idempotent: true, ...(st || {}) };
    }

    if (opts.stayAwake !== undefined) {
      let mode = "false";
      if (opts.stayAwake === true) mode = "usb";
      else if (opts.stayAwake === false) mode = "false";
      else if (["usb", "ac", "wireless", "true", "false"].includes(String(opts.stayAwake).toLowerCase())) {
        mode = String(opts.stayAwake).toLowerCase();
      } else {
        throw new Error(`Invalid stayAwake mode: ${opts.stayAwake}`);
      }
      await this.adb(serial, ["shell", "svc", "power", "stayon", mode], { timeout: 5000 });
      results.stayAwake = mode;
    }

    return { ok: true, applied: results };
  }

  async toggleRecording(serial, { outputDir } = {}) {
    if (this.recordings.has(serial)) {
      const rec = this.recordings.get(serial);
      this.recordings.delete(serial);
      // Gracefully stop device-side screenrecord so MP4 moov atom finalizes cleanly
      await this.adb(serial, ["shell", "pkill -INT screenrecord || true"], { timeout: 5000 }).catch(() => {});
      await sleep(900);
      try {
        rec.proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      await fs.mkdir(path.dirname(rec.localPath), { recursive: true });
      await this.adb(serial, ["pull", rec.remotePath, rec.localPath], { timeout: 30_000 });
      await this.adb(serial, ["shell", "rm", "-f", rec.remotePath]).catch(() => {});
      return { ok: true, recording: false, savedPath: rec.localPath };
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const remotePath = `/sdcard/agy_rec_${Date.now()}.mp4`;
    const baseDir = outputDir ? path.resolve(outputDir) : path.join(os.homedir(), "Desktop");
    await fs.mkdir(baseDir, { recursive: true });
    const localPath = path.join(baseDir, `Android-Recording-${stamp}.mp4`);
    const adbBin = await this.resolveAdb();
    const proc = spawn(adbBin, ["-s", serial, "shell", "screenrecord", "--time-limit", "180", remotePath], {
      env: EXEC_ENV,
      stdio: "ignore",
    });
    proc.on("error", () => {
      if (this.recordings.get(serial)?.proc === proc) {
        this.recordings.delete(serial);
      }
    });
    proc.on("close", () => {
      if (this.recordings.get(serial)?.proc === proc) {
        this.recordings.delete(serial);
      }
    });
    this.recordings.set(serial, { proc, remotePath, localPath, startedAt: Date.now() });
    return { ok: true, recording: true, localPath };
  }

  async getDeviceRuntimeState(serial) {
    const cmd = [
      "dumpsys power 2>/dev/null | grep -m2 -E 'mWakefulness=|Display Power: state='",
      "dumpsys window policy 2>/dev/null | grep -m5 -E 'isStatusBarKeyguard=|mShowingLockscreen=|mDreamingLockscreen=|keyguardShowing=|KeyguardServiceDelegate|showing='",
      "dumpsys activity activities 2>/dev/null | grep -m3 -E 'topResumedActivity=|mResumedActivity:|ResumedActivity:'",
      "dumpsys window displays 2>/dev/null | grep -m2 -E 'mCurrentFocus=|mFocusedApp='",
      "true",
    ].join("; ");
    const { stdout } = await this.adb(serial, ["shell", cmd], { timeout: 5000 });
    return parseDeviceRuntimeState(stdout);
  }

  async getDeviceClock(serial) {
    try {
      const { stdout } = await this.adb(serial, ["shell", "date '+%Y %m-%d %H:%M:%S'"], { timeout: 3000 });
      const m = /^(\d{4})\s+(\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/.exec(stdout.trim());
      if (m) {
        const refYear = Number(m[1]);
        const ms = parseLogcatTimestampMs(m[2], `${m[3]}.999`, refYear);
        return { refYear, nowMs: ms, formatted: `${m[2]} ${m[3]}.000` };
      }
    } catch {
      // ignore
    }
    return { refYear: new Date().getUTCFullYear(), nowMs: null, formatted: null };
  }

  async getPackageUid(serial, packageName) {
    if (!packageName || !/^[a-zA-Z0-9._-]+$/.test(packageName)) return null;
    try {
      const { stdout } = await this.adb(serial, ["shell", "pm", "list", "packages", "-U", packageName], {
        timeout: 4000,
      });
      for (const line of stdout.split(/\r?\n/)) {
        const m = /^package:([^\s]+)\s+uid:(\d+)/.exec(line.trim());
        if (m && m[1] === packageName) return m[2];
      }
    } catch {
      // fallback below
    }
    try {
      const { stdout } = await this.adb(
        serial,
        ["shell", `dumpsys package ${packageName} 2>/dev/null | grep -m1 -E 'userId=|appId='`],
        { timeout: 4500 }
      );
      const m = /(?:userId|appId)=(\d+)/.exec(stdout);
      if (m) return m[1];
    } catch {
      // ignore
    }
    return null;
  }

  async getForegroundPackage(serial) {
    try {
      const st = await this.getDeviceRuntimeState(serial);
      if (st.foregroundPackage) return st.foregroundPackage;
    } catch {
      // fallback below
    }
    // Try ActivityManager first (Android 10–16), then WindowManager fallback
    const probes = [
      ["shell", "dumpsys", "activity", "activities"],
      ["shell", "dumpsys", "window", "displays"],
    ];
    for (const args of probes) {
      try {
        const { stdout } = await this.adb(serial, args, { timeout: 4500 });
        const patterns = [
          /topResumedActivity=ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//,
          /mResumedActivity:\s*ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//,
          /ResumedActivity:\s*ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//,
          /mCurrentFocus=Window\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//,
          /mFocusedApp=ActivityRecord\{[^\n]*?\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\//,
        ];
        for (const re of patterns) {
          const m = re.exec(stdout);
          if (m?.[1] && m[1] !== "NotificationShade") return m[1];
        }
      } catch {
        // try next probe
      }
    }
    return null;
  }

  async getRunningProcessMap(serial) {
    const map = new Map();
    try {
      const { stdout } = await this.adb(serial, ["shell", "ps", "-A", "-o", "PID,NAME"], { timeout: 5000 });
      for (const line of stdout.split(/\r?\n/)) {
        const m = /^\s*(\d+)\s+(\S+)/.exec(line);
        if (!m) continue;
        const pid = m[1];
        const procName = m[2];
        if (!procName.includes(".")) continue;
        const basePkg = procName.split(":")[0];
        if (!map.has(basePkg)) map.set(basePkg, []);
        map.get(basePkg).push(pid);
      }
    } catch {
      // ignore ps failure
    }
    return map;
  }

  async getPackagePids(serial, packageName) {
    if (!packageName) return [];
    const pidSet = new Set();
    try {
      const { stdout } = await this.adb(serial, ["shell", "pidof", packageName], { timeout: 4000 });
      for (const tok of stdout.trim().split(/\s+/)) {
        if (/^\d+$/.test(tok)) pidSet.add(tok);
      }
    } catch {
      // pidof returns exit code 1 when not running
    }
    // Also check subprocesses (e.g. pkg:remote, pkg:webview) via ps
    const procMap = await this.getRunningProcessMap(serial);
    const extra = procMap.get(packageName) || [];
    for (const pid of extra) pidSet.add(pid);
    return Array.from(pidSet);
  }

  async getLogApps(serial) {
    const [apps, foregroundPackage, procMap] = await Promise.all([
      this.listApps(serial, { includeSystem: false }).catch(() => []),
      this.getForegroundPackage(serial).catch(() => null),
      this.getRunningProcessMap(serial).catch(() => new Map()),
    ]);

    const byPkg = new Map();
    for (const a of apps) {
      const pids = procMap.get(a.packageName) || [];
      byPkg.set(a.packageName, {
        ...a,
        pids,
        isRunning: pids.length > 0,
        isForeground: a.packageName === foregroundPackage,
      });
    }

    if (foregroundPackage && !byPkg.has(foregroundPackage)) {
      const tail = foregroundPackage.split(".").pop() || foregroundPackage;
      const pretty = tail.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
      const pids = procMap.get(foregroundPackage) || [];
      byPkg.set(foregroundPackage, {
        packageName: foregroundPackage,
        name: pretty,
        type: "System",
        pids,
        isRunning: pids.length > 0,
        isForeground: true,
      });
    }

    const enriched = Array.from(byPkg.values());
    enriched.sort((a, b) => {
      if (a.isForeground !== b.isForeground) return a.isForeground ? -1 : 1;
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
      if (a.type !== b.type) return a.type === "User" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { ok: true, foregroundPackage, apps: enriched };
  }

  async readLogs(
    serial,
    {
      buffer = "main",
      packageName,
      tag,
      level,
      exactLevel = false,
      grep,
      regex,
      excludeTag,
      excludeGrep,
      sinceSeconds,
      since,
      lines = 220,
      clear = false,
    } = {}
  ) {
    const validBuffers = new Set(["main", "events", "system", "crash", "radio", "all"]);
    const buf = validBuffers.has(String(buffer || "main").toLowerCase())
      ? String(buffer || "main").toLowerCase()
      : "main";

    if (clear) {
      const clearArgs = buf === "all" ? ["logcat", "-b", "all", "-c"] : ["logcat", "-b", buf, "-c"];
      await this.adb(serial, clearArgs, { timeout: 5000 });
      return { ok: true, cleared: true, buffer: buf, lineCount: 0, totalScanned: 0, totalMatched: 0, logs: "" };
    }

    const maxLines = Math.max(1, Math.min(1000, Math.round(Number(lines) || 220)));
    // Events buffer entries are almost all 'I'; default to 'V' when buffer !== 'main' and caller didn't restrict level
    const defaultLvl = buf === "main" ? "I" : "V";
    const lvl = /^[VDIWEF]$/i.test(String(level || "")) ? String(level).toUpperCase() : defaultLvl;
    const isExact = Boolean(exactLevel);

    // Pre-validate explicit regex so invalid patterns fail fast before shelling out to adb
    if (grep) compileSearchMatcher(grep, { regex });
    if (excludeGrep) compileSearchMatcher(excludeGrep, { regex });

    let resolvedPackage = packageName ? String(packageName).trim() : null;
    if (resolvedPackage === "__foreground__") {
      resolvedPackage = await this.getForegroundPackage(serial);
      if (!resolvedPackage) {
        return {
          ok: true,
          buffer: buf,
          lineCount: 0,
          totalScanned: 0,
          totalMatched: 0,
          truncated: false,
          logs: "",
          resolvedPackage: null,
          resolvedUid: null,
          pids: [],
          matchedPids: [],
          pidChanged: false,
          appNotRunning: false,
          note: "No foreground app detected on screen.",
        };
      }
    }

    let runningPids = [];
    let resolvedUid = null;
    let appNotRunning = false;
    if (resolvedPackage) {
      [runningPids, resolvedUid] = await Promise.all([
        this.getPackagePids(serial, resolvedPackage),
        this.getPackageUid(serial, resolvedPackage),
      ]);
      if (runningPids.length === 0) {
        appNotRunning = true;
      }
    }

    const hasFilter = Boolean(
      grep ||
        tag ||
        excludeTag ||
        excludeGrep ||
        isExact ||
        sinceSeconds ||
        since ||
        resolvedPackage ||
        buf !== "main"
    );

    const clockPromise =
      sinceSeconds || since
        ? this.getDeviceClock(serial)
        : Promise.resolve({ refYear: new Date().getUTCFullYear(), nowMs: null, formatted: null });

    // Pull FULL requested buffer whenever ANY filter is active so noisy OEM ROMs (MIUI/HyperOS)
    // NEVER truncate target logs before grep/tag/exclude/package filtering runs!
    const dumpLogcat = async ({ uid = null, pidList = [], tailLimit = null } = {}) => {
      const args = ["logcat", "-d", "-v", "time", "-b", buf];
      if (tailLimit) args.push("-t", String(tailLimit));
      if (uid) {
        args.push(`--uid=${uid}`);
      } else if (pidList.length > 0) {
        for (const pid of pidList) args.push("--pid", pid);
      }
      // Keep fast unfiltered main polling lightweight; when filtering, dump full buffer and filter in JS
      if (!hasFilter) {
        args.push(`*:${lvl}`);
      }
      const { stdout } = await this.adb(serial, args, { timeout: 20_000, maxBuffer: 48 * 1024 * 1024 });
      return stdout;
    };

    let stdout = "";
    let usedUidFilter = false;
    let fallbackToPackageMention = false;
    let note = null;

    // Note: `events` buffer is logged by system_server (UID 1000) with package names in payload,
    // so NEVER pass `--uid` or `--pid` for `events`; filter by package mention / PIDs in JS instead!
    if (resolvedPackage && buf === "events") {
      stdout = await dumpLogcat();
      fallbackToPackageMention = true;
    } else if (resolvedPackage && resolvedUid) {
      try {
        stdout = await dumpLogcat({ uid: resolvedUid });
        usedUidFilter = true;
      } catch {
        // Older/custom OEM logcat without --uid support -> scan full buffer & match PIDs + package mentions
        stdout = await dumpLogcat();
        fallbackToPackageMention = true;
        note = "Device logcat does not support --uid; filtered by running PIDs and package mentions.";
      }
      // If app is stopped/crashed and UID dump returned empty (e.g. crash logged by system_server), also scan full buffer for package mentions
      if (usedUidFilter && appNotRunning && stdout.trim().length === 0) {
        stdout = await dumpLogcat();
        usedUidFilter = false;
        fallbackToPackageMention = true;
        note = "App is not currently running; scanned full buffer for recent crash/system mentions.";
      }
    } else if (resolvedPackage) {
      stdout = await dumpLogcat();
      fallbackToPackageMention = true;
      if (appNotRunning) {
        note = "App is not running and UID could not be resolved; filtered by package mentions.";
      }
    } else {
      stdout = await dumpLogcat({ tailLimit: hasFilter ? null : Math.max(maxLines * 2, 600) });
    }

    const clock = await clockPromise;
    const filtered = filterLogcatLines(stdout, {
      level: lvl,
      exactLevel: isExact,
      tag,
      excludeTag,
      grep,
      regex,
      excludeGrep,
      since,
      sinceSeconds,
      referenceNowMs: clock.nowMs,
      refYear: clock.refYear,
      allowedPids: fallbackToPackageMention && runningPids.length > 0 ? runningPids : null,
      packageMention: fallbackToPackageMention ? resolvedPackage : null,
      lines: maxLines,
    });

    const runningPidSet = new Set(runningPids.map(String));
    const previousPids =
      resolvedPackage && usedUidFilter
        ? filtered.matchedPids.filter((p) => !runningPidSet.has(String(p)))
        : [];
    const pidChanged = previousPids.length > 0;
    if (pidChanged && !note) {
      note = `Included logs from previous/restarted PID(s): ${previousPids.join(", ")} (current PIDs: ${runningPids.join(", ") || "none"}) via UID ${resolvedUid}.`;
    }

    return {
      ok: true,
      buffer: buf,
      lineCount: filtered.lineCount,
      totalScanned: filtered.totalScanned,
      totalMatched: filtered.totalMatched,
      truncated: filtered.truncated,
      logs: filtered.logs,
      resolvedPackage,
      resolvedUid,
      pids: runningPids,
      matchedPids: filtered.matchedPids,
      pidChanged,
      appNotRunning,
      levelCounts: filtered.levelCounts,
      note,
    };
  }

  async inspectSystem(
    serial,
    {
      service,
      section,
      component,
      noredact,
      packageName,
      grep,
      regex,
      contextLines = 0,
      maxLines = 200,
      tail = false,
    } = {}
  ) {
    const ALLOWED_SERVICES = new Set([
      "notification",
      "systemui",
      "activity",
      "window",
      "package",
      "jobscheduler",
      "alarm",
      "connectivity",
      "power",
      "battery",
      "input_method",
      "deviceidle",
      "usagestats",
    ]);
    const svc = String(service || "").toLowerCase().trim();
    if (!ALLOWED_SERVICES.has(svc)) {
      throw new Error(
        `Unsupported inspect_system service "${service}". Allowed: ${Array.from(ALLOWED_SERVICES).join(", ")}`
      );
    }

    const safeToken = (val, label) => {
      const s = String(val || "").trim();
      if (!s) return null;
      if (!/^[a-zA-Z0-9._:/$-]{1,120}$/.test(s)) {
        throw new Error(`Invalid ${label}: "${val}"`);
      }
      return s;
    };

    const sec = safeToken(section, "section");
    const pkg = safeToken(packageName, "packageName");
    const comp = safeToken(component, "component");

    // Pre-validate explicit regex
    if (grep) compileSearchMatcher(grep, { regex });

    let args;
    let implicitGrep = null;
    let filterPkgInJs = Boolean(pkg);

    switch (svc) {
      case "notification": {
        args = ["shell", "dumpsys", "notification"];
        if (noredact !== false) args.push("--noredact");
        if (sec && sec !== "all" && sec !== "noredact") {
          if (["bubbles", "channels", "records", "ranking", "snoozed"].includes(sec.toLowerCase())) {
            implicitGrep =
              sec.toLowerCase() === "bubbles"
                ? "bubble|mAllowBubble|isBubble|BubbleMetadata|NotificationRecord"
                : sec.toLowerCase() === "channels"
                  ? "NotificationChannel|AppSettings|mImportance|mAllowBubbles"
                  : sec.toLowerCase() === "records"
                    ? "NotificationRecord|groupKey|groupAlertBehavior|flags=|mBuzzBeepBlinkCode"
                    : sec;
          } else {
            args.push(sec);
          }
        }
        break;
      }
      case "systemui": {
        args = ["shell", "dumpsys", "activity", "service", "com.android.systemui/.SystemUIService"];
        if (sec && sec.toLowerCase() === "buffers") {
          args.push("buffers");
        } else if (sec && sec.toLowerCase() !== "all") {
          implicitGrep =
            sec.toLowerCase() === "bubbles"
              ? "BubbleController|BubbleData|BubbleStack|Bubble|InterruptionStateProvider"
              : sec.toLowerCase() === "notifications"
                ? "Notification|InterruptionStateProvider|NotifPipeline|Shade"
                : sec.toLowerCase() === "keyguard"
                  ? "Keyguard|Bouncer|Lockscreen"
                  : sec;
        }
        break;
      }
      case "activity": {
        args = ["shell", "dumpsys", "activity"];
        if (sec === "service" && comp) {
          args.push("service", comp);
        } else {
          args.push(sec || "activities");
        }
        break;
      }
      case "window": {
        args = ["shell", "dumpsys", "window", sec || "displays"];
        break;
      }
      case "package": {
        args = ["shell", "dumpsys", "package"];
        if (pkg) {
          args.push(pkg);
          filterPkgInJs = false;
        } else if (sec) {
          args.push(sec);
        }
        break;
      }
      default: {
        args = ["shell", "dumpsys", svc];
        if (sec) args.push(sec);
        break;
      }
    }

    const { stdout } = await this.adb(serial, args, { timeout: 20_000, maxBuffer: 48 * 1024 * 1024 });
    let effectiveOutput = stdout;
    if (implicitGrep) {
      const secFiltered = filterDumpsysOutput(effectiveOutput, {
        grep: implicitGrep,
        regex: true,
        contextLines: Math.max(contextLines || 0, 3),
        maxLines: 4000,
      });
      effectiveOutput = secFiltered.output;
    }

    const filtered = filterDumpsysOutput(effectiveOutput, {
      packageName: filterPkgInJs ? pkg : null,
      grep,
      regex,
      contextLines,
      maxLines,
      tail,
    });

    return {
      ok: true,
      service: svc,
      section: sec || null,
      command: `adb ${args.join(" ")}`,
      ...filtered,
    };
  }

  async waitForUi(
    serial,
    {
      id,
      text,
      desc,
      hint,
      exact,
      state = "present",
      timeoutMs = 10_000,
      intervalMs = 500,
      fast = false,
    } = {}
  ) {
    if (!id && !text && !desc && !hint) {
      throw new Error("wait_for_ui requires at least one selector: id, text, desc, or hint");
    }
    const targetState = state === "gone" ? "gone" : "present";
    const timeout = Math.max(500, Math.min(60_000, Math.round(Number(timeoutMs) || 10_000)));
    const interval = Math.max(150, Math.min(5000, Math.round(Number(intervalMs) || 500)));
    const startedAt = Date.now();
    const deadline = startedAt + timeout;
    let attempts = 0;
    let lastMatchCount = 0;
    let lastMatches = [];
    let lastMatchedBy = null;

    while (true) {
      attempts++;
      try {
        const ui = this.layoutInspector
          ? await this.layoutInspector.inspect(serial, {
              mode: "full",
              strategy: fast ? "hybrid" : "full_wait",
            })
          : await this.describeUI(serial, { mode: "full" });
        const allNodes = Array.isArray(ui.elements) ? ui.elements : [];
        const res = matchUiElements(allNodes, { id, text, desc, hint, exact });
        lastMatchCount = res.matches.length;
        lastMatches = res.matches;
        lastMatchedBy = res.matchedBy;

        const satisfied = targetState === "present" ? lastMatchCount > 0 : lastMatchCount === 0;
        if (satisfied) {
          const runtimeState = await this.getDeviceRuntimeState(serial).catch(() => null);
          return {
            ok: true,
            satisfied: true,
            state: targetState,
            elapsedMs: Date.now() - startedAt,
            attempts,
            matchCount: lastMatchCount,
            matched: lastMatches[0] ? { ...summarizeUiNode(lastMatches[0]), matchedBy: lastMatchedBy } : null,
            candidates: lastMatchCount > 1 ? lastMatches.slice(0, 5).map(summarizeUiNode) : undefined,
            runtimeState,
          };
        }
      } catch {
        // Transient UI dump error during screen transition — retry until timeout
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(interval, remaining));
    }

    const runtimeState = await this.getDeviceRuntimeState(serial).catch(() => null);
    return {
      ok: false,
      satisfied: false,
      timedOut: true,
      state: targetState,
      elapsedMs: Date.now() - startedAt,
      attempts,
      matchCount: lastMatchCount,
      runtimeState,
    };
  }

  async waitForLog(
    serial,
    {
      buffer = "main",
      packageName,
      tag,
      level = "V",
      exactLevel = false,
      grep,
      regex,
      excludeTag,
      excludeGrep,
      sinceSeconds,
      fromNow = true,
      timeoutMs = 10_000,
      intervalMs = 500,
      maxMatches = 20,
    } = {}
  ) {
    if (!grep && !tag) {
      throw new Error("wait_for_log requires at least grep or tag");
    }
    if (grep) compileSearchMatcher(grep, { regex });
    if (excludeGrep) compileSearchMatcher(excludeGrep, { regex });

    const timeout = Math.max(500, Math.min(60_000, Math.round(Number(timeoutMs) || 10_000)));
    const interval = Math.max(200, Math.min(5000, Math.round(Number(intervalMs) || 500)));
    const limit = Math.max(1, Math.min(100, Math.round(Number(maxMatches) || 20)));
    const startedAt = Date.now();
    const deadline = startedAt + timeout;

    let sinceStr = undefined;
    if (sinceSeconds === undefined && fromNow) {
      const clk = await this.getDeviceClock(serial);
      if (clk.formatted) sinceStr = clk.formatted;
    }

    let attempts = 0;
    let lastMeta = null;

    while (true) {
      attempts++;
      const res = await this.readLogs(serial, {
        buffer,
        packageName,
        tag,
        level,
        exactLevel,
        grep,
        regex,
        excludeTag,
        excludeGrep,
        sinceSeconds,
        since: sinceStr,
        lines: limit,
      });
      lastMeta = res;
      if (res.lineCount > 0) {
        return {
          ok: true,
          matched: true,
          elapsedMs: Date.now() - startedAt,
          attempts,
          buffer: res.buffer,
          matchCount: res.totalMatched,
          returnedLines: res.lineCount,
          resolvedPackage: res.resolvedPackage,
          resolvedUid: res.resolvedUid,
          matchedPids: res.matchedPids,
          logs: res.logs,
        };
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(interval, remaining));
    }

    return {
      ok: false,
      matched: false,
      timedOut: true,
      elapsedMs: Date.now() - startedAt,
      attempts,
      buffer: lastMeta?.buffer || buffer,
      totalScanned: lastMeta?.totalScanned ?? 0,
      resolvedPackage: lastMeta?.resolvedPackage ?? null,
      resolvedUid: lastMeta?.resolvedUid ?? null,
      logs: "",
    };
  }

  // =========================================================================
  // Network Inspector (Focus-Aware MITM Proxy + Direct App CDP for RN/WebView)
  // =========================================================================
  getNetworkStatus(serial = null) {
    const proxyStatus = this.networkProxy.getStatus();
    const cdpStatus = this.cdpNetwork.getStatus();
    const source = this.networkSource === "cdp" ? "cdp" : "proxy";
    const targetSerial = serial || this.networkTargetSerial;
    return {
      ...proxyStatus,
      proxyRunning: proxyStatus.running,
      source,
      running: source === "cdp" ? cdpStatus.running : proxyStatus.running,
      entryCount: source === "cdp" ? cdpStatus.entryCount : proxyStatus.entryCount,
      cdp: cdpStatus,
      cdpTargets: this.cdpTargets,
      activeMetroPorts: this.cdpActiveMetroPorts,
      platform: "android",
      activeSerial: this.networkTargetSerial,
      caPushed: Boolean(targetSerial && this.networkCaPushedSerials.has(targetSerial)),
      networkSecurityConfigSnippet: ANDROID_NETWORK_SECURITY_SNIPPET,
    };
  }

  _cleanupWebViewForwardsSync() {
    if (!this.cdpForwardCache.size) return;
    const adbBin = this._adbBin || "adb";
    const opts = { env: EXEC_ENV, timeout: 2000, stdio: "ignore" };
    for (const item of this.cdpForwardCache.values()) {
      try {
        execFileSync(adbBin, ["-s", item.serial, "forward", "--remove", `tcp:${item.localPort}`], opts);
      } catch {}
    }
    this.cdpForwardCache.clear();
  }

  async _cleanupWebViewForwards() {
    if (!this.cdpForwardCache.size) return;
    const items = Array.from(this.cdpForwardCache.values());
    this.cdpForwardCache.clear();
    await Promise.all(
      items.map((item) =>
        this.adb(item.serial, ["forward", "--remove", `tcp:${item.localPort}`], { timeout: 3000 }).catch(() => {})
      )
    );
  }

  async listCdpTargets(serial = null, { metroPorts } = {}) {
    if (Array.isArray(metroPorts) && metroPorts.length > 0) {
      this.cdpMetroPorts = metroPorts;
    }
    const [metroRes, webviewTargets] = await Promise.all([
      discoverMetroTargets({ ports: this.cdpMetroPorts }).catch(() => ({ targets: [], activeMetroPorts: [] })),
      serial
        ? discoverAndroidWebViewTargets({
            serial,
            adb: (s, a, o) => this.adb(s, a, o),
            forwardCache: this.cdpForwardCache,
          }).catch(() => [])
        : Promise.resolve([]),
    ]);

    const merged = [...metroRes.targets, ...webviewTargets];
    // Prefer Android targets (non-iPhone/iPad) and Fusebox targets first
    merged.sort((a, b) => {
      const score = (t) => {
        let s = 0;
        const dev = String(t.deviceName || "").toLowerCase();
        if (t.kind === "metro") {
          if (dev && !/iphone|ipad|ios/i.test(dev)) s += 4;
          else if (/iphone|ipad|ios/i.test(dev)) s -= 2;
          if (t.isFusebox) s += 2;
        } else if (t.kind === "webview") {
          s += 3;
        } else if (t.kind === "chrome") {
          s += 1;
        }
        return s;
      };
      return score(b) - score(a);
    });

    this.cdpTargets = merged;
    this.cdpActiveMetroPorts = metroRes.activeMetroPorts || [];
    return {
      targets: this.cdpTargets,
      activeMetroPorts: this.cdpActiveMetroPorts,
    };
  }

  async startCdpCapture(serial, { targetId, wsUrl, metroPorts } = {}) {
    if (this.networkProxy.running) {
      await this.stopNetworkCapture();
    }
    this.networkSource = "cdp";

    const discovered = await this.listCdpTargets(serial, { metroPorts });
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
          ? `Metro is running on :${discovered.activeMetroPorts.join(", :")}, but no app is currently connected to Metro.`
          : `No Metro dev server (${this.cdpMetroPorts.join("/")}) or Android WebView DevTools socket was found.`;
      throw new Error(
        `${metroHint} Open your React Native / Expo app (or a debuggable WebView) on the device and try again.`
      );
    }

    await this.cdpNetwork.connect(chosen, {
      rediscoverFn: async (prev) => {
        const next = await this.listCdpTargets(serial);
        if (!next.targets.length) return null;
        return (
          next.targets.find((t) => t.kind === prev?.kind && t.appId && t.appId === prev?.appId && t.port === prev?.port) ||
          next.targets.find((t) => t.kind === prev?.kind && t.appId && t.appId === prev?.appId) ||
          next.targets.find((t) => t.kind === prev?.kind) ||
          next.targets[0]
        );
      },
    });

    return { ok: true, ...this.getNetworkStatus(serial) };
  }

  async stopCdpCapture() {
    await this.cdpNetwork.stop({ keepEntries: true });
    await this._cleanupWebViewForwards();
    return { ok: true, ...this.getNetworkStatus(this.networkTargetSerial) };
  }

  async _clearAndroidProxy(serial, port) {
    if (!serial) return;
    await this.adb(serial, ["shell", "settings", "put", "global", "http_proxy", ":0"], { timeout: 5000 }).catch(() => {});
    await this.adb(serial, ["shell", "settings", "delete", "global", "http_proxy"], { timeout: 5000 }).catch(() => {});
    if (port) {
      await this.adb(serial, ["reverse", "--remove", `tcp:${port}`], { timeout: 5000 }).catch(() => {});
    }
  }

  async startNetworkCapture(serial, { mitm = true, focusDomains, captureMode } = {}) {
    if (!serial) throw new Error("A running Android emulator or device is required to start proxy network capture.");

    if (this.cdpNetwork.running) {
      await this.stopCdpCapture();
    }
    this.networkSource = "proxy";

    // Clean up any previous target device first
    if (this.networkTargetSerial && this.networkTargetSerial !== serial) {
      await this._clearAndroidProxy(this.networkTargetSerial, this.networkTargetPort);
      this.networkTargetSerial = null;
      this.networkTargetPort = null;
    }

    if (Array.isArray(focusDomains)) {
      this.networkProxy.setFocusDomains(focusDomains, { mode: captureMode });
    } else if (captureMode === "focus" || captureMode === "all") {
      this.networkProxy.setCaptureMode(captureMode);
    }

    this.networkProxy.setMitmEnabled(mitm !== false);
    const st = await this.networkProxy.start(0);

    try {
      await this.adb(serial, ["reverse", `tcp:${st.port}`, `tcp:${st.port}`], { timeout: 8000 });
      await this.adb(serial, ["shell", "settings", "put", "global", "http_proxy", `127.0.0.1:${st.port}`], {
        timeout: 8000,
      });
      this.networkTargetSerial = serial;
      this.networkTargetPort = st.port;
      return { ok: true, ...this.getNetworkStatus(serial) };
    } catch (err) {
      await this._clearAndroidProxy(serial, st.port).catch(() => {});
      await this.networkProxy.stop().catch(() => {});
      throw new Error(`Failed to configure Android proxy on ${serial}: ${err?.message || err}`);
    }
  }

  async stopNetworkCapture() {
    const serial = this.networkTargetSerial;
    const port = this.networkTargetPort;
    this.networkTargetSerial = null;
    this.networkTargetPort = null;

    if (serial) {
      await this._clearAndroidProxy(serial, port);
    }
    await this.networkProxy.stop();
    return { ok: true, ...this.getNetworkStatus(serial) };
  }

  stopNetworkCaptureSync() {
    const serial = this.networkTargetSerial;
    const port = this.networkTargetPort;
    this.networkTargetSerial = null;
    this.networkTargetPort = null;
    if (!serial) return;

    const adbBin = this._adbBin || "adb";
    const opts = { env: EXEC_ENV, timeout: 2500, stdio: "ignore" };
    try {
      execFileSync(adbBin, ["-s", serial, "shell", "settings", "put", "global", "http_proxy", ":0"], opts);
    } catch {}
    try {
      execFileSync(adbBin, ["-s", serial, "shell", "settings", "delete", "global", "http_proxy"], opts);
    } catch {}
    if (port) {
      try {
        execFileSync(adbBin, ["-s", serial, "reverse", "--remove", `tcp:${port}`], opts);
      } catch {}
    }
  }

  async installNetworkCA(serial) {
    if (!serial) throw new Error("A running Android emulator or device is required to install the CA certificate.");
    const paths = await this.networkProxy.ca.ensureCA();
    const remotePath = "/sdcard/Download/Antigravity-Proxy-CA.crt";
    await this.adb(serial, ["push", paths.caCrtPath, remotePath], { timeout: 10_000 });

    const sdkRes = await this.adb(serial, ["shell", "getprop", "ro.build.version.sdk"], { timeout: 4000 }).catch(
      () => ({ stdout: "30" })
    );
    const sdk = Number.parseInt(String(sdkRes?.stdout || "30").trim(), 10) || 30;

    // Android 11+ (API 30+) blocks CA installation via android.credentials.INSTALL from Shell/Files
    // ("Install CA certificates in Settings"). Open the deepest exported Security Settings screen instead.
    const candidateActions =
      sdk >= 30
        ? [
            "com.android.settings.security.SECURITY_ADVANCED_SETTINGS",
            "com.android.settings.MORE_SECURITY_PRIVACY_SETTINGS",
            "android.settings.SECURITY_SETTINGS",
          ]
        : ["android.credentials.INSTALL", "android.settings.SECURITY_SETTINGS"];

    let openedSettingsAction = null;
    for (const intentAction of candidateActions) {
      try {
        const res = await this.adb(serial, ["shell", "am", "start", "-a", intentAction], { timeout: 6000 });
        const combined = `${res?.stdout || ""}\n${res?.stderr || ""}`;
        if (!/Error:|Exception|unable to resolve/i.test(combined)) {
          openedSettingsAction = intentAction;
          break;
        }
      } catch {
        // try next fallback action
      }
    }

    this.networkCaPushedSerials.add(serial);
    return {
      ok: true,
      remotePath,
      sdk,
      openedSettingsAction,
      caCrtPath: paths.caCrtPath,
      caPemPath: paths.caPemPath,
      instructions:
        sdk >= 30
          ? "In Android Settings: Encryption & credentials → Install a certificate → CA certificate → Install anyway → select Download/Antigravity-Proxy-CA.crt. For Android 7+ apps, also trust user CAs in debug res/xml/network_security_config.xml."
          : "Select 'CA certificate' and pick Download/Antigravity-Proxy-CA.crt. For Android 7+ apps, also trust user CAs in debug res/xml/network_security_config.xml.",
      ...this.getNetworkStatus(serial),
    };
  }

  async networkAction(serial, args = {}) {
    const action = args.action || "list";
    const activeSource = args.source === "cdp" || args.source === "proxy" ? args.source : this.networkSource;

    switch (action) {
      case "status":
        return { ok: true, ...this.getNetworkStatus(serial) };
      case "set_source": {
        this.networkSource = args.source === "cdp" ? "cdp" : "proxy";
        if (this.networkSource === "cdp") {
          await this.listCdpTargets(serial, { metroPorts: args.metroPorts }).catch(() => {});
        }
        return { ok: true, ...this.getNetworkStatus(serial) };
      }
      case "list_cdp_targets": {
        const res = await this.listCdpTargets(serial, { metroPorts: args.metroPorts });
        return { ok: true, ...res, ...this.getNetworkStatus(serial) };
      }
      case "set_focus":
        this.networkProxy.setFocusDomains(args.focusDomains ?? [], { mode: args.captureMode });
        return { ok: true, ...this.getNetworkStatus(serial) };
      case "add_focus": {
        const pat = args.pattern || args.host;
        if (!pat) throw new Error("pattern or host is required for add_focus.");
        this.networkProxy.addFocusDomain(pat, { switchToFocus: args.switchToFocus !== false });
        return { ok: true, ...this.getNetworkStatus(serial) };
      }
      case "remove_focus": {
        const pat = args.pattern || args.host;
        if (!pat) throw new Error("pattern or host is required for remove_focus.");
        this.networkProxy.removeFocusDomain(pat);
        return { ok: true, ...this.getNetworkStatus(serial) };
      }
      case "set_capture_mode":
        this.networkProxy.setCaptureMode(args.captureMode === "focus" ? "focus" : "all");
        return { ok: true, ...this.getNetworkStatus(serial) };
      case "start":
        if (activeSource === "cdp") {
          return await this.startCdpCapture(serial, {
            targetId: args.targetId,
            wsUrl: args.wsUrl,
            metroPorts: args.metroPorts,
          });
        }
        return await this.startNetworkCapture(serial, {
          mitm: args.mitm !== false,
          focusDomains: args.focusDomains,
          captureMode: args.captureMode,
        });
      case "stop":
        if (args.source === "cdp") return await this.stopCdpCapture();
        if (args.source === "proxy") return await this.stopNetworkCapture();
        if (this.cdpNetwork.running) await this.stopCdpCapture();
        if (this.networkProxy.running || this.networkTargetSerial) await this.stopNetworkCapture();
        return { ok: true, ...this.getNetworkStatus(serial) };
      case "list": {
        const engine = activeSource === "cdp" ? this.cdpNetwork : this.networkProxy;
        return {
          ok: true,
          ...this.getNetworkStatus(serial),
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
        return { ok: true, ...this.getNetworkStatus(serial), entries: [], total: 0, hiddenNoiseCount: 0 };
      case "set_mitm":
        this.networkProxy.setMitmEnabled(Boolean(args.mitm));
        return { ok: true, ...this.getNetworkStatus(serial) };
      case "bypass_host":
        if (!args.host) throw new Error("host is required for bypass_host.");
        this.networkProxy.addPassthroughHost(args.host);
        return { ok: true, ...this.getNetworkStatus(serial) };
      case "unbypass_host":
        if (!args.host) throw new Error("host is required for unbypass_host.");
        this.networkProxy.removePassthroughHost(args.host);
        return { ok: true, ...this.getNetworkStatus(serial) };
      case "install_ca":
        return await this.installNetworkCA(serial);
      default:
        throw new Error(`Unsupported network action: ${action}`);
    }
  }
}
