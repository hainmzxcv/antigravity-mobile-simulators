/**
 * Shared Network Inspector Engine (AGY Minimal)
 * - Chrome DevTools Resource Type classification & multi-select filter + query token parser + sort engine
 * - Syntax-highlighted JSON viewer (Pretty / Interactive Collapsible Tree / Raw)
 * - Image, SVG, Audio & Video inline previewer with Checker / Dark / Light stage, zoom & download
 */

export const RESOURCE_TYPE_TABS = [
  { key: "all", label: "All" },
  { key: "fetch", label: "Fetch/XHR" },
  { key: "doc", label: "Doc" },
  { key: "css", label: "CSS" },
  { key: "js", label: "JS" },
  { key: "font", label: "Font" },
  { key: "img", label: "Img" },
  { key: "media", label: "Media" },
  { key: "manifest", label: "Manifest" },
  { key: "ws", label: "Socket" },
  { key: "wasm", label: "Wasm" },
  { key: "other", label: "Other" },
];

const VALID_RESOURCE_TYPES = new Set(RESOURCE_TYPE_TABS.map((t) => t.key).filter((k) => k !== "all"));

export const RESOURCE_TYPE_SHORT = {
  fetch: "XHR",
  doc: "DOC",
  css: "CSS",
  js: "JS",
  font: "FONT",
  img: "IMG",
  media: "MEDIA",
  manifest: "MFST",
  ws: "WS",
  wasm: "WASM",
  other: "OTHER",
};

export const NET_METHOD_OPTIONS = [
  { value: "", label: "All methods", shortLabel: "Method", dot: "#9a9da6" },
  { value: "GET", label: "GET", dot: "#60a5fa" },
  { value: "POST", label: "POST", dot: "#4ade80" },
  { value: "PUT", label: "PUT", dot: "#fbbf24" },
  { value: "PATCH", label: "PATCH", dot: "#fbbf24" },
  { value: "DELETE", label: "DELETE", dot: "#f87171" },
  { value: "OPTIONS", label: "OPTIONS", shortLabel: "OPT", dot: "#94a3b8" },
  { value: "WS", label: "WebSocket", shortLabel: "WS", dot: "#c084fc" },
];

export const NET_STATUS_OPTIONS = [
  { value: "ALL", label: "All status", shortLabel: "Status", dot: "#9a9da6" },
  { value: "2xx", label: "2xx Success", shortLabel: "2xx", dot: "#4ade80" },
  { value: "3xx", label: "3xx Redirect", shortLabel: "3xx", dot: "#60a5fa" },
  { value: "4xx", label: "4xx Client Err", shortLabel: "4xx", dot: "#fbbf24" },
  { value: "5xx", label: "5xx Server Err", shortLabel: "5xx", dot: "#f87171" },
  { value: "ERR", label: "Errors & TLS", shortLabel: "Errors", dot: "#f87171" },
];

export const NET_SORT_OPTIONS = [
  { value: "time-asc", label: "Time ↑ (Oldest)", shortLabel: "Time ↑", hint: "Chronological" },
  { value: "time-desc", label: "Time ↓ (Newest)", shortLabel: "Time ↓", hint: "Latest on top" },
  { value: "duration-desc", label: "Slowest ↓", shortLabel: "Slowest", hint: "Duration ms" },
  { value: "size-desc", label: "Largest ↓", shortLabel: "Largest", hint: "Response bytes" },
  { value: "status-desc", label: "Status ↓", shortLabel: "Status", hint: "Errors first" },
];

export function classifyEntryResourceType(entry) {
  if (!entry) return "other";
  if (entry.resourceType && VALID_RESOURCE_TYPES.has(entry.resourceType)) {
    return entry.resourceType;
  }
  const proto = String(entry.protocol || "").toLowerCase();
  const meth = String(entry.method || "").toUpperCase();
  const ct = String(entry.resMediaMime || entry.contentType || "").split(";")[0].trim().toLowerCase();

  if (proto === "ws" || proto === "wss" || meth === "WS" || ct === "websocket") return "ws";
  if (ct) {
    if (ct === "application/manifest+json" || ct === "application/x-web-app-manifest+json") return "manifest";
    if (ct.startsWith("image/")) return "img";
    if (ct.startsWith("audio/") || ct.startsWith("video/") || ct.includes("mpegurl") || ct.includes("dash+xml")) {
      return "media";
    }
    if (ct.startsWith("font/") || ct.includes("fontobject") || /^application\/(x-)?font-/i.test(ct)) return "font";
    if (ct === "text/css") return "css";
    if (ct.includes("javascript") || ct.includes("ecmascript")) return "js";
    if (ct === "application/wasm") return "wasm";
    if (ct === "text/html" || ct === "application/xhtml+xml") return "doc";
    if (
      ct.includes("json") ||
      ct.includes("graphql") ||
      ct === "application/x-www-form-urlencoded" ||
      ct === "text/event-stream" ||
      ct === "application/xml" ||
      ct === "text/xml" ||
      /\+xml$/i.test(ct)
    ) {
      return "fetch";
    }
  }

  const rawPath = String(entry.path || entry.url || "").split("?")[0].toLowerCase();
  if (/(?:^|\/)manifest\.json$|\.webmanifest$/i.test(rawPath)) return "manifest";
  if (/\.(png|jpe?g|gif|webp|svg|ico|avif|bmp|heic|heif|apng)$/i.test(rawPath)) return "img";
  if (/\.(mp4|webm|mov|m4v|m3u8|mpd|mp3|wav|ogg|m4a|aac|flac|opus)$/i.test(rawPath)) return "media";
  if (/\.(woff2?|ttf|otf|eot)$/i.test(rawPath)) return "font";
  if (/\.css$/i.test(rawPath)) return "css";
  if (/\.(m?js|cjs|bundle)$/i.test(rawPath)) return "js";
  if (/\.wasm$/i.test(rawPath)) return "wasm";
  if (/\.html?$/i.test(rawPath)) return "doc";

  if (meth === "CONNECT") return "other";
  if (["POST", "PUT", "PATCH", "DELETE"].includes(meth)) return "fetch";
  if (/\/(api|v\d+|graphql|rpc|rest|auth|oauth|oauth2)\b/i.test(rawPath)) return "fetch";
  return "other";
}

function parseByteThreshold(raw) {
  const m = String(raw || "").trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] || "b";
  if (unit === "m" || unit === "mb") return n * 1024 * 1024;
  if (unit === "k" || unit === "kb") return n * 1024;
  return n;
}

function parseDurationThreshold(raw) {
  const m = String(raw || "").trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(ms|s)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "s" ? n * 1000 : n;
}

function wildcardMatch(text, pattern) {
  const t = String(text || "").toLowerCase();
  const p = String(pattern || "").toLowerCase();
  if (!p) return true;
  if (!p.includes("*")) return t.includes(p);
  const reSrc = "^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$";
  try {
    return new RegExp(reSrc, "i").test(t);
  } catch {
    return t.includes(p.replace(/\*/g, ""));
  }
}

function tokenizeFilterQuery(raw) {
  const tokens = [];
  const str = String(raw || "").trim();
  if (!str) return tokens;
  const re = /(-?[a-z-]+:"[^"]*"|-?"[^"]*"|\S+)/gi;
  let m;
  while ((m = re.exec(str)) !== null) {
    let tok = m[1];
    if (!tok) continue;
    let negated = false;
    if (tok.startsWith("-") && tok.length > 1) {
      negated = true;
      tok = tok.slice(1);
    }
    const colonIdx = tok.indexOf(":");
    if (colonIdx > 0) {
      const key = tok.slice(0, colonIdx).toLowerCase();
      let val = tok.slice(colonIdx + 1);
      if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
        val = val.slice(1, -1);
      }
      if (
        [
          "domain",
          "host",
          "method",
          "status",
          "status-code",
          "mime",
          "mime-type",
          "type",
          "resource-type",
          "larger-than",
          "slower-than",
          "is",
        ].includes(key) &&
        val !== ""
      ) {
        tokens.push({ kind: "kv", key, value: val, negated });
        continue;
      }
    }
    if (tok.startsWith('"') && tok.endsWith('"') && tok.length >= 2) {
      tok = tok.slice(1, -1);
    }
    if (tok) tokens.push({ kind: "text", value: tok, negated });
  }
  return tokens;
}

function matchStatusToken(entry, rawVal) {
  const v = String(rawVal || "").trim().toLowerCase();
  const st = Number(entry.status) || 0;
  if (v === "err" || v === "error") return Boolean(entry.sslError || entry.state === "error" || st >= 400);
  if (/^[1-5]xx$/.test(v)) {
    const base = Number(v[0]) * 100;
    return st >= base && st < base + 100;
  }
  const num = Number(v);
  if (Number.isFinite(num) && num > 0) return st === num;
  return String(st).includes(v);
}

function matchFilterToken(entry, rType, tok, { regexMode = false } = {}) {
  if (tok.kind === "kv") {
    const val = tok.value;
    const valLower = val.toLowerCase();
    switch (tok.key) {
      case "domain":
      case "host":
        return wildcardMatch(entry.host || "", valLower);
      case "method": {
        const list = val.toUpperCase().split(",").map((s) => s.trim()).filter(Boolean);
        return list.includes(String(entry.method || "").toUpperCase());
      }
      case "status":
      case "status-code":
        return val.split(",").some((part) => matchStatusToken(entry, part));
      case "mime":
      case "mime-type":
        return String(entry.resMediaMime || entry.contentType || "").toLowerCase().includes(valLower);
      case "type":
      case "resource-type": {
        const aliases = { xhr: "fetch", socket: "ws", websocket: "ws", image: "img", script: "js", document: "doc" };
        return valLower
          .split(",")
          .map((s) => aliases[s.trim()] || s.trim())
          .includes(rType);
      }
      case "larger-than": {
        const minBytes = parseByteThreshold(val);
        return minBytes === null ? true : (Number(entry.resSize) || 0) >= minBytes;
      }
      case "slower-than": {
        const minMs = parseDurationThreshold(val);
        return minMs === null ? true : (Number(entry.durationMs) || 0) >= minMs;
      }
      case "is": {
        if (valLower === "error" || valLower === "err") {
          return Boolean(entry.sslError || entry.state === "error" || (entry.status || 0) >= 400);
        }
        if (valLower === "pending") return entry.state === "pending";
        if (valLower === "ssl-error" || valLower === "tls") return Boolean(entry.sslError);
        if (valLower === "image" || valLower === "img") return rType === "img";
        if (valLower === "media") return rType === "media";
        if (valLower === "ws" || valLower === "socket") return rType === "ws";
        if (valLower === "binary") return Boolean(entry.hasMediaPreview || entry.resBinary);
        return false;
      }
      default:
        return true;
    }
  }

  const hay = `${entry.method || ""} ${entry.url || ""} ${entry.host || ""} ${entry.path || ""} ${entry.status || ""} ${entry.contentType || ""} ${rType} ${entry.error || ""}`;
  if (regexMode) {
    try {
      const re = new RegExp(tok.value, "i");
      return (
        re.test(entry.url || "") ||
        re.test(entry.path || "") ||
        re.test(entry.host || "") ||
        re.test(entry.contentType || "") ||
        re.test(hay)
      );
    } catch {
      return false;
    }
  }
  return hay.toLowerCase().includes(tok.value.toLowerCase());
}

/**
 * Filter & sort entries synchronously on the client (0ms latency, zero polling races).
 */
export function filterAndSortNetworkEntries(entries = [], opts = {}) {
  const {
    hideNoise = true,
    resourceTypes = null, // Set<string> or string[] (empty = All)
    method = "",
    statusClass = "ALL",
    errorsOnly = false,
    query = "",
    regexMode = false,
    invertMode = false,
    sortBy = "time-asc",
  } = opts;

  const activeTypes =
    resourceTypes instanceof Set
      ? resourceTypes
      : new Set(Array.isArray(resourceTypes) ? resourceTypes.filter((t) => t && t !== "all") : []);
  const methodUpper = String(method || "").toUpperCase();
  const tokens = tokenizeFilterQuery(query);

  let invalidRegex = false;
  if (regexMode) {
    for (const t of tokens) {
      if (t.kind === "text") {
        try {
          new RegExp(t.value, "i");
        } catch {
          invalidRegex = true;
          break;
        }
      }
    }
  }

  let hiddenNoiseCount = 0;
  let totalNonNoise = 0;
  const matched = [];

  for (const e of entries) {
    if (hideNoise && e.isNoise) {
      hiddenNoiseCount++;
      continue;
    }
    totalNonNoise++;

    const rType = classifyEntryResourceType(e);
    if (activeTypes.size > 0 && !activeTypes.has(rType)) continue;
    if (methodUpper && String(e.method || "").toUpperCase() !== methodUpper) continue;

    if (errorsOnly) {
      const isErr = Boolean(e.sslError || e.state === "error" || (Number(e.status) || 0) >= 400);
      if (!isErr) continue;
    }

    if (statusClass && statusClass !== "ALL") {
      if (!matchStatusToken(e, statusClass)) continue;
    }

    if (tokens.length > 0 && !invalidRegex) {
      let queryMatched = true;
      for (const tok of tokens) {
        const hit = matchFilterToken(e, rType, tok, { regexMode });
        const ok = tok.negated ? !hit : hit;
        if (!ok) {
          queryMatched = false;
          break;
        }
      }
      if (invertMode ? queryMatched : !queryMatched) continue;
    }

    matched.push(e);
  }

  // Stable sort copy
  const sorted = matched.slice();
  if (sortBy === "time-desc") {
    sorted.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0) || (b.id || 0) - (a.id || 0));
  } else if (sortBy === "duration-desc") {
    sorted.sort((a, b) => (b.durationMs || 0) - (a.durationMs || 0) || (b.id || 0) - (a.id || 0));
  } else if (sortBy === "size-desc") {
    sorted.sort((a, b) => (b.resSize || 0) - (a.resSize || 0) || (b.id || 0) - (a.id || 0));
  } else if (sortBy === "status-desc") {
    const score = (x) => {
      if (x.sslError) return 999;
      if (x.state === "error" && !x.status) return 998;
      return Number(x.status) || 0;
    };
    sorted.sort((a, b) => score(b) - score(a) || (b.id || 0) - (a.id || 0));
  } else {
    sorted.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0) || (a.id || 0) - (b.id || 0));
  }

  // First positive plain-text token for visual highlight inside rows
  const firstTextTok = !regexMode && !invertMode ? tokens.find((t) => t.kind === "text" && !t.negated) : null;

  return {
    visible: sorted,
    totalNonNoise,
    hiddenNoiseCount,
    highlightNeedle: firstTextTok ? firstTextTok.value : "",
    invalidRegex,
  };
}

/**
 * Compute lightweight fingerprint for visible list rows to skip redundant DOM rebuilds.
 * Excludes `selectedId` so clicking a row can toggle `.selected` in place with zero flicker.
 */
export function computeNetworkListFingerprint(visible, { highlightNeedle = "", emptyKey = "" } = {}) {
  if (!visible.length) return `empty:${emptyKey}`;
  const parts = new Array(visible.length + 1);
  parts[0] = `h:${highlightNeedle}`;
  for (let i = 0; i < visible.length; i++) {
    const e = visible[i];
    parts[i + 1] = `${e.id}:${e.status}:${e.state}:${e.durationMs}:${e.resSize}:${e.resourceType || ""}:${e.sslError ? 1 : 0}`;
  }
  return parts.join("|");
}

// ============================================================================
// JSON Syntax Highlighting & Collapsible Tree Viewer
// ============================================================================

export function tryParseJsonBody(text, contentType = "") {
  if (typeof text !== "string" || !text.trim()) return { isJson: false, value: null, pretty: "" };
  const trimmed = text.trim();
  const looksJson =
    /json/i.test(contentType) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (!looksJson) return { isJson: false, value: null, pretty: "" };
  try {
    const value = JSON.parse(trimmed);
    const pretty = JSON.stringify(value, null, 2);
    return { isJson: true, value, pretty };
  } catch {
    return { isJson: false, value: null, pretty: "" };
  }
}

const JSON_TOKEN_RE =
  /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|[{}\[\]:,])/g;

const MAX_HIGHLIGHT_CHARS = 160_000;

export function buildJsonPrettyElement(prettyText, { truncated = false } = {}) {
  const pre = document.createElement("pre");
  pre.className = "net-code net-json-pretty";

  const src = String(prettyText || "");
  const slice = src.length > MAX_HIGHLIGHT_CHARS ? src.slice(0, MAX_HIGHLIGHT_CHARS) : src;
  const frag = document.createDocumentFragment();

  let lastIdx = 0;
  JSON_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = JSON_TOKEN_RE.exec(slice)) !== null) {
    if (m.index > lastIdx) {
      frag.appendChild(document.createTextNode(slice.slice(lastIdx, m.index)));
    }
    const tok = m[0];
    if (tok.startsWith('"')) {
      if (tok.endsWith(":")) {
        const keySpan = document.createElement("span");
        keySpan.className = "json-key";
        keySpan.textContent = tok.slice(0, -1).trimEnd();
        const colonSpan = document.createElement("span");
        colonSpan.className = "json-punc";
        colonSpan.textContent = ":";
        frag.append(keySpan, colonSpan);
      } else {
        const strSpan = document.createElement("span");
        strSpan.className = "json-str";
        strSpan.textContent = tok;
        frag.appendChild(strSpan);
      }
    } else if (tok === "true" || tok === "false") {
      const bSpan = document.createElement("span");
      bSpan.className = "json-bool";
      bSpan.textContent = tok;
      frag.appendChild(bSpan);
    } else if (tok === "null") {
      const nSpan = document.createElement("span");
      nSpan.className = "json-null";
      nSpan.textContent = tok;
      frag.appendChild(nSpan);
    } else if (/^[{}\[\]:,]$/.test(tok)) {
      const pSpan = document.createElement("span");
      pSpan.className = "json-punc";
      pSpan.textContent = tok;
      frag.appendChild(pSpan);
    } else {
      const numSpan = document.createElement("span");
      numSpan.className = "json-num";
      numSpan.textContent = tok;
      frag.appendChild(numSpan);
    }
    lastIdx = JSON_TOKEN_RE.lastIndex;
  }

  if (lastIdx < slice.length) {
    frag.appendChild(document.createTextNode(slice.slice(lastIdx)));
  }
  if (src.length > MAX_HIGHLIGHT_CHARS) {
    frag.appendChild(document.createTextNode(src.slice(MAX_HIGHLIGHT_CHARS)));
  }
  if (truncated) {
    const note = document.createElement("span");
    note.className = "json-null";
    note.textContent = "\n\n… [body truncated]";
    frag.appendChild(note);
  }
  pre.appendChild(frag);
  return pre;
}

function summarizeCollapsedValue(val) {
  if (Array.isArray(val)) {
    return `${val.length} item${val.length === 1 ? "" : "s"}`;
  }
  if (val && typeof val === "object") {
    const keys = Object.keys(val);
    if (!keys.length) return "empty";
    const preview = keys.slice(0, 3).join(", ");
    return keys.length > 3 ? `${preview}, … (${keys.length})` : preview;
  }
  return "";
}

function renderJsonPrimitive(val) {
  const span = document.createElement("span");
  if (val === null) {
    span.className = "json-null";
    span.textContent = "null";
  } else if (typeof val === "boolean") {
    span.className = "json-bool";
    span.textContent = String(val);
  } else if (typeof val === "number") {
    span.className = "json-num";
    span.textContent = String(val);
  } else {
    span.className = "json-str";
    span.textContent = JSON.stringify(String(val));
  }
  return span;
}

export function buildJsonTreeElement(rootValue, { defaultExpandDepth = 2, maxNodes = 4000 } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "net-json-tree";

  let renderedCount = 0;
  const branches = [];

  function buildNode(keyName, val, depth, isLast) {
    const isArr = Array.isArray(val);
    const isObj = val !== null && typeof val === "object";

    const row = document.createElement("div");
    row.className = "jt-node";

    if (!isObj) {
      const line = document.createElement("div");
      line.className = "jt-line jt-leaf";
      if (keyName !== null) {
        const k = document.createElement("span");
        k.className = "json-key";
        k.textContent = typeof keyName === "number" ? String(keyName) : JSON.stringify(keyName);
        if (typeof keyName === "number") k.className = "jt-index";
        const c = document.createElement("span");
        c.className = "json-punc jt-colon";
        c.textContent = ":";
        line.append(k, c);
      }
      line.appendChild(renderJsonPrimitive(val));
      if (!isLast) {
        const comma = document.createElement("span");
        comma.className = "json-punc";
        comma.textContent = ",";
        line.appendChild(comma);
      }
      row.appendChild(line);
      return row;
    }

    const entries = isArr ? val.map((v, i) => [i, v]) : Object.entries(val);
    const openChar = isArr ? "[" : "{";
    const closeChar = isArr ? "]" : "}";

    if (entries.length === 0) {
      const line = document.createElement("div");
      line.className = "jt-line jt-leaf";
      if (keyName !== null) {
        const k = document.createElement("span");
        k.className = typeof keyName === "number" ? "jt-index" : "json-key";
        k.textContent = typeof keyName === "number" ? String(keyName) : JSON.stringify(keyName);
        const c = document.createElement("span");
        c.className = "json-punc jt-colon";
        c.textContent = ":";
        line.append(k, c);
      }
      const p = document.createElement("span");
      p.className = "json-punc";
      p.textContent = `${openChar}${closeChar}${isLast ? "" : ","}`;
      line.appendChild(p);
      row.appendChild(line);
      return row;
    }

    let expanded = depth < defaultExpandDepth && renderedCount < maxNodes;
    let childrenBuilt = false;

    const head = document.createElement("div");
    head.className = "jt-line jt-branch";

    const caret = document.createElement("button");
    caret.type = "button";
    caret.className = "jt-caret";
    caret.setAttribute("aria-label", "Toggle JSON node");
    caret.textContent = expanded ? "▾" : "▸";
    head.appendChild(caret);

    if (keyName !== null) {
      const k = document.createElement("span");
      k.className = typeof keyName === "number" ? "jt-index" : "json-key";
      k.textContent = typeof keyName === "number" ? String(keyName) : JSON.stringify(keyName);
      const c = document.createElement("span");
      c.className = "json-punc jt-colon";
      c.textContent = ":";
      head.append(k, c);
    }

    const openSpan = document.createElement("span");
    openSpan.className = "json-punc";
    openSpan.textContent = openChar;
    head.appendChild(openSpan);

    const summarySpan = document.createElement("span");
    summarySpan.className = "jt-summary";
    summarySpan.textContent = ` ${summarizeCollapsedValue(val)} `;
    summarySpan.classList.toggle("hidden", expanded);
    head.appendChild(summarySpan);

    const closedInline = document.createElement("span");
    closedInline.className = "json-punc";
    closedInline.textContent = `${closeChar}${isLast ? "" : ","}`;
    closedInline.classList.toggle("hidden", expanded);
    head.appendChild(closedInline);

    const metaBadge = document.createElement("span");
    metaBadge.className = "jt-count";
    metaBadge.textContent = isArr ? `Array(${entries.length})` : `{${entries.length}}`;
    metaBadge.classList.toggle("hidden", !expanded);
    head.appendChild(metaBadge);

    const childrenWrap = document.createElement("div");
    childrenWrap.className = "jt-children";
    childrenWrap.classList.toggle("hidden", !expanded);

    const closeLine = document.createElement("div");
    closeLine.className = "jt-line jt-close";
    const closePunc = document.createElement("span");
    closePunc.className = "json-punc";
    closePunc.textContent = `${closeChar}${isLast ? "" : ","}`;
    closeLine.appendChild(closePunc);
    closeLine.classList.toggle("hidden", !expanded);

    const ensureChildren = () => {
      if (childrenBuilt) return;
      childrenBuilt = true;
      const frag = document.createDocumentFragment();
      const cap = Math.min(entries.length, 400);
      for (let i = 0; i < cap; i++) {
        renderedCount++;
        const [ck, cv] = entries[i];
        frag.appendChild(buildNode(ck, cv, depth + 1, i === entries.length - 1));
      }
      if (entries.length > cap) {
        const more = document.createElement("div");
        more.className = "jt-more";
        more.textContent = `… ${entries.length - cap} more items (switch to Pretty or Raw to inspect all)`;
        frag.appendChild(more);
      }
      childrenWrap.appendChild(frag);
    };

    const setExpanded = (next) => {
      expanded = Boolean(next);
      if (expanded) ensureChildren();
      caret.textContent = expanded ? "▾" : "▸";
      summarySpan.classList.toggle("hidden", expanded);
      closedInline.classList.toggle("hidden", expanded);
      metaBadge.classList.toggle("hidden", !expanded);
      childrenWrap.classList.toggle("hidden", !expanded);
      closeLine.classList.toggle("hidden", !expanded);
    };

    if (expanded) ensureChildren();
    branches.push({ setExpanded, depth });

    head.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setExpanded(!expanded);
    });

    row.append(head, childrenWrap, closeLine);
    return row;
  }

  wrap.appendChild(buildNode(null, rootValue, 0, true));

  return {
    element: wrap,
    expandAll: () => {
      for (const b of branches) b.setExpanded(true);
    },
    collapseAll: () => {
      for (const b of branches) b.setExpanded(b.depth === 0);
    },
  };
}

// ============================================================================
// Unified Response / Request Body Renderer (Media Preview + JSON + Raw Text)
// ============================================================================

function formatBytesLabel(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / (1024 * 1024)).toFixed(2)} MB`;
}

function inferDownloadFilename(entryUrl, mime) {
  const extMap = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "image/x-icon": "ico",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "video/mp4": "mp4",
    "video/webm": "webm",
  };
  const fallbackExt = extMap[String(mime || "").toLowerCase()] || "bin";
  try {
    const u = new URL(entryUrl);
    const last = u.pathname.split("/").filter(Boolean).pop() || "";
    if (last && /^[a-z0-9._-]{1,64}$/i.test(last)) {
      return last.includes(".") ? last : `${last}.${fallbackExt}`;
    }
  } catch {}
  return `response-media.${fallbackExt}`;
}

function triggerDataUrlDownload(dataUrl, filename) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function makeMiniBtn(label, { active = false, tip = "", onClick } = {}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `net-body-btn${active ? " active" : ""}`;
  btn.textContent = label;
  if (tip) btn.dataset.tip = tip;
  if (onClick) btn.addEventListener("click", onClick);
  return btn;
}

/**
 * Renders the body content inside `#netDetailBody` (supports Image/SVG/Audio/Video preview,
 * syntax-highlighted Pretty/Tree/Raw JSON, and plain text with Copy toolbar).
 */
export function renderNetworkBodyContent({
  container,
  bodyText = "",
  contentType = "",
  truncated = false,
  dataUrl = "",
  mediaMime = "",
  isBinary = false,
  byteSize = 0,
  entryUrl = "",
  emptyLabel = "(Empty body)",
  viewState = {},
  onRerender = () => {},
  onCopyText = () => {},
}) {
  const effMime = String(mediaMime || contentType || "").split(";")[0].trim().toLowerCase();
  const isImage = effMime.startsWith("image/");
  const isSvg = effMime === "image/svg+xml";
  const isAudio = effMime.startsWith("audio/");
  const isVideo = effMime.startsWith("video/");
  const isMedia = isImage || isAudio || isVideo;

  // ── 1. Inline Visual / Audio / Video Media Preview ─────────────────────────
  if (isMedia && dataUrl) {
    const svgViewMode = isSvg ? viewState.svgMode || "preview" : "preview";
    const bgMode = viewState.mediaBg || "checker"; // "checker" | "dark" | "light"
    const zoomMode = viewState.mediaZoom || "fit"; // "fit" | "1x" | "2x"

    const bar = document.createElement("div");
    bar.className = "net-body-bar";

    const left = document.createElement("div");
    left.className = "net-body-bar-left";

    if (isSvg) {
      const seg = document.createElement("div");
      seg.className = "net-body-seg";
      for (const [key, lbl] of [
        ["preview", "Preview"],
        ["raw", "Raw"],
      ]) {
        const b = makeMiniBtn(lbl, {
          active: svgViewMode === key,
          onClick: () => {
            viewState.svgMode = key;
            onRerender();
          },
        });
        seg.appendChild(b);
      }
      left.appendChild(seg);
    }

    const shortMime = isImage
      ? effMime.replace(/^image\//, "").replace("+xml", "").replace("x-icon", "ico").toUpperCase()
      : effMime;
    const metaSpan = document.createElement("span");
    metaSpan.className = "net-body-meta";
    metaSpan.textContent = shortMime;
    metaSpan.dataset.tip = `${effMime}${byteSize ? ` · ${formatBytesLabel(byteSize)}` : ""}`;
    left.appendChild(metaSpan);

    const dimBadge = document.createElement("span");
    dimBadge.className = "net-media-dim hidden";
    left.appendChild(dimBadge);

    const right = document.createElement("div");
    right.className = "net-body-bar-right";

    if (isImage && svgViewMode === "preview") {
      const bgSeg = document.createElement("div");
      bgSeg.className = "net-body-seg";
      for (const [key, lbl, tip] of [
        ["checker", "Grid", "Checkerboard transparency background"],
        ["dark", "Dark", "Dark background"],
        ["light", "Light", "Light background"],
      ]) {
        bgSeg.appendChild(
          makeMiniBtn(lbl, {
            active: bgMode === key,
            tip,
            onClick: () => {
              viewState.mediaBg = key;
              onRerender();
            },
          })
        );
      }
      right.appendChild(bgSeg);

      const zoomLabels = { fit: "Fit", "1x": "1:1", "2x": "2×" };
      const nextZoom = { fit: "1x", "1x": "2x", "2x": "fit" };
      right.appendChild(
        makeMiniBtn(zoomLabels[zoomMode] || "Fit", {
          active: zoomMode !== "fit",
          tip: "Cycle preview zoom (Fit / 1:1 / 2×)",
          onClick: () => {
            viewState.mediaZoom = nextZoom[zoomMode] || "fit";
            onRerender();
          },
        })
      );
    }

    right.appendChild(
      makeMiniBtn("Copy", {
        tip: isSvg && svgViewMode === "raw" ? "Copy raw SVG markup" : "Copy base64 Data URL",
        onClick: () => {
          onCopyText(
            isSvg && svgViewMode === "raw" ? bodyText : dataUrl,
            isSvg && svgViewMode === "raw" ? "Copied SVG markup" : "Copied image Data URL"
          );
        },
      })
    );
    right.appendChild(
      makeMiniBtn("Save", {
        tip: "Download media file",
        onClick: () => triggerDataUrlDownload(dataUrl, inferDownloadFilename(entryUrl, effMime)),
      })
    );

    bar.append(left, right);
    container.appendChild(bar);

    if (isSvg && svgViewMode === "raw") {
      const pre = document.createElement("pre");
      pre.className = "net-code";
      pre.textContent = bodyText || "(Empty SVG)";
      container.appendChild(pre);
      return;
    }

    const stage = document.createElement("div");
    stage.className = `net-media-stage bg-${bgMode}`;

    if (isImage) {
      const img = document.createElement("img");
      img.className = `net-media-img zoom-${zoomMode}`;
      img.alt = `${effMime} response preview`;
      img.src = dataUrl;
      img.addEventListener("load", () => {
        const w = img.naturalWidth || 0;
        const h = img.naturalHeight || 0;
        if (w > 0 && h > 0) {
          dimBadge.textContent = `${w} × ${h} px`;
          dimBadge.classList.remove("hidden");
          if (zoomMode === "2x") {
            img.style.width = `${w * 2}px`;
            img.style.height = `${h * 2}px`;
          } else if (zoomMode === "1x") {
            img.style.width = `${w}px`;
            img.style.height = `${h}px`;
          } else if (w <= 48 && h <= 48) {
            // Gently upscale tiny icons in Fit mode so 16×16 / 24×24 PNGs are clearly inspectable
            const scale = Math.min(4, Math.max(2, Math.floor(96 / Math.max(w, h))));
            img.style.width = `${w * scale}px`;
            img.style.height = `${h * scale}px`;
            img.classList.add("is-pixelated");
          }
        }
      });
      img.addEventListener("error", () => {
        stage.innerHTML = `<div class="net-media-fallback">Unable to decode image (${effMime} · ${formatBytesLabel(byteSize)})</div>`;
      });
      stage.appendChild(img);
    } else if (isAudio) {
      const audio = document.createElement("audio");
      audio.className = "net-media-audio";
      audio.controls = true;
      audio.src = dataUrl;
      stage.appendChild(audio);
    } else if (isVideo) {
      const video = document.createElement("video");
      video.className = "net-media-video";
      video.controls = true;
      video.playsInline = true;
      video.src = dataUrl;
      video.addEventListener("loadedmetadata", () => {
        if (video.videoWidth && video.videoHeight) {
          dimBadge.textContent = `${video.videoWidth} × ${video.videoHeight} px`;
          dimBadge.classList.remove("hidden");
        }
      });
      stage.appendChild(video);
    }

    container.appendChild(stage);
    return;
  }

  // Large binary media that exceeded the 2 MB inline cap
  if (isMedia && isBinary && !dataUrl) {
    const card = document.createElement("div");
    card.className = "net-media-fallback-card";
    card.innerHTML = `
      <div class="net-media-fb-title">${effMime} · ${formatBytesLabel(byteSize)}</div>
      <div class="net-media-fb-desc">${
        truncated
          ? "Media payload exceeded the 2 MB inline preview limit."
          : "Binary media payload captured without inline preview bytes."
      }</div>
    `;
    container.appendChild(card);
    return;
  }

  // ── 2. Empty Body ──────────────────────────────────────────────────────────
  if (!bodyText) {
    const pre = document.createElement("pre");
    pre.className = "net-code net-empty-body";
    pre.textContent = emptyLabel;
    container.appendChild(pre);
    return;
  }

  // ── 3. Syntax-Highlighted JSON (Pretty / Interactive Tree / Raw) ───────────
  const parsed = tryParseJsonBody(bodyText, contentType);
  if (parsed.isJson) {
    const jsonMode = viewState.jsonMode || "pretty"; // "pretty" | "tree" | "raw"
    const bar = document.createElement("div");
    bar.className = "net-body-bar";

    const left = document.createElement("div");
    left.className = "net-body-bar-left";

    const seg = document.createElement("div");
    seg.className = "net-body-seg";
    for (const [key, lbl] of [
      ["pretty", "Pretty"],
      ["tree", "Tree"],
      ["raw", "Raw"],
    ]) {
      seg.appendChild(
        makeMiniBtn(lbl, {
          active: jsonMode === key,
          onClick: () => {
            viewState.jsonMode = key;
            onRerender();
          },
        })
      );
    }
    left.appendChild(seg);

    const shapeHint = Array.isArray(parsed.value)
      ? `Array(${parsed.value.length})`
      : parsed.value && typeof parsed.value === "object"
      ? `${Object.keys(parsed.value).length} keys`
      : typeof parsed.value;
    const metaSpan = document.createElement("span");
    metaSpan.className = "net-body-meta";
    metaSpan.textContent = `JSON · ${shapeHint}${byteSize ? ` · ${formatBytesLabel(byteSize)}` : ""}`;
    left.appendChild(metaSpan);

    const right = document.createElement("div");
    right.className = "net-body-bar-right";

    let treeCtrl = null;
    if (jsonMode === "tree") {
      treeCtrl = buildJsonTreeElement(parsed.value, { defaultExpandDepth: 2 });
      right.appendChild(
        makeMiniBtn("Expand", {
          tip: "Expand all JSON branches",
          onClick: () => treeCtrl?.expandAll(),
        })
      );
      right.appendChild(
        makeMiniBtn("Collapse", {
          tip: "Collapse to top level",
          onClick: () => treeCtrl?.collapseAll(),
        })
      );
    }

    right.appendChild(
      makeMiniBtn("Copy", {
        tip: "Copy formatted JSON",
        onClick: () => onCopyText(jsonMode === "raw" ? bodyText : parsed.pretty, "Copied JSON body"),
      })
    );

    bar.append(left, right);
    container.appendChild(bar);

    if (jsonMode === "tree" && treeCtrl) {
      container.appendChild(treeCtrl.element);
    } else if (jsonMode === "raw") {
      const pre = document.createElement("pre");
      pre.className = "net-code";
      pre.textContent = bodyText + (truncated ? "\n\n… [truncated]" : "");
      container.appendChild(pre);
    } else {
      container.appendChild(buildJsonPrettyElement(parsed.pretty, { truncated }));
    }
    return;
  }

  // ── 4. Plain / HTML / XML / JS / CSS / Text Body ───────────────────────────
  const bar = document.createElement("div");
  bar.className = "net-body-bar";
  const left = document.createElement("div");
  left.className = "net-body-bar-left";
  const metaSpan = document.createElement("span");
  metaSpan.className = "net-body-meta";
  metaSpan.textContent = `${effMime || "text/plain"}${byteSize ? ` · ${formatBytesLabel(byteSize)}` : ""}`;
  left.appendChild(metaSpan);

  const right = document.createElement("div");
  right.className = "net-body-bar-right";
  right.appendChild(
    makeMiniBtn("Copy", {
      tip: "Copy body text",
      onClick: () => onCopyText(bodyText, "Copied body"),
    })
  );
  bar.append(left, right);
  container.appendChild(bar);

  const pre = document.createElement("pre");
  pre.className = "net-code";
  pre.textContent = bodyText + (truncated ? "\n\n… [truncated]" : "");
  container.appendChild(pre);
}

// ============================================================================
// Header & Chat-Attachment Formatting Helpers (Zero Silent Truncation)
// ============================================================================

export function getHeaderCaseInsensitive(headersObj, name) {
  if (!headersObj || typeof headersObj !== "object") return "";
  const needle = String(name || "").toLowerCase();
  for (const [k, v] of Object.entries(headersObj)) {
    if (String(k).toLowerCase() === needle) {
      return Array.isArray(v) ? v.join(", ") : String(v ?? "");
    }
  }
  return "";
}

export function formatNetworkHeadersText(entry, { statusLabel = "", durationText = "", sizeText = "" } = {}) {
  if (!entry) return "";
  const rType = classifyEntryResourceType(entry);
  const lines = [
    "[General]",
    `URL: ${entry.url || ""}`,
    `Method: ${entry.method || ""}`,
    `Status: ${statusLabel || (entry.status ? `${entry.status} ${entry.statusText || ""}`.trim() : entry.state || "")}`,
    `Type: ${RESOURCE_TYPE_SHORT[rType] || rType} (${rType})`,
    durationText ? `Duration: ${durationText}` : null,
    sizeText ? `Size: ${sizeText}` : null,
    `Content-Type: ${entry.contentType || "(none)"}`,
    "",
    "[Request Headers]",
  ].filter((x) => x !== null);

  const reqPairs = Object.entries(entry.reqHeaders || {});
  if (reqPairs.length) {
    for (const [k, v] of reqPairs) {
      lines.push(`${k}: ${Array.isArray(v) ? v.join(", ") : String(v ?? "")}`);
    }
  } else {
    lines.push("(none)");
  }

  lines.push("", "[Response Headers]");
  const resPairs = Object.entries(entry.resHeaders || {});
  if (resPairs.length) {
    for (const [k, v] of resPairs) {
      lines.push(`${k}: ${Array.isArray(v) ? v.join(", ") : String(v ?? "")}`);
    }
  } else {
    lines.push("(none)");
  }

  return lines.join("\n");
}

function formatHeadersJsonForAttach(headersObj, maxChars = 6000) {
  const full = JSON.stringify(headersObj || {}, null, 2);
  if (full.length <= maxChars) return full;
  return `${full.slice(0, maxChars)}\n… [truncated: showing ${maxChars} of ${full.length} chars]`;
}

function formatBodyForAttach(bodyText, contentType, maxChars) {
  if (typeof bodyText !== "string" || !bodyText) return null;
  const parsed = tryParseJsonBody(bodyText, contentType);
  if (parsed.isJson) {
    if (parsed.pretty.length <= maxChars) {
      return { lang: "json", text: parsed.pretty };
    }
    const compact = JSON.stringify(parsed.value);
    if (compact.length <= maxChars) {
      return { lang: "json", text: compact };
    }
    return {
      lang: "json",
      text: `${parsed.pretty.slice(0, maxChars)}\n… [truncated: showing ${maxChars} of ${parsed.pretty.length} chars]`,
    };
  }
  if (bodyText.length <= maxChars) {
    return { lang: "", text: bodyText };
  }
  return {
    lang: "",
    text: `${bodyText.slice(0, maxChars)}\n… [truncated: showing ${maxChars} of ${bodyText.length} chars]`,
  };
}

export function buildNetworkEntryAttachPayload(
  entry,
  {
    platformLabel = "Mobile",
    deviceName = "Device",
    statusLabel = "",
    durationText = "",
    sizeText = "",
    maxReqBodyChars = 16000,
    maxResBodyChars = 48000,
    maxHeadersChars = 6000,
  } = {}
) {
  const method = entry?.method || "GET";
  const host = entry?.host || "";
  const reqPath = entry?.path || "";
  const statusStr =
    statusLabel || (entry?.status ? `${entry.status} ${entry.statusText || ""}`.trim() : entry?.state || "");
  const reqCt = getHeaderCaseInsensitive(entry?.reqHeaders, "content-type");
  const resCt = entry?.contentType || getHeaderCaseInsensitive(entry?.resHeaders, "content-type");

  const reqFmt = formatBodyForAttach(entry?.reqBody || "", reqCt, maxReqBodyChars);
  const resFmt = formatBodyForAttach(entry?.resBody || "", resCt, maxResBodyChars);

  const reqTruncNote = entry?.reqBodyTruncated ? "\n[Note: request body exceeded proxy capture limit]" : "";
  const resTruncNote = entry?.resBodyTruncated ? "\n[Note: response body exceeded proxy capture limit]" : "";

  const parts = [
    `${platformLabel} Network Request (${deviceName}):`,
    `${method} ${entry?.url || ""}`,
    `Status: ${statusStr} (${durationText}, ${sizeText})`,
    entry?.error ? `Error: ${entry.error}` : null,
    `\nRequest Headers:\n\`\`\`json\n${formatHeadersJsonForAttach(entry?.reqHeaders, maxHeadersChars)}\n\`\`\``,
    reqFmt ? `\nRequest Body:\n\`\`\`${reqFmt.lang}\n${reqFmt.text}${reqTruncNote}\n\`\`\`` : null,
    `\nResponse Headers:\n\`\`\`json\n${formatHeadersJsonForAttach(entry?.resHeaders, maxHeadersChars)}\n\`\`\``,
    resFmt ? `\nResponse Body:\n\`\`\`${resFmt.lang}\n${resFmt.text}${resTruncNote}\n\`\`\`` : null,
  ].filter(Boolean);

  return {
    label: `${method} ${host}${reqPath.slice(0, 28)}`,
    description: `${method} ${entry?.url || ""} · ${statusStr} (${durationText}, ${sizeText})`,
    text: parts.join("\n"),
  };
}
