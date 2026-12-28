import {
  tryParseJsonBody,
  buildJsonPrettyElement,
  buildJsonTreeElement,
} from "./network_inspect.js";

const HIDDEN_ROWID_COLUMN = "__sqlite-hidden-rowid__";
const SQL_HISTORY_STORAGE_KEY = "agy_data_sql_history_v1";
const MAX_SQL_HISTORY = 25;

// ============================================================================
// Pure-JS SQL Utilities (Tokenizer, Highlighter, Splitter, Formatter)
// ============================================================================

const SQL_KEYWORDS = new Set([
  "SELECT", "DISTINCT", "ALL", "FROM", "WHERE", "AS", "AND", "OR", "NOT", "IN", "IS", "NULL",
  "LIKE", "GLOB", "BETWEEN", "EXISTS", "CASE", "WHEN", "THEN", "ELSE", "END", "CAST",
  "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "CROSS", "NATURAL", "ON", "USING",
  "GROUP", "BY", "HAVING", "ORDER", "ASC", "DESC", "LIMIT", "OFFSET", "COLLATE", "NOCASE",
  "UNION", "INTERSECT", "EXCEPT", "VALUES", "INSERT", "INTO", "DEFAULT", "REPLACE",
  "UPDATE", "SET", "DELETE", "RETURNING", "CREATE", "TABLE", "VIEW", "INDEX", "TRIGGER",
  "TEMP", "TEMPORARY", "IF", "UNIQUE", "PRIMARY", "KEY", "AUTOINCREMENT", "FOREIGN",
  "REFERENCES", "CHECK", "CONSTRAINT", "WITHOUT", "ROWID", "STRICT", "ALTER", "ADD",
  "COLUMN", "RENAME", "TO", "DROP", "PRAGMA", "EXPLAIN", "QUERY", "PLAN", "WITH",
  "RECURSIVE", "BEGIN", "COMMIT", "ROLLBACK", "TRANSACTION", "SAVEPOINT", "RELEASE",
  "VACUUM", "ANALYZE", "ATTACH", "DETACH", "DATABASE", "TRUE", "FALSE", "INTEGER",
  "TEXT", "REAL", "BLOB", "NUMERIC", "BOOLEAN", "VARCHAR", "DATETIME", "TIMESTAMP",
]);

const SQL_FUNCTIONS = new Set([
  "COUNT", "SUM", "AVG", "MIN", "MAX", "TOTAL", "GROUP_CONCAT", "COALESCE", "IFNULL",
  "NULLIF", "IIF", "TYPEOF", "LENGTH", "OCTET_LENGTH", "LOWER", "UPPER", "SUBSTR",
  "SUBSTRING", "TRIM", "LTRIM", "RTRIM", "REPLACE", "INSTR", "PRINTF", "FORMAT",
  "HEX", "UNHEX", "QUOTE", "ABS", "ROUND", "RANDOM", "LIKELY", "UNLIKELY",
  "JSON", "JSON_ARRAY", "JSON_OBJECT", "JSON_EXTRACT", "JSON_TYPE", "JSON_VALID",
  "JSON_EACH", "JSON_TREE", "DATE", "TIME", "DATETIME", "JULIANDAY", "UNIXEPOCH", "STRFTIME",
]);

const SQL_KEYWORD_LIST = Array.from(SQL_KEYWORDS).sort();
const SQL_FUNCTION_LIST = Array.from(SQL_FUNCTIONS).sort();

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtBytes(n) {
  const bytes = Number(n) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function highlightSqlToHtml(src) {
  const s = String(src || "");
  let out = "";
  let i = 0;
  const n = s.length;

  while (i < n) {
    const ch = s[i];

    // Line comment
    if (ch === "-" && s[i + 1] === "-") {
      const start = i;
      i += 2;
      while (i < n && s[i] !== "\n") i++;
      out += `<span class="sql-tok-com">${esc(s.slice(start, i))}</span>`;
      continue;
    }
    // Block comment
    if (ch === "/" && s[i + 1] === "*") {
      const start = i;
      i += 2;
      while (i < n && !(s[i] === "*" && s[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      out += `<span class="sql-tok-com">${esc(s.slice(start, i))}</span>`;
      continue;
    }
    // Single-quoted string
    if (ch === "'") {
      const start = i++;
      while (i < n) {
        if (s[i] === "'" && s[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (s[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      out += `<span class="sql-tok-str">${esc(s.slice(start, i))}</span>`;
      continue;
    }
    // Quoted identifier
    if (ch === '"' || ch === "`") {
      const q = ch;
      const start = i++;
      while (i < n) {
        if (s[i] === q && s[i + 1] === q) {
          i += 2;
          continue;
        }
        if (s[i] === q) {
          i++;
          break;
        }
        i++;
      }
      out += `<span class="sql-tok-id">${esc(s.slice(start, i))}</span>`;
      continue;
    }
    // Number
    if (/[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_]/.test(s[i - 1]))) {
      const start = i++;
      while (i < n && /[0-9.xXa-fA-F]/.test(s[i])) i++;
      out += `<span class="sql-tok-num">${esc(s.slice(start, i))}</span>`;
      continue;
    }
    // Word / Keyword / Function
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i++;
      while (i < n && /[a-zA-Z0-9_]/.test(s[i])) i++;
      const word = s.slice(start, i);
      const upper = word.toUpperCase();
      let j = i;
      while (j < n && (s[j] === " " || s[j] === "\t")) j++;
      if (SQL_FUNCTIONS.has(upper) && s[j] === "(") {
        out += `<span class="sql-tok-fn">${esc(word)}</span>`;
      } else if (SQL_KEYWORDS.has(upper)) {
        out += `<span class="sql-tok-kw">${esc(word)}</span>`;
      } else {
        out += esc(word);
      }
      continue;
    }
    // Punctuation / Operators
    if ("(),.;=<>!+-*/%|&?".includes(ch)) {
      out += `<span class="sql-tok-op">${esc(ch)}</span>`;
      i++;
      continue;
    }

    out += esc(ch);
    i++;
  }
  // Trailing newline keeps pre height aligned with textarea when ending with \n
  return out + (s.endsWith("\n") ? " " : "");
}

function splitSqlStatementsClient(sql) {
  const src = String(sql || "");
  const n = src.length;
  const stmts = [];
  let start = 0;
  let i = 0;
  let inTrigger = false;
  let caseDepth = 0;
  let headWords = [];

  const push = (end) => {
    const raw = src.slice(start, end);
    const trimmed = raw.trim();
    if (trimmed) {
      let rs = start;
      while (rs < end && /\s/.test(src[rs])) rs++;
      let re = end;
      while (re > rs && /\s/.test(src[re - 1])) re--;
      stmts.push({ sql: trimmed, startOffset: rs, endOffset: re });
    }
    start = end + 1;
    inTrigger = false;
    caseDepth = 0;
    headWords = [];
  };

  while (i < n) {
    const ch = src[i];
    if (ch === "-" && src[i + 1] === "-") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const q = ch;
      i++;
      while (i < n) {
        if (src[i] === q && src[i + 1] === q) { i += 2; continue; }
        if (src[i] === q) { i++; break; }
        i++;
      }
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      const ws = i++;
      while (i < n && /[a-zA-Z0-9_]/.test(src[i])) i++;
      const w = src.slice(ws, i).toLowerCase();
      if (headWords.length < 5) headWords.push(w);
      const isTrig = headWords[0] === "create" && (headWords[1] === "trigger" || ((headWords[1] === "temp" || headWords[1] === "temporary") && headWords[2] === "trigger"));
      if (isTrig) {
        if (w === "begin" && !inTrigger) { inTrigger = true; caseDepth = 0; }
        else if (inTrigger) {
          if (w === "case") caseDepth++;
          else if (w === "end") { if (caseDepth > 0) caseDepth--; else inTrigger = false; }
        }
      }
      continue;
    }
    if (ch === ";" && !inTrigger) {
      push(i);
      i++;
      continue;
    }
    i++;
  }
  if (start < n) push(n);
  return stmts;
}

function getStatementAtCursorClient(sql, cursorOffset) {
  const stmts = splitSqlStatementsClient(sql);
  if (!stmts.length) return null;
  const pos = Math.max(0, Number(cursorOffset) || 0);
  for (const s of stmts) {
    if (pos >= s.startOffset && pos <= s.endOffset + 1) return s;
  }
  let prev = null;
  for (const s of stmts) {
    if (s.endOffset < pos) prev = s;
  }
  return prev || stmts[0];
}

function formatSqlClient(sql) {
  const stmts = splitSqlStatementsClient(sql);
  if (!stmts.length) return String(sql || "").trim();
  const NEWLINE_KW = new Set(["SELECT", "FROM", "WHERE", "GROUP", "HAVING", "ORDER", "LIMIT", "OFFSET", "VALUES", "SET", "LEFT", "RIGHT", "INNER", "CROSS", "JOIN", "ON", "UNION", "RETURNING"]);
  const fmtOne = (raw) => {
    const clean = raw.replace(/;\s*$/, "").trim();
    // Preserve strings & comments while normalizing clause breaks
    const tokens = [];
    let i = 0;
    const n = clean.length;
    while (i < n) {
      const ch = clean[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === "-" && clean[i + 1] === "-") {
        const s = i; while (i < n && clean[i] !== "\n") i++;
        tokens.push({ k: "c", t: clean.slice(s, i) }); continue;
      }
      if (ch === "/" && clean[i + 1] === "*") {
        const s = i; i += 2; while (i < n && !(clean[i] === "*" && clean[i + 1] === "/")) i++;
        i = Math.min(n, i + 2);
        tokens.push({ k: "c", t: clean.slice(s, i) }); continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        const q = ch; const s = i++;
        while (i < n) { if (clean[i] === q && clean[i + 1] === q) { i += 2; continue; } if (clean[i] === q) { i++; break; } i++; }
        tokens.push({ k: "q", t: clean.slice(s, i) }); continue;
      }
      if (/[a-zA-Z_]/.test(ch)) {
        const s = i++; while (i < n && /[a-zA-Z0-9_]/.test(clean[i])) i++;
        tokens.push({ k: "w", t: clean.slice(s, i) }); continue;
      }
      if (/[0-9]/.test(ch)) {
        const s = i++; while (i < n && /[0-9.xXa-fA-F]/.test(clean[i])) i++;
        tokens.push({ k: "n", t: clean.slice(s, i) }); continue;
      }
      const two = clean.slice(i, i + 2);
      if (["!=", "<>", "<=", ">=", "||", "=="].includes(two)) {
        tokens.push({ k: "o", t: two }); i += 2; continue;
      }
      tokens.push({ k: "o", t: ch }); i++;
    }
    const lines = [];
    let line = "";
    let depth = 0;
    const flush = () => { if (line.trim()) lines.push(line.trimEnd()); line = ""; };
    for (let idx = 0; idx < tokens.length; idx++) {
      const tok = tokens[idx];
      const prev = tokens[idx - 1];
      const up = tok.k === "w" ? tok.t.toUpperCase() : "";
      const prevUp = prev?.k === "w" ? prev.t.toUpperCase() : "";
      if (tok.k === "c") { flush(); lines.push(tok.t); continue; }
      if (tok.t === "(") {
        const fnCall = prev && prev.k === "w" && !NEWLINE_KW.has(prevUp) && !["IN", "VALUES", "AND", "OR", "AS"].includes(prevUp);
        line += (line && !fnCall && !line.endsWith("(") ? " " : "") + "(";
        depth++;
        continue;
      }
      if (tok.t === ")") { depth = Math.max(0, depth - 1); line += ")"; continue; }
      if (tok.t === ",") { line += ","; if (depth === 0) { flush(); line = "  "; } continue; }
      if (tok.t === ".") { line += "."; continue; }
      if (depth === 0 && tok.k === "w") {
        if (NEWLINE_KW.has(up) && !(up === "JOIN" && ["LEFT", "RIGHT", "INNER", "OUTER", "CROSS"].includes(prevUp))) {
          flush();
          line = (up === "ON" ? "  " : "") + up;
          continue;
        }
        if (up === "AND" || up === "OR") { flush(); line = `  ${up}`; continue; }
      }
      const text = tok.k === "w" && SQL_KEYWORDS.has(up) ? up : tok.t;
      const sp = line.length > 0 && !line.endsWith(" ") && !line.endsWith("(") && !line.endsWith(".");
      line += (sp ? " " : "") + text;
    }
    flush();
    return lines.join("\n").trim();
  };
  return stmts.map((s) => fmtOne(s.sql)).join(";\n\n") + (stmts.length > 1 ? ";" : "");
}

function loadSqlHistory() {
  try {
    const raw = localStorage.getItem(SQL_HISTORY_STORAGE_KEY);
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.slice(0, MAX_SQL_HISTORY) : [];
  } catch {
    return [];
  }
}

function saveSqlHistory(sql) {
  const clean = String(sql || "").trim();
  if (!clean) return loadSqlHistory();
  const prev = loadSqlHistory().filter((q) => q !== clean);
  const next = [clean, ...prev].slice(0, MAX_SQL_HISTORY);
  try {
    localStorage.setItem(SQL_HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

function quoteIdent(name) {
  return `"${String(name ?? "").replace(/"/g, '""')}"`;
}

function downloadTextFile(filename, content, mimeType = "application/json") {
  try {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function formatHexAsciiDump(bytes = []) {
  const arr = Array.isArray(bytes) ? bytes : [];
  if (arr.length === 0) return "(0 bytes)";
  const lines = [];
  for (let off = 0; off < arr.length; off += 16) {
    const slice = arr.slice(off, off + 16);
    const addr = off.toString(16).padStart(6, "0");
    const hex = slice.map((b) => Number(b).toString(16).padStart(2, "0")).join(" ").padEnd(47, " ");
    const ascii = slice.map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${addr}  ${hex}  |${ascii}|`);
  }
  return lines.join("\n");
}

function parseHexInput(str) {
  const clean = String(str || "").replace(/^0x/i, "").replace(/[\s,:-]+/g, "");
  if (!clean) return { ok: true, bytes: [] };
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return { ok: false, error: "Hex must have an even number of 0-9 / A-F digits" };
  }
  const bytes = [];
  for (let i = 0; i < clean.length; i += 2) {
    bytes.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return { ok: true, bytes };
}

function convertStorageEditorValue(fromType, toType, value) {
  if (fromType === toType) return value;
  if (toType === "boolean") {
    if (fromType === "number") return Number(value) !== 0;
    if (fromType === "buffer") return (Array.isArray(value) ? value.length : 0) > 0;
    const s = String(value ?? "").trim().toLowerCase();
    return s === "true" || s === "1" || s === "yes";
  }
  if (toType === "number") {
    if (fromType === "boolean") return value ? 1 : 0;
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  if (toType === "buffer") {
    const bytes = Array.from(new TextEncoder().encode(String(value ?? "")));
    return bytes;
  }
  // to string
  if (fromType === "buffer") {
    try {
      return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(Array.isArray(value) ? value : []));
    } catch {
      return "";
    }
  }
  return String(value ?? "");
}

// ============================================================================
// Shared Data Inspector Controller (Android & iOS — AGY Minimal)
// ============================================================================

export function createDataInspectorController({
  platform = "android",
  container,
  createAgySelect,
  callData,
  onAttachToChat,
  onBadgeChange,
  showToast,
}) {
  const st = {
    open: false,
    mode: "storage", // "storage" | "sqlite"
    sidebarOpen: true,
    selectedApp: "auto",
    activePackage: null,
    activeAppName: null,
    accessMode: null,
    accessError: null,
    apps: [],
    foregroundApp: null,
    databases: [],
    storages: [],
    revision: null,
    loading: false,
    needsRestart: false,
    watching: false,
    watchTimer: null,

    // Storage sub-state
    selectedStorageId: null,
    storageList: null,
    storageFilter: "",
    storageTypeFilter: "all",
    storageSort: "key-asc",
    storageLimit: 100,
    storageOffset: 0,
    selectedKey: null,
    selectedEntry: null,
    entryViewJsonMode: "pretty", // "pretty" | "tree" | "raw"
    storageLoading: false,

    // SQLite sub-state
    selectedDbId: null,
    dbInspect: null, // { schemas, meta }
    entitySearch: "",
    selectedSchema: "main",
    selectedEntity: null, // { schema, name, type }
    sqliteSubTab: "data", // "data" | "structure" | "sql"
    structureSubTab: "columns", // "columns" | "keys" | "indexes" | "ddl"
    entityStructure: null,
    schemaColumnsCache: new Map(), // tableName -> colNames[]
    browseData: null,
    browseLimit: 100,
    browseOffset: 0,
    browseSortCol: null,
    browseSortDir: "asc",
    browseSearch: "",
    browseWhere: "",
    sqliteLoading: false,

    // SQL Editor sub-state
    sqlText: "",
    sqlReadOnly: false,
    sqlResults: null,
    sqlActiveResultIdx: 0,
    sqlErrorLine: null,
    sqlRunning: false,
    sqlHistory: loadSqlHistory(),
    acItems: [],
    acIndex: 0,
    acOpen: false,
    acRange: null,

    // Modal state
    modal: null,
  };

  let appSelectCtrl = null;
  let kvTypeSelectCtrl = null;
  let kvSortSelectCtrl = null;
  let sqlPageSelectCtrl = null;
  let sqlHistSelectCtrl = null;

  const copyText = async (text, label = "Copied") => {
    try {
      await callData("copy_clipboard", { text: String(text ?? "") });
      showToast(label);
      return true;
    } catch {
      try {
        await navigator.clipboard.writeText(String(text ?? ""));
        showToast(label);
        return true;
      } catch {
        showToast("Copy failed", 2400);
        return false;
      }
    }
  };

  // ── Mount Static Shell ─────────────────────────────────────────────────────
  container.innerHTML = `
    <div class="data-shell">
      <div class="data-topbar">
        <div class="data-topbar-left">
          <button id="dataSidebarToggle" type="button" class="data-icon-btn" data-tip="Toggle Explorer sidebar" aria-label="Toggle Explorer">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="1.6"/><path d="M6 2.5v11"/></svg>
          </button>
          <div class="data-mode-seg" role="tablist" aria-label="Data Inspector Mode">
            <button type="button" class="data-mode-btn active" data-dmode="storage" role="tab" aria-selected="true">
              <span>Key-Value</span>
              <span id="dataKvCnt" class="data-seg-cnt">0</span>
            </button>
            <button type="button" class="data-mode-btn" data-dmode="sqlite" role="tab" aria-selected="false">
              <span>SQLite</span>
              <span id="dataSqlCnt" class="data-seg-cnt">0</span>
            </button>
          </div>
          <div id="dataAppSelect" class="agy-select compact data-app-select" data-value="auto"></div>
        </div>
        <div class="data-topbar-right">
          <button id="btnDataRestartApp" type="button" class="data-pill-btn warn hidden" data-tip="Restart app so edited SharedPrefs/MMKV/SQLite reload in app memory">Restart App</button>
          <button id="btnDataWatch" type="button" class="data-pill-btn" data-tip="Auto-watch sandbox for live file changes (2.5s)">
            <span class="data-watch-dot"></span>
            <span>Watch</span>
          </button>
          <button id="btnDataAttach" type="button" class="data-pill-btn" data-tip="Attach current Data / Query / Key-Value view to chat">Attach</button>
          <button id="btnDataRefresh" type="button" class="data-icon-btn" data-tip="Rescan app sandbox">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.5"/><path d="M13.4 2.7v2.8h-2.8"/></svg>
          </button>
        </div>
      </div>

      <div id="dataAccessBanner" class="data-banner hidden"></div>

      <div id="dataBody" class="data-body">
        <aside id="dataSidebar" class="data-sidebar"></aside>
        <div id="dataMain" class="data-main"></div>
      </div>

      <div id="dataModalBackdrop" class="data-modal-backdrop hidden"></div>
    </div>
  `;

  const $q = (sel) => container.querySelector(sel);
  const ui = {
    sidebarToggle: $q("#dataSidebarToggle"),
    kvCnt: $q("#dataKvCnt"),
    sqlCnt: $q("#dataSqlCnt"),
    appSelect: $q("#dataAppSelect"),
    btnRestartApp: $q("#btnDataRestartApp"),
    btnWatch: $q("#btnDataWatch"),
    btnAttach: $q("#btnDataAttach"),
    btnRefresh: $q("#btnDataRefresh"),
    accessBanner: $q("#dataAccessBanner"),
    body: $q("#dataBody"),
    sidebar: $q("#dataSidebar"),
    main: $q("#dataMain"),
    modalBackdrop: $q("#dataModalBackdrop"),
  };

  appSelectCtrl = createAgySelect({
    mountEl: ui.appSelect,
    options: [{ value: "auto", label: "Auto (Foreground)", shortLabel: "Auto (FG)" }],
    value: "auto",
    searchable: true,
    searchPlaceholder: "Filter apps…",
    menuMaxWidth: 320,
    onChange: (val) => {
      st.selectedApp = val || "auto";
      st.selectedStorageId = null;
      st.selectedDbId = null;
      st.selectedEntity = null;
      st.selectedKey = null;
      st.selectedEntry = null;
      st.needsRestart = false;
      refreshDiscovery({ forceRefresh: true });
    },
  });

  // ── Mode Switching & Topbar Actions ────────────────────────────────────────
  container.querySelectorAll(".data-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = btn.dataset.dmode;
      if (m === st.mode) return;
      st.mode = m;
      syncModeTabs();
      renderWorkspace();
      if (m === "sqlite" && st.selectedDbId && !st.dbInspect) {
        loadDbInspect(st.selectedDbId);
      } else if (m === "storage" && st.selectedStorageId && !st.storageList) {
        loadStorageList();
      }
    });
  });

  ui.sidebarToggle.addEventListener("click", () => {
    st.sidebarOpen = !st.sidebarOpen;
    ui.sidebar.classList.toggle("hidden", !st.sidebarOpen);
    ui.sidebarToggle.classList.toggle("active", st.sidebarOpen);
  });

  ui.btnRefresh.addEventListener("click", () => refreshDiscovery({ forceRefresh: true, showFeedback: true }));
  ui.btnWatch.addEventListener("click", () => setWatching(!st.watching));
  ui.btnRestartApp.addEventListener("click", async () => {
    if (!st.activePackage) return;
    try {
      await callData("restart_app", { packageName: st.activePackage });
      st.needsRestart = false;
      syncRestartBtn();
      showToast(`Restarted ${st.activeAppName || st.activePackage}`);
      setTimeout(() => refreshDiscovery({ forceRefresh: true }), 1200);
    } catch (err) {
      showToast(`Restart failed: ${err?.message || err}`, 3200);
    }
  });
  ui.btnAttach.addEventListener("click", () => attachCurrentContextToChat());

  function syncModeTabs() {
    container.querySelectorAll(".data-mode-btn").forEach((b) => {
      const active = b.dataset.dmode === st.mode;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", String(active));
    });
  }

  function syncRestartBtn() {
    ui.btnRestartApp.classList.toggle("hidden", !st.needsRestart);
  }

  function setWatching(next) {
    st.watching = Boolean(next);
    ui.btnWatch.classList.toggle("active", st.watching);
    if (st.watchTimer) {
      clearInterval(st.watchTimer);
      st.watchTimer = null;
    }
    if (st.watching && st.open) {
      st.watchTimer = setInterval(() => {
        if (!st.open || st.loading || st.modal) return;
        pollWatchTick();
      }, 2500);
    }
  }

  async function pollWatchTick() {
    try {
      const res = await callData("discover", {
        packageName: st.selectedApp === "auto" ? undefined : st.selectedApp,
        forceRefresh: true,
      });
      if (!res) return;
      const appChanged = res.packageName !== st.activePackage;
      const revChanged = res.revision && res.revision !== st.revision;
      if (appChanged || revChanged) {
        applyDiscoveryResult(res, { preserveSelection: !appChanged });
        if (st.mode === "storage" && st.selectedStorageId) {
          await loadStorageList({ silent: true, forceRefresh: true });
        } else if (st.mode === "sqlite" && st.selectedDbId) {
          await loadDbInspect(st.selectedDbId, { silent: true });
          if (st.selectedEntity && st.sqliteSubTab === "data") {
            await loadBrowseEntity({ silent: true });
          }
        }
      }
    } catch {
      // ignore transient poll failures
    }
  }

  // ── Discovery & App Selection ──────────────────────────────────────────────
  function updateAppDropdown(apps, fgApp, activePkg) {
    const opts = [
      {
        value: "auto",
        label: fgApp ? `Auto · ${fgApp}` : "Auto (Foreground App)",
        shortLabel: activePkg ? `Auto · ${activePkg.split(".").pop()}` : "Auto (FG)",
        dot: fgApp ? "var(--success)" : "var(--text-3)",
      },
    ];
    for (const a of apps || []) {
      opts.push({
        value: a.id,
        label: a.name && a.name !== a.id ? `${a.name} (${a.id})` : a.id,
        shortLabel: a.name || a.id.split(".").pop(),
        hint: a.foreground ? "FG" : a.running ? "Live" : "",
        dot: a.foreground ? "var(--success)" : a.running ? "var(--accent)" : undefined,
      });
    }
    appSelectCtrl.setOptions(opts, st.selectedApp);
  }

  function applyDiscoveryResult(res, { preserveSelection = true } = {}) {
    st.activePackage = res.packageName || null;
    st.activeAppName = res.appName || null;
    st.accessMode = res.accessMode || null;
    st.accessError = res.accessError || null;
    st.apps = res.apps || [];
    st.foregroundApp = res.foregroundApp || null;
    st.databases = res.databases || [];
    st.storages = res.storages || [];
    st.revision = res.revision || null;

    ui.kvCnt.textContent = String(st.storages.length);
    ui.sqlCnt.textContent = String(st.databases.length);
    onBadgeChange?.(st.storages.length + st.databases.length);
    updateAppDropdown(st.apps, st.foregroundApp, st.activePackage);

    if (st.accessError) {
      ui.accessBanner.classList.remove("hidden");
      ui.accessBanner.innerHTML = `
        <span class="data-banner-dot err"></span>
        <span class="data-banner-msg">${esc(st.accessError)}</span>
      `;
    } else if (st.activePackage) {
      ui.accessBanner.classList.add("hidden");
    } else {
      ui.accessBanner.classList.add("hidden");
    }

    // Auto-select first storage / database if nothing selected yet
    if (!preserveSelection || !st.storages.some((s) => s.id === st.selectedStorageId)) {
      st.selectedStorageId = st.storages[0]?.id || null;
      st.storageList = null;
      st.selectedKey = null;
      st.selectedEntry = null;
      st.storageOffset = 0;
    }
    if (!preserveSelection || !st.databases.some((d) => d.id === st.selectedDbId)) {
      st.selectedDbId = st.databases[0]?.id || null;
      st.dbInspect = null;
      st.selectedEntity = null;
      st.browseData = null;
      st.entityStructure = null;
      st.schemaColumnsCache.clear();
    }

    // If user opened Data tab and app only has SQLite (no KV) or vice-versa, pick non-empty tab once
    if (st.mode === "storage" && st.storages.length === 0 && st.databases.length > 0) {
      st.mode = "sqlite";
      syncModeTabs();
    }
  }

  async function refreshDiscovery({ forceRefresh = false, showFeedback = false } = {}) {
    if (st.loading) return;
    st.loading = true;
    ui.btnRefresh.classList.add("spin");
    try {
      const res = await callData("discover", {
        packageName: st.selectedApp === "auto" ? undefined : st.selectedApp,
        forceRefresh,
      });
      applyDiscoveryResult(res, { preserveSelection: true });
      renderWorkspace();

      if (st.mode === "storage" && st.selectedStorageId) {
        await loadStorageList({ forceRefresh });
      } else if (st.mode === "sqlite" && st.selectedDbId) {
        await loadDbInspect(st.selectedDbId, { forceRefresh });
      }
      if (showFeedback) {
        showToast(
          st.activePackage
            ? `Scanned ${st.activeAppName || st.activePackage}: ${st.storages.length} storage · ${st.databases.length} DB`
            : "Refreshed apps"
        );
      }
    } catch (err) {
      st.accessError = err?.message || String(err);
      ui.accessBanner.classList.remove("hidden");
      ui.accessBanner.innerHTML = `<span class="data-banner-dot err"></span><span class="data-banner-msg">${esc(st.accessError)}</span>`;
      renderWorkspace();
    } finally {
      st.loading = false;
      ui.btnRefresh.classList.remove("spin");
    }
  }

  // ── Key-Value Storage Operations ───────────────────────────────────────────
  async function loadStorageList({ silent = false, forceRefresh = false } = {}) {
    if (!st.selectedStorageId || !st.activePackage) return;
    if (!silent) {
      st.storageLoading = true;
      renderStorageMain();
    }
    try {
      const res = await callData("storage_list", {
        packageName: st.activePackage,
        storageId: st.selectedStorageId,
        offset: st.storageOffset,
        limit: st.storageLimit,
        query: st.storageFilter,
        typeFilter: st.storageTypeFilter,
        sortBy: st.storageSort,
        forceRefresh,
      });
      st.storageList = res;
      // Sync live count into sidebar storage item
      const item = st.storages.find((s) => s.id === st.selectedStorageId);
      if (item && typeof res.totalCount === "number" && !res.locked) {
        item.entryCount = res.totalCount;
        item.locked = Boolean(res.locked);
        item.readOnly = Boolean(res.readOnly);
      }
    } catch (err) {
      showToast(`Storage read failed: ${err?.message || err}`, 3200);
    } finally {
      st.storageLoading = false;
      renderSidebar();
      renderStorageMain();
    }
  }

  async function selectStorageEntry(key) {
    if (!st.selectedStorageId || !st.activePackage) return;
    st.selectedKey = key;
    st.selectedEntry = { loading: true, key };
    renderStorageMain();
    try {
      const res = await callData("storage_get", {
        packageName: st.activePackage,
        storageId: st.selectedStorageId,
        key,
      });
      st.selectedEntry = res.entry;
    } catch (err) {
      st.selectedEntry = { error: err?.message || String(err), key };
    }
    renderStorageMain();
  }

  // ── SQLite Operations ──────────────────────────────────────────────────────
  async function loadDbInspect(dbId, { silent = false, forceRefresh = false } = {}) {
    if (!dbId || !st.activePackage) return;
    st.selectedDbId = dbId;
    if (!silent) {
      st.sqliteLoading = true;
      renderSidebar();
      renderSqliteMain();
    }
    try {
      const res = await callData("sqlite_inspect", {
        packageName: st.activePackage,
        databaseId: dbId,
        includeRowCounts: true,
        forceRefresh,
      });
      st.dbInspect = res;
      // Preserve or select first table/view
      const allEntities = [];
      for (const sc of res.schemas || []) {
        for (const t of sc.tables || []) allEntities.push(t);
        for (const v of sc.views || []) allEntities.push(v);
      }
      if (!st.selectedEntity || !allEntities.some((e) => e.schema === st.selectedEntity.schema && e.name === st.selectedEntity.name)) {
        st.selectedEntity = allEntities[0] || null;
        st.browseOffset = 0;
        st.browseSortCol = null;
        st.browseWhere = "";
        st.browseSearch = "";
      }
      if (st.selectedEntity) {
        if (!st.sqlText.trim()) {
          st.sqlText = `SELECT *\nFROM ${quoteIdent(st.selectedEntity.name)}\nLIMIT 100;`;
        }
        await loadBrowseEntity({ silent: true, forceRefresh: false });
      }
    } catch (err) {
      showToast(`SQLite inspect failed: ${err?.message || err}`, 3200);
    } finally {
      st.sqliteLoading = false;
      renderSidebar();
      renderSqliteMain();
    }
  }

  async function loadBrowseEntity({ silent = false, forceRefresh = false } = {}) {
    if (!st.selectedDbId || !st.selectedEntity || !st.activePackage) return;
    if (!silent) {
      st.sqliteLoading = true;
      renderSqliteMain();
    }
    try {
      const res = await callData("sqlite_browse", {
        packageName: st.activePackage,
        databaseId: st.selectedDbId,
        schema: st.selectedEntity.schema || "main",
        entity: st.selectedEntity.name,
        limit: st.browseLimit,
        offset: st.browseOffset,
        sortColumn: st.browseSortCol || undefined,
        sortDirection: st.browseSortDir,
        whereClause: st.browseWhere || undefined,
        search: st.browseSearch || undefined,
        forceRefresh,
      });
      st.browseData = res;
      st.entityStructure = res.structure || null;
      if (res.columns) {
        st.schemaColumnsCache.set(st.selectedEntity.name, res.columns.map((c) => c.name));
      }
    } catch (err) {
      showToast(`Browse failed: ${err?.message || err}`, 3500);
    } finally {
      st.sqliteLoading = false;
      renderSqliteMain();
    }
  }

  async function runSqlQuery({ currentOnly = false, cursorOffset = 0 } = {}) {
    if (!st.selectedDbId || !st.activePackage) {
      showToast("Select a SQLite database first", 2200);
      return;
    }
    let queryToRun = st.sqlText;
    if (currentOnly) {
      const cur = getStatementAtCursorClient(st.sqlText, cursorOffset);
      if (!cur) {
        showToast("No SQL statement at cursor", 2000);
        return;
      }
      queryToRun = cur.sql;
    }
    if (!String(queryToRun || "").trim()) {
      showToast("SQL editor is empty", 2000);
      return;
    }

    st.sqlRunning = true;
    st.sqlErrorLine = null;
    renderSqliteSqlResults();

    try {
      st.sqlHistory = saveSqlHistory(queryToRun);
      const res = await callData("sqlite_query", {
        packageName: st.activePackage,
        databaseId: st.selectedDbId,
        sql: queryToRun,
        readOnly: st.sqlReadOnly,
        maxRows: 1000,
      });
      st.sqlResults = res;
      st.sqlActiveResultIdx = Math.max(0, (res.completedResults?.length || 1) - 1);
      if (!res.ok && res.error?.line) {
        st.sqlErrorLine = res.error.line;
      }
      if (res.requiresRestart) {
        st.needsRestart = true;
        syncRestartBtn();
      }
      if (res.mutated) {
        await loadDbInspect(st.selectedDbId, { silent: true, forceRefresh: true });
      }
    } catch (err) {
      st.sqlResults = {
        ok: false,
        completedResults: [],
        error: { message: err?.message || String(err), line: 1, statementIndex: 0 },
      };
      st.sqlErrorLine = 1;
    } finally {
      st.sqlRunning = false;
      renderSqliteMain();
    }
  }

  // ── Attach to Chat ─────────────────────────────────────────────────────────
  async function attachCurrentContextToChat() {
    if (!st.activePackage) {
      showToast("No active app data to attach", 2200);
      return;
    }
    const platLabel = platform === "ios" ? "iOS" : "Android";

    if (st.mode === "storage") {
      const storage = st.storages.find((s) => s.id === st.selectedStorageId);
      if (st.selectedEntry && !st.selectedEntry.loading && !st.selectedEntry.error) {
        const e = st.selectedEntry;
        const valPreview =
          e.type === "buffer"
            ? formatHexAsciiDump(e.value)
            : typeof e.value === "string"
              ? e.value.slice(0, 12000)
              : String(e.value);
        await onAttachToChat?.({
          label: `${storage?.adapterName || "Storage"}: ${e.key.slice(0, 28)}`,
          description: `${platLabel} ${st.activePackage} · ${storage?.name || ""}`,
          text: `${platLabel} Storage Entry (${st.activePackage})\nStorage: ${storage?.adapterName} / ${storage?.name}\nKey: ${e.key}\nType: ${e.type} (${fmtBytes(e.valueSize)})\n\n\`\`\`\n${valPreview}\n\`\`\``,
        });
        return;
      }
      const list = st.storageList?.entries || [];
      const summary = list
        .slice(0, 40)
        .map((e) => `- ${e.key} [${e.type}, ${fmtBytes(e.valueSize)}]: ${e.preview}`)
        .join("\n");
      await onAttachToChat?.({
        label: `${storage?.adapterName || "Storage"} (${list.length})`,
        description: `${platLabel} ${st.activePackage} · ${storage?.name || ""}`,
        text: `${platLabel} Storage Snapshot (${st.activePackage})\nStorage: ${storage?.adapterName || "Storage"} / ${storage?.name || ""}\nTotal entries: ${st.storageList?.totalCount ?? list.length}\n\n${summary || "(empty)"}`,
      });
      return;
    }

    // SQLite attach
    const db = st.databases.find((d) => d.id === st.selectedDbId);
    if (st.sqliteSubTab === "sql" && st.sqlResults) {
      const activeRes = st.sqlResults.completedResults?.[st.sqlActiveResultIdx];
      const rows = (activeRes?.rows || []).slice(0, 40);
      await onAttachToChat?.({
        label: `SQL: ${db?.name || "SQLite"} (${rows.length} rows)`,
        description: `${platLabel} ${st.activePackage} · ${db?.path || ""}`,
        text: `${platLabel} SQLite Query Result (${st.activePackage} · ${db?.path})\n\n\`\`\`sql\n${activeRes?.sql || st.sqlText}\n\`\`\`\n\n${
          st.sqlResults.error
            ? `Error (line ${st.sqlResults.error.line}): ${st.sqlResults.error.message}`
            : `Rows: ${activeRes?.rowCount ?? 0} · Changes: ${activeRes?.changes ?? 0} · ${activeRes?.durationMs ?? 0}ms\n\`\`\`json\n${JSON.stringify(rows, null, 2).slice(0, 12000)}\n\`\`\``
        }`,
      });
      return;
    }

    const ent = st.selectedEntity;
    const rows = (st.browseData?.rows || []).slice(0, 30).map((r) => {
      const o = { ...r };
      delete o[HIDDEN_ROWID_COLUMN];
      return o;
    });
    const ddl = st.entityStructure?.sql || "";
    await onAttachToChat?.({
      label: `SQLite: ${ent?.name || db?.name || "DB"}`,
      description: `${platLabel} ${st.activePackage} · ${db?.name || ""}`,
      text: `${platLabel} SQLite Table (${st.activePackage} · ${db?.path})\nEntity: ${ent?.schema || "main"}.${ent?.name || ""} (${st.browseData?.totalCount ?? 0} total rows)\n\nSchema:\n\`\`\`sql\n${ddl}\n\`\`\`\n\nSample Rows (${rows.length}):\n\`\`\`json\n${JSON.stringify(rows, null, 2).slice(0, 12000)}\n\`\`\``,
    });
  }

  // ── Rendering: Unified Workspace & Sidebar ─────────────────────────────────
  function renderWorkspace() {
    renderSidebar();
    if (st.mode === "storage") {
      renderStorageMain();
    } else {
      renderSqliteMain();
    }
  }

  function renderSidebar() {
    if (st.mode === "storage") {
      if (!st.storages.length) {
        ui.sidebar.innerHTML = `<div class="data-side-empty">${st.loading ? "Scanning sandbox…" : "No key-value storages detected."}</div>`;
        return;
      }
      // Group storages by adapterName (Rozenite storage-groups.ts parity)
      const groups = new Map();
      for (const s of st.storages) {
        const g = s.adapterName || "Storage";
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(s);
      }

      let html = `<div class="data-side-scroll">`;
      for (const [groupName, items] of groups.entries()) {
        html += `<div class="data-side-group"><div class="data-side-group-title">${esc(groupName)}</div>`;
        for (const s of items) {
          const active = s.id === st.selectedStorageId;
          const badges = [];
          if (s.locked) badges.push(`<span class="data-chip warn">LOCK</span>`);
          else if (s.encrypted) badges.push(`<span class="data-chip muted">ENC</span>`);
          else if (s.readOnly) badges.push(`<span class="data-chip muted">RO</span>`);
          const cnt = s.entryCount != null ? `<span class="data-side-cnt">${s.entryCount}</span>` : "";
          html += `
            <button type="button" class="data-side-item ${active ? "active" : ""}" data-sid="${esc(s.id)}" title="${esc(s.path)}">
              <span class="data-side-name">${esc(s.name)}</span>
              <span class="data-side-meta">${badges.join("")}${cnt}</span>
            </button>`;
        }
        html += `</div>`;
      }
      html += `</div>`;
      ui.sidebar.innerHTML = html;

      ui.sidebar.querySelectorAll(".data-side-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          const sid = btn.dataset.sid;
          if (sid === st.selectedStorageId) return;
          st.selectedStorageId = sid;
          st.storageOffset = 0;
          st.selectedKey = null;
          st.selectedEntry = null;
          st.storageList = null;
          renderSidebar();
          loadStorageList();
        });
      });
      return;
    }

    // SQLite sidebar
    if (!st.databases.length) {
      ui.sidebar.innerHTML = `<div class="data-side-empty">${st.loading ? "Scanning SQLite databases…" : "No SQLite databases detected."}</div>`;
      return;
    }

    const q = st.entitySearch.trim().toLowerCase();
    let html = `<div class="data-side-scroll">`;
    html += `<div class="data-side-group"><div class="data-side-group-title">Databases (${st.databases.length})</div>`;
    for (const db of st.databases) {
      const active = db.id === st.selectedDbId;
      html += `
        <button type="button" class="data-side-item data-db-item ${active ? "active" : ""}" data-dbid="${esc(db.id)}" title="${esc(db.path)} · ${fmtBytes(db.sizeBytes)}">
          <div class="data-db-title-col">
            <span class="data-side-name">${esc(db.name)}</span>
            <span class="data-db-sub">${esc(db.sourceLabel)} · ${fmtBytes(db.sizeBytes)}${db.hasWal ? " · WAL" : ""}</span>
          </div>
        </button>`;
    }
    html += `</div>`;

    if (st.dbInspect && st.selectedDbId) {
      html += `
        <div class="data-side-filter">
          <input id="dataEntitySearch" class="data-mini-input" type="text" value="${esc(st.entitySearch)}" placeholder="Filter tables / views…" autocomplete="off" spellcheck="false" />
          <button id="btnDataDropAll" type="button" class="data-icon-btn danger" data-tip="Drop all tables & views in schema">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.8 4.2h10.4M6 4.2V2.9a.7.7 0 0 1 .7-.7h2.6a.7.7 0 0 1 .7.7v1.3M4.4 4.2l.6 8.8a1 1 0 0 0 1 .9h4a1 1 0 0 0 1-.9l.6-8.8"/></svg>
          </button>
        </div>
      `;

      for (const sc of st.dbInspect.schemas || []) {
        const tables = (sc.tables || []).filter((t) => !q || t.name.toLowerCase().includes(q));
        const views = (sc.views || []).filter((v) => !q || v.name.toLowerCase().includes(q));

        html += `<div class="data-side-group"><div class="data-side-group-title">Tables (${tables.length})${sc.name !== "main" ? ` · ${esc(sc.name)}` : ""}</div>`;
        if (!tables.length) {
          html += `<div class="data-side-empty-inline">No tables</div>`;
        }
        for (const t of tables) {
          const active = st.selectedEntity?.name === t.name && st.selectedEntity?.schema === t.schema;
          html += `
            <div class="data-side-row ${active ? "active" : ""}">
              <button type="button" class="data-side-item entity-pick" data-schema="${esc(t.schema)}" data-entity="${esc(t.name)}" data-etype="table">
                <span class="data-side-name">${esc(t.name)}</span>
                ${t.rowCount != null ? `<span class="data-side-cnt">${t.rowCount}</span>` : ""}
              </button>
              <button type="button" class="data-row-hover-btn danger entity-drop" data-schema="${esc(t.schema)}" data-entity="${esc(t.name)}" data-etype="table" title="Drop table">×</button>
            </div>`;
        }
        html += `</div>`;

        if (views.length > 0) {
          html += `<div class="data-side-group"><div class="data-side-group-title">Views (${views.length})</div>`;
          for (const v of views) {
            const active = st.selectedEntity?.name === v.name && st.selectedEntity?.schema === v.schema;
            html += `
              <div class="data-side-row ${active ? "active" : ""}">
                <button type="button" class="data-side-item entity-pick" data-schema="${esc(v.schema)}" data-entity="${esc(v.name)}" data-etype="view">
                  <span class="data-side-name">${esc(v.name)}</span>
                  ${v.rowCount != null ? `<span class="data-side-cnt">${v.rowCount}</span>` : ""}
                </button>
                <button type="button" class="data-row-hover-btn danger entity-drop" data-schema="${esc(v.schema)}" data-entity="${esc(v.name)}" data-etype="view" title="Drop view">×</button>
              </div>`;
          }
          html += `</div>`;
        }
      }
    }

    html += `</div>`;
    ui.sidebar.innerHTML = html;

    ui.sidebar.querySelectorAll(".data-db-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        const dbId = btn.dataset.dbid;
        if (dbId === st.selectedDbId) return;
        st.selectedDbId = dbId;
        st.selectedEntity = null;
        st.dbInspect = null;
        st.browseData = null;
        st.sqlResults = null;
        st.sqlText = "";
        loadDbInspect(dbId);
      });
    });

    const entSearch = ui.sidebar.querySelector("#dataEntitySearch");
    entSearch?.addEventListener("input", (e) => {
      st.entitySearch = e.target.value;
      renderSidebar();
      const el = ui.sidebar.querySelector("#dataEntitySearch");
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });

    ui.sidebar.querySelector("#btnDataDropAll")?.addEventListener("click", () => openDropAllModal());

    ui.sidebar.querySelectorAll(".entity-pick").forEach((btn) => {
      btn.addEventListener("click", () => {
        st.selectedEntity = {
          schema: btn.dataset.schema || "main",
          name: btn.dataset.entity,
          type: btn.dataset.etype || "table",
        };
        st.browseOffset = 0;
        st.browseSortCol = null;
        st.browseWhere = "";
        st.browseSearch = "";
        if (st.sqliteSubTab === "sql") {
          st.sqlText = `SELECT *\nFROM ${quoteIdent(st.selectedEntity.name)}\nLIMIT 100;`;
        }
        renderSidebar();
        loadBrowseEntity();
      });
    });

    ui.sidebar.querySelectorAll(".entity-drop").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openDropEntityModal({
          schema: btn.dataset.schema || "main",
          name: btn.dataset.entity,
          type: btn.dataset.etype || "table",
        });
      });
    });
  }

  // ── Rendering: Key-Value Storage Main Workspace ────────────────────────────
  function renderStorageMain() {
    const storage = st.storages.find((s) => s.id === st.selectedStorageId);
    if (!storage) {
      ui.main.innerHTML = `
        <div class="data-empty-state">
          <div class="data-empty-title">${st.loading ? "Scanning app storages…" : "No Key-Value Storage Selected"}</div>
          <div class="data-empty-sub">${
            st.activePackage
              ? `Scanned ${esc(st.activePackage)} for AsyncStorage, MMKV, ${platform === "ios" ? "UserDefaults, Keychain" : "SharedPreferences, DataStore, SecureStore"}.`
              : "Launch a debuggable app and click Refresh to auto-detect its storages."
          }</div>
        </div>`;
      return;
    }

    const listData = st.storageList;
    const isLocked = Boolean(listData?.locked ?? storage.locked);
    const isReadOnly = Boolean(listData?.readOnly ?? storage.readOnly);
    const entries = listData?.entries || [];

    ui.main.innerHTML = `
      <div class="data-kv-wrap">
        <div class="data-subbar">
          <div class="data-subbar-title">
            <span class="data-badge adapter">${esc(storage.adapterName)}</span>
            <span class="data-title-text" title="${esc(storage.path)}">${esc(storage.name)}</span>
            ${storage.encrypted ? `<span class="data-badge ${isLocked ? "warn" : "ok"}">${isLocked ? "Encrypted · Locked" : "Unlocked"}</span>` : ""}
            ${isReadOnly && !isLocked ? `<span class="data-badge muted">Read-Only</span>` : ""}
          </div>
          <div class="data-subbar-actions">
            ${storage.encrypted && !isLocked && storage.adapterId === "mmkv" ? `<button id="btnKvLock" type="button" class="data-mini-btn">Lock</button>` : ""}
            ${!isReadOnly ? `<button id="btnKvAdd" type="button" class="data-mini-btn primary">+ Add</button>` : ""}
            ${!isReadOnly ? `<button id="btnKvImport" type="button" class="data-mini-btn" data-tip="Import Rozenite Snapshot V1 JSON">Import</button>` : ""}
            ${!isLocked ? `<button id="btnKvExport" type="button" class="data-mini-btn" data-tip="Export Rozenite Snapshot V1 JSON">Export</button>` : ""}
            ${!isReadOnly && storage.capabilities?.supportsClear ? `<button id="btnKvClear" type="button" class="data-mini-btn danger">Clear</button>` : ""}
          </div>
        </div>

        ${storage.note ? `<div class="data-info-strip">${esc(storage.note)}</div>` : ""}

        ${
          isLocked
            ? `
              <div class="data-lock-card">
                <div class="data-lock-title">Encrypted MMKV Store</div>
                <div class="data-lock-desc">This MMKV file is encrypted with AES-128-CFB. Enter the app's dev <code>encryptionKey</code> to decrypt and inspect in memory (never written to disk).</div>
                <form id="kvUnlockForm" class="data-lock-form">
                  <input id="kvUnlockInput" type="password" class="data-text-input" placeholder="Enter MMKV encryptionKey…" autocomplete="off" />
                  <button type="submit" class="data-mini-btn primary">Unlock</button>
                </form>
              </div>`
            : `
              <div class="data-filter-bar">
                <div class="data-search-box">
                  <input id="kvSearchInput" class="data-bare-input" type="text" value="${esc(st.storageFilter)}" placeholder="Filter keys or values…" autocomplete="off" spellcheck="false" />
                  ${st.storageFilter ? `<button id="btnKvSearchClear" type="button" class="data-clear-x">×</button>` : ""}
                </div>
                <div id="kvTypeSelect" class="agy-select compact" data-value="${esc(st.storageTypeFilter)}"></div>
                <div id="kvSortSelect" class="agy-select compact" data-value="${esc(st.storageSort)}"></div>
              </div>

              <div class="data-kv-split ${st.selectedKey ? "has-detail" : ""}">
                <div class="data-kv-list-pane">
                  <div class="data-kv-table-wrap">
                    ${
                      st.storageLoading
                        ? `<div class="data-empty-inline">Loading entries…</div>`
                        : entries.length === 0
                          ? `<div class="data-empty-inline">${st.storageFilter ? "No matching keys." : "Storage is empty."}</div>`
                          : `
                            <table class="data-table kv-table">
                              <thead>
                                <tr>
                                  <th class="col-key">Key</th>
                                  <th class="col-type">Type</th>
                                  <th class="col-val">Value Preview</th>
                                  <th class="col-size">Size</th>
                                  <th class="col-act"></th>
                                </tr>
                              </thead>
                              <tbody>
                                ${entries
                                  .map((e) => {
                                    const sel = st.selectedKey === e.key;
                                    return `
                                      <tr class="kv-row ${sel ? "selected" : ""}" data-key="${esc(e.key)}">
                                        <td class="col-key mono" title="${esc(e.key)}">${esc(e.key)}</td>
                                        <td class="col-type"><span class="data-type-pill t-${esc(e.type)}">${esc(e.type)}</span></td>
                                        <td class="col-val mono" title="${esc(e.preview)}">${esc(e.preview)}</td>
                                        <td class="col-size mono muted">${fmtBytes(e.valueSize)}</td>
                                        <td class="col-act">
                                          <button type="button" class="data-row-btn kv-copy-btn" data-key="${esc(e.key)}" title="Copy value">Copy</button>
                                          ${!isReadOnly ? `<button type="button" class="data-row-btn danger kv-del-btn" data-key="${esc(e.key)}" title="Delete">×</button>` : ""}
                                        </td>
                                      </tr>`;
                                  })
                                  .join("")}
                              </tbody>
                            </table>`
                    }
                  </div>
                  <div class="data-pager">
                    <span class="data-pager-meta">
                      ${
                        listData
                          ? `Showing ${entries.length ? listData.offset + 1 : 0}–${listData.offset + entries.length} of ${listData.filteredCount}${listData.filteredCount !== listData.totalCount ? ` (${listData.totalCount} total)` : ""}`
                          : "0 entries"
                      }
                    </span>
                    <div class="data-pager-btns">
                      <button id="btnKvPrev" type="button" class="data-mini-btn" ${!listData || listData.offset <= 0 ? "disabled" : ""}>Prev</button>
                      <button id="btnKvNext" type="button" class="data-mini-btn" ${!listData || !listData.hasMore ? "disabled" : ""}>Next</button>
                    </div>
                  </div>
                </div>

                ${st.selectedKey ? `<div id="kvDetailPane" class="data-kv-detail"></div>` : ""}
              </div>`
        }
      </div>
    `;

    // Wire actions
    ui.main.querySelector("#btnKvAdd")?.addEventListener("click", () => openStorageEditorModal(storage, null));
    ui.main.querySelector("#btnKvImport")?.addEventListener("click", () => openSnapshotImportModal(storage));
    ui.main.querySelector("#btnKvExport")?.addEventListener("click", async () => {
      try {
        const res = await callData("storage_export_snapshot", {
          packageName: st.activePackage,
          storageId: storage.id,
        });
        const text = JSON.stringify(res.snapshot, null, 2);
        downloadTextFile(res.filename || "storage-snapshot.json", text, "application/json");
        await copyText(text, `Exported & copied Rozenite Snapshot V1 (${res.snapshot.entries.length} entries)`);
      } catch (err) {
        showToast(`Export failed: ${err?.message || err}`, 3200);
      }
    });
    ui.main.querySelector("#btnKvClear")?.addEventListener("click", () => openConfirmModal({
      title: `Clear "${storage.name}"?`,
      message: `This will permanently delete all entries in ${storage.adapterName} / ${storage.name}.`,
      confirmLabel: "Clear Storage",
      danger: true,
      onConfirm: async () => {
        const res = await callData("storage_clear", { packageName: st.activePackage, storageId: storage.id });
        if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
        st.selectedKey = null;
        st.selectedEntry = null;
        st.storageOffset = 0;
        showToast(`Cleared ${storage.name}`);
        await loadStorageList({ forceRefresh: true });
      },
    }));
    ui.main.querySelector("#btnKvLock")?.addEventListener("click", async () => {
      await callData("storage_lock", { packageName: st.activePackage, storageId: storage.id });
      st.selectedKey = null;
      st.selectedEntry = null;
      await refreshDiscovery({ forceRefresh: true });
      showToast(`Locked ${storage.name}`);
    });

    // Unlock form
    const unlockForm = ui.main.querySelector("#kvUnlockForm");
    unlockForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const keyVal = ui.main.querySelector("#kvUnlockInput")?.value || "";
      if (!keyVal) return;
      try {
        const res = await callData("storage_unlock", {
          packageName: st.activePackage,
          storageId: storage.id,
          encryptionKey: keyVal,
        });
        showToast(`Unlocked ${storage.name} (${res.entryCount} entries)`);
        await refreshDiscovery({ forceRefresh: true });
      } catch (err) {
        showToast(err?.message || "Unlock failed", 3500);
      }
    });

    if (isLocked) return;

    // Filter selects (AGY Minimal custom select)
    const typeMount = ui.main.querySelector("#kvTypeSelect");
    const sortMount = ui.main.querySelector("#kvSortSelect");
    if (typeMount) {
      kvTypeSelectCtrl = createAgySelect({
        mountEl: typeMount,
        value: st.storageTypeFilter,
        options: [
          { value: "all", label: "All types", shortLabel: "Type" },
          { value: "string", label: "String", dot: "var(--json-str)" },
          { value: "number", label: "Number", dot: "var(--json-num)" },
          { value: "boolean", label: "Boolean", dot: "var(--json-bool)" },
          { value: "buffer", label: "Buffer", dot: "var(--accent)" },
        ],
        onChange: (val) => {
          st.storageTypeFilter = val;
          st.storageOffset = 0;
          loadStorageList();
        },
      });
    }
    if (sortMount) {
      kvSortSelectCtrl = createAgySelect({
        mountEl: sortMount,
        value: st.storageSort,
        options: [
          { value: "key-asc", label: "Key A → Z", shortLabel: "Key ↑" },
          { value: "key-desc", label: "Key Z → A", shortLabel: "Key ↓" },
          { value: "size-desc", label: "Largest first", shortLabel: "Size ↓" },
          { value: "type-asc", label: "Type", shortLabel: "Type" },
        ],
        onChange: (val) => {
          st.storageSort = val;
          st.storageOffset = 0;
          loadStorageList();
        },
      });
    }

    let searchDebounce = null;
    const searchEl = ui.main.querySelector("#kvSearchInput");
    searchEl?.addEventListener("input", (e) => {
      st.storageFilter = e.target.value;
      st.storageOffset = 0;
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => loadStorageList({ silent: true }), 180);
    });
    ui.main.querySelector("#btnKvSearchClear")?.addEventListener("click", () => {
      st.storageFilter = "";
      st.storageOffset = 0;
      loadStorageList();
    });

    ui.main.querySelector("#btnKvPrev")?.addEventListener("click", () => {
      st.storageOffset = Math.max(0, st.storageOffset - st.storageLimit);
      loadStorageList();
    });
    ui.main.querySelector("#btnKvNext")?.addEventListener("click", () => {
      st.storageOffset += st.storageLimit;
      loadStorageList();
    });

    ui.main.querySelectorAll(".kv-row").forEach((tr) => {
      tr.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        selectStorageEntry(tr.dataset.key);
      });
    });

    ui.main.querySelectorAll(".kv-copy-btn").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          const res = await callData("storage_get", {
            packageName: st.activePackage,
            storageId: storage.id,
            key: btn.dataset.key,
          });
          const val = res.entry.type === "buffer"
            ? (res.entry.value || []).map((b) => Number(b).toString(16).padStart(2, "0")).join(" ")
            : String(res.entry.value ?? "");
          await copyText(val, `Copied "${btn.dataset.key}"`);
        } catch (err) {
          showToast(err?.message || "Copy failed", 2400);
        }
      });
    });

    ui.main.querySelectorAll(".kv-del-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const key = btn.dataset.key;
        openConfirmModal({
          title: `Delete key?`,
          message: `Remove "${key}" from ${storage.name}?`,
          confirmLabel: "Delete",
          danger: true,
          onConfirm: async () => {
            const res = await callData("storage_delete", {
              packageName: st.activePackage,
              storageId: storage.id,
              key,
            });
            if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
            if (st.selectedKey === key) { st.selectedKey = null; st.selectedEntry = null; }
            showToast(`Deleted "${key}"`);
            await loadStorageList({ forceRefresh: true });
          },
        });
      });
    });

    if (st.selectedKey) {
      renderStorageDetailPane(storage, isReadOnly);
    }
  }

  function renderStorageDetailPane(storage, isReadOnly) {
    const pane = ui.main.querySelector("#kvDetailPane");
    if (!pane) return;
    const entry = st.selectedEntry;

    if (!entry || entry.loading) {
      pane.innerHTML = `<div class="data-empty-inline">Loading value…</div>`;
      return;
    }
    if (entry.error) {
      pane.innerHTML = `<div class="data-empty-inline err">${esc(entry.error)}</div>`;
      return;
    }

    const parsedJson = entry.type === "string" ? tryParseJsonBody(entry.value, "application/json") : { isJson: false };

    pane.innerHTML = `
      <div class="data-detail-head">
        <div class="data-detail-key-wrap">
          <span class="data-type-pill t-${esc(entry.type)}">${esc(entry.type)}</span>
          <span class="data-detail-key mono" title="${esc(entry.key)}">${esc(entry.key)}</span>
          <span class="data-detail-size">${fmtBytes(entry.valueSize)}</span>
        </div>
        <div class="data-detail-actions">
          ${
            parsedJson.isJson
              ? `<div class="data-mini-seg">
                  <button type="button" class="data-mseg-btn ${st.entryViewJsonMode === "pretty" ? "active" : ""}" data-jmode="pretty">Pretty</button>
                  <button type="button" class="data-mseg-btn ${st.entryViewJsonMode === "tree" ? "active" : ""}" data-jmode="tree">Tree</button>
                  <button type="button" class="data-mseg-btn ${st.entryViewJsonMode === "raw" ? "active" : ""}" data-jmode="raw">Raw</button>
                 </div>`
              : ""
          }
          <button id="btnKvDetCopy" type="button" class="data-mini-btn">Copy</button>
          ${!isReadOnly ? `<button id="btnKvDetEdit" type="button" class="data-mini-btn primary">Edit</button>` : ""}
          <button id="btnKvDetClose" type="button" class="data-icon-btn" aria-label="Close detail">×</button>
        </div>
      </div>
      <div id="kvDetailBody" class="data-detail-body"></div>
    `;

    const bodyEl = pane.querySelector("#kvDetailBody");
    if (entry.type === "string" && parsedJson.isJson) {
      if (st.entryViewJsonMode === "tree") {
        bodyEl.appendChild(buildJsonTreeElement(parsedJson.value, { defaultExpandDepth: 3 }));
      } else if (st.entryViewJsonMode === "raw") {
        const pre = document.createElement("pre");
        pre.className = "data-code-pre";
        pre.textContent = entry.value;
        bodyEl.appendChild(pre);
      } else {
        bodyEl.appendChild(buildJsonPrettyElement(parsedJson.pretty));
      }
    } else if (entry.type === "buffer") {
      const pre = document.createElement("pre");
      pre.className = "data-code-pre";
      pre.textContent = formatHexAsciiDump(entry.value);
      bodyEl.appendChild(pre);
    } else {
      const pre = document.createElement("pre");
      pre.className = "data-code-pre";
      pre.textContent = String(entry.value ?? "");
      bodyEl.appendChild(pre);
    }

    pane.querySelectorAll(".data-mseg-btn").forEach((b) => {
      b.addEventListener("click", () => {
        st.entryViewJsonMode = b.dataset.jmode;
        renderStorageDetailPane(storage, isReadOnly);
      });
    });
    pane.querySelector("#btnKvDetCopy")?.addEventListener("click", () => {
      const val = entry.type === "buffer"
        ? (entry.value || []).map((b) => Number(b).toString(16).padStart(2, "0")).join(" ")
        : parsedJson.isJson && st.entryViewJsonMode === "pretty"
          ? parsedJson.pretty
          : String(entry.value ?? "");
      copyText(val, "Copied value");
    });
    pane.querySelector("#btnKvDetEdit")?.addEventListener("click", () => openStorageEditorModal(storage, entry));
    pane.querySelector("#btnKvDetClose")?.addEventListener("click", () => {
      st.selectedKey = null;
      st.selectedEntry = null;
      renderStorageMain();
    });
  }

  // ── Rendering: SQLite Main Workspace ───────────────────────────────────────
  function renderSqliteMain() {
    const db = st.databases.find((d) => d.id === st.selectedDbId);
    if (!db) {
      ui.main.innerHTML = `
        <div class="data-empty-state">
          <div class="data-empty-title">${st.loading ? "Scanning SQLite databases…" : "No SQLite Database Selected"}</div>
          <div class="data-empty-sub">Auto-scans app sandbox for SQLite files (by extension &amp; <code>SQLite format 3</code> header, WAL-safe).</div>
        </div>`;
      return;
    }

    const meta = st.dbInspect?.meta;
    const ent = st.selectedEntity;

    ui.main.innerHTML = `
      <div class="data-sql-wrap">
        <div class="data-subbar">
          <div class="data-subbar-title">
            <span class="data-badge adapter">${esc(db.sourceLabel)}</span>
            <span class="data-title-text">${esc(db.name)}${ent ? ` <span class="muted">/</span> ${esc(ent.name)}` : ""}</span>
            ${meta ? `<span class="data-meta-hint">${esc(meta.journalMode.toUpperCase())} · v${meta.userVersion}</span>` : ""}
          </div>
          <div class="data-mini-seg" role="tablist">
            <button type="button" class="data-mseg-btn ${st.sqliteSubTab === "data" ? "active" : ""}" data-stab="data">Data</button>
            <button type="button" class="data-mseg-btn ${st.sqliteSubTab === "structure" ? "active" : ""}" data-stab="structure">Structure</button>
            <button type="button" class="data-mseg-btn ${st.sqliteSubTab === "sql" ? "active" : ""}" data-stab="sql">SQL</button>
          </div>
        </div>
        <div id="sqliteSubBody" class="data-sql-subbody"></div>
      </div>
    `;

    ui.main.querySelectorAll("[data-stab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        st.sqliteSubTab = btn.dataset.stab;
        renderSqliteMain();
      });
    });

    const subBody = ui.main.querySelector("#sqliteSubBody");
    if (st.sqliteSubTab === "data") renderSqliteDataTab(subBody);
    else if (st.sqliteSubTab === "structure") renderSqliteStructureTab(subBody);
    else renderSqliteSqlTab(subBody);
  }

  function renderCellPreviewHtml(val) {
    if (val === null || val === undefined) {
      return `<span class="sql-null-pill">NULL</span>`;
    }
    if (typeof val === "object" && val.__sqliteType === "blob") {
      return `<span class="sql-blob-pill" title="${esc(val.hex || "")}">${esc(val.preview || `BLOB (${val.byteLength} B)`)}</span>`;
    }
    if (typeof val === "number") {
      return `<span class="sql-cell-num">${esc(String(val))}</span>`;
    }
    const s = String(val);
    const short = s.length > 140 ? `${s.slice(0, 140)}…` : s;
    return `<span class="sql-cell-txt" title="${esc(s.slice(0, 600))}">${esc(short)}</span>`;
  }

  function renderSqliteDataTab(root) {
    if (!st.selectedEntity) {
      root.innerHTML = `<div class="data-empty-inline">Select a table or view from the left sidebar, or switch to the <strong>SQL</strong> tab.</div>`;
      return;
    }

    const bd = st.browseData;
    const cols = bd?.columns || [];
    const rows = bd?.rows || [];
    const canMutate = bd?.rowIdentity && bd.rowIdentity.mode !== "readonly";
    const isTable = st.selectedEntity.type === "table";

    root.innerHTML = `
      <div class="data-filter-bar">
        <div class="data-search-box">
          <input id="sqlBrowseSearch" class="data-bare-input" type="text" value="${esc(st.browseSearch)}" placeholder="Search rows…" autocomplete="off" spellcheck="false" />
        </div>
        <div class="data-search-box where-box">
          <span class="where-prefix">WHERE</span>
          <input id="sqlBrowseWhere" class="data-bare-input mono" type="text" value="${esc(st.browseWhere)}" placeholder="e.g. id > 10" autocomplete="off" spellcheck="false" />
        </div>
        <div id="sqlPageSizeSelect" class="agy-select compact"></div>
        ${isTable ? `<button id="btnSqlInsert" type="button" class="data-mini-btn primary">+ Row</button>` : ""}
        <button id="btnSqlExportJson" type="button" class="data-mini-btn" data-tip="Export rows as JSON">JSON</button>
        <button id="btnSqlExportCsv" type="button" class="data-mini-btn" data-tip="Export rows as CSV">CSV</button>
      </div>

      <div class="data-grid-wrap">
        ${
          st.sqliteLoading
            ? `<div class="data-empty-inline">Loading rows…</div>`
            : rows.length === 0
              ? `<div class="data-empty-inline">No rows found.</div>`
              : `
                <table class="data-table sql-grid">
                  <thead>
                    <tr>
                      <th class="col-idx">#</th>
                      ${cols
                        .map((c) => {
                          const sorted = st.browseSortCol === c.name;
                          const arrow = sorted ? (st.browseSortDir === "desc" ? " ↓" : " ↑") : "";
                          return `<th class="sortable ${sorted ? "sorted" : ""}" data-col="${esc(c.name)}" title="${esc(c.name)} ${esc(c.type || "")}${c.pk ? " · PRIMARY KEY" : ""}">
                            ${c.pk ? `<span class="pk-dot" title="Primary Key">PK</span>` : ""}${esc(c.name)}<span class="sort-arr">${arrow}</span>
                          </th>`;
                        })
                        .join("")}
                    </tr>
                  </thead>
                  <tbody>
                    ${rows
                      .map((r, idx) => {
                        return `<tr class="sql-data-row" data-ridx="${idx}">
                          <td class="col-idx mono muted">${(bd.offset || 0) + idx + 1}</td>
                          ${cols.map((c) => `<td class="mono">${renderCellPreviewHtml(r[c.name])}</td>`).join("")}
                        </tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>`
        }
      </div>

      <div class="data-pager">
        <span class="data-pager-meta">
          ${
            bd
              ? `${rows.length ? bd.offset + 1 : 0}–${bd.offset + rows.length} of ${bd.totalCount} rows · ${bd.durationMs}ms${!canMutate ? ` · ${bd.rowIdentity?.reason || "Read-only"}` : " · Click row to inspect/edit"}`
              : "0 rows"
          }
        </span>
        <div class="data-pager-btns">
          <button id="btnSqlPrev" type="button" class="data-mini-btn" ${!bd || bd.offset <= 0 ? "disabled" : ""}>Prev</button>
          <button id="btnSqlNext" type="button" class="data-mini-btn" ${!bd || !bd.hasMore ? "disabled" : ""}>Next</button>
        </div>
      </div>
    `;

    const pageMount = root.querySelector("#sqlPageSizeSelect");
    if (pageMount) {
      sqlPageSelectCtrl = createAgySelect({
        mountEl: pageMount,
        value: String(st.browseLimit),
        options: [
          { value: "50", label: "50 / page", shortLabel: "50" },
          { value: "100", label: "100 / page", shortLabel: "100" },
          { value: "250", label: "250 / page", shortLabel: "250" },
        ],
        onChange: (val) => {
          st.browseLimit = Number(val) || 100;
          st.browseOffset = 0;
          loadBrowseEntity();
        },
      });
    }

    let searchT = null;
    root.querySelector("#sqlBrowseSearch")?.addEventListener("input", (e) => {
      st.browseSearch = e.target.value;
      st.browseOffset = 0;
      clearTimeout(searchT);
      searchT = setTimeout(() => loadBrowseEntity({ silent: true }), 220);
    });
    root.querySelector("#sqlBrowseWhere")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        st.browseWhere = e.target.value.trim();
        st.browseOffset = 0;
        loadBrowseEntity();
      }
    });
    root.querySelector("#sqlBrowseWhere")?.addEventListener("blur", (e) => {
      const next = e.target.value.trim();
      if (next !== st.browseWhere) {
        st.browseWhere = next;
        st.browseOffset = 0;
        loadBrowseEntity();
      }
    });

    root.querySelectorAll("th.sortable").forEach((th) => {
      th.addEventListener("click", () => {
        const col = th.dataset.col;
        if (st.browseSortCol === col) {
          st.browseSortDir = st.browseSortDir === "asc" ? "desc" : "asc";
        } else {
          st.browseSortCol = col;
          st.browseSortDir = "asc";
        }
        st.browseOffset = 0;
        loadBrowseEntity();
      });
    });

    root.querySelectorAll(".sql-data-row").forEach((tr) => {
      tr.addEventListener("click", () => {
        const row = rows[Number(tr.dataset.ridx)];
        if (row) openSqliteRowModal(row, bd);
      });
    });

    root.querySelector("#btnSqlInsert")?.addEventListener("click", () => openSqliteInsertModal(bd));
    root.querySelector("#btnSqlPrev")?.addEventListener("click", () => {
      st.browseOffset = Math.max(0, st.browseOffset - st.browseLimit);
      loadBrowseEntity();
    });
    root.querySelector("#btnSqlNext")?.addEventListener("click", () => {
      st.browseOffset += st.browseLimit;
      loadBrowseEntity();
    });

    const doExport = async (format) => {
      try {
        const res = await callData("sqlite_export", {
          packageName: st.activePackage,
          databaseId: st.selectedDbId,
          schema: st.selectedEntity.schema || "main",
          entity: st.selectedEntity.name,
          format,
          whereClause: st.browseWhere || undefined,
          sortColumn: st.browseSortCol || undefined,
          sortDirection: st.browseSortDir,
        });
        downloadTextFile(res.filename, res.content, res.mimeType);
        await copyText(res.content, `Exported ${res.rowCount} rows as ${format.toUpperCase()}`);
      } catch (err) {
        showToast(`Export failed: ${err?.message || err}`, 3200);
      }
    };
    root.querySelector("#btnSqlExportJson")?.addEventListener("click", () => doExport("json"));
    root.querySelector("#btnSqlExportCsv")?.addEventListener("click", () => doExport("csv"));
  }

  function renderSqliteStructureTab(root) {
    const s = st.entityStructure;
    if (!s) {
      root.innerHTML = `<div class="data-empty-inline">Select a table or view to inspect its columns, keys, indexes, and DDL.</div>`;
      return;
    }

    root.innerHTML = `
      <div class="data-struct-wrap">
        <div class="data-struct-bar">
          <div class="data-mini-seg">
            <button type="button" class="data-mseg-btn ${st.structureSubTab === "columns" ? "active" : ""}" data-sstab="columns">Columns (${s.columns.length})</button>
            <button type="button" class="data-mseg-btn ${st.structureSubTab === "keys" ? "active" : ""}" data-sstab="keys">Keys (${s.primaryKeyColumns.length + s.foreignKeys.length})</button>
            <button type="button" class="data-mseg-btn ${st.structureSubTab === "indexes" ? "active" : ""}" data-sstab="indexes">Indexes (${s.indexes.length})</button>
            <button type="button" class="data-mseg-btn ${st.structureSubTab === "ddl" ? "active" : ""}" data-sstab="ddl">DDL</button>
          </div>
          <button id="btnStructOpenSql" type="button" class="data-mini-btn">Query Table</button>
        </div>
        <div id="structPaneBody" class="data-struct-body"></div>
      </div>
    `;

    root.querySelectorAll("[data-sstab]").forEach((b) => {
      b.addEventListener("click", () => {
        st.structureSubTab = b.dataset.sstab;
        renderSqliteStructureTab(root);
      });
    });
    root.querySelector("#btnStructOpenSql")?.addEventListener("click", () => {
      st.sqlText = `SELECT ${s.columns.map((c) => quoteIdent(c.name)).join(", ")}\nFROM ${quoteIdent(s.name)}\nLIMIT 100;`;
      st.sqliteSubTab = "sql";
      renderSqliteMain();
    });

    const body = root.querySelector("#structPaneBody");
    if (st.structureSubTab === "columns") {
      body.innerHTML = `
        <table class="data-table">
          <thead><tr><th>#</th><th>Column</th><th>Type</th><th>Null</th><th>Default</th><th>Flags</th></tr></thead>
          <tbody>
            ${s.columns
              .map((c) => `
                <tr>
                  <td class="mono muted">${c.cid}</td>
                  <td class="mono">${esc(c.name)}</td>
                  <td class="mono accent">${esc(c.type || "ANY")}</td>
                  <td>${c.notnull ? `<span class="data-chip warn">NOT NULL</span>` : `<span class="muted">NULL</span>`}</td>
                  <td class="mono muted">${c.defaultValue != null ? esc(String(c.defaultValue)) : "—"}</td>
                  <td>
                    ${c.pk ? `<span class="data-chip ok">PK #${c.pk}</span>` : ""}
                    ${c.generated ? `<span class="data-chip muted">GEN</span>` : ""}
                  </td>
                </tr>`)
              .join("")}
          </tbody>
        </table>`;
    } else if (st.structureSubTab === "keys") {
      const pkHtml = s.primaryKeyColumns.length
        ? `<div class="data-struct-section"><div class="data-side-group-title">Primary Key</div><div class="data-pill-list">${s.primaryKeyColumns.map((k) => `<span class="data-chip ok mono">${esc(k)}</span>`).join("")}</div></div>`
        : `<div class="data-struct-section"><div class="data-side-group-title">Row Identity</div><div class="muted">${s.rowIdentity?.mode === "rowid" ? `Implicit ${esc(s.rowIdentity.rowidColumn)}` : esc(s.rowIdentity?.reason || "Read-only")}</div></div>`;
      const fkHtml = s.foreignKeys.length
        ? `<div class="data-struct-section"><div class="data-side-group-title">Foreign Keys (${s.foreignKeys.length})</div>
            <table class="data-table">
              <thead><tr><th>From</th><th>References</th><th>ON UPDATE</th><th>ON DELETE</th></tr></thead>
              <tbody>${s.foreignKeys.map((fk) => `<tr><td class="mono">${esc(fk.from)}</td><td class="mono accent">${esc(fk.table)}.${esc(fk.to || "?")}</td><td class="mono muted">${esc(fk.onUpdate)}</td><td class="mono muted">${esc(fk.onDelete)}</td></tr>`).join("")}</tbody>
            </table></div>`
        : `<div class="data-struct-section"><div class="data-side-group-title">Foreign Keys</div><div class="muted">None defined.</div></div>`;
      body.innerHTML = pkHtml + fkHtml;
    } else if (st.structureSubTab === "indexes") {
      body.innerHTML = s.indexes.length
        ? `<table class="data-table">
            <thead><tr><th>Index Name</th><th>Columns</th><th>Flags</th></tr></thead>
            <tbody>${s.indexes.map((ix) => `<tr><td class="mono">${esc(ix.name)}</td><td class="mono">${esc(ix.columns.join(", "))}</td><td>${ix.unique ? `<span class="data-chip ok">UNIQUE</span>` : ""}${ix.partial ? `<span class="data-chip muted">PARTIAL</span>` : ""}</td></tr>`).join("")}</tbody>
          </table>`
        : `<div class="data-empty-inline">No indexes on this entity.</div>`;
    } else {
      const fullDdl = [s.sql, ...(s.triggers || []).map((t) => `-- Trigger: ${t.name}\n${t.sql}`)].filter(Boolean).join(";\n\n") + ";";
      body.innerHTML = `
        <div class="data-ddl-box">
          <div class="data-ddl-head">
            <span class="muted">SQLite DDL</span>
            <button id="btnCopyDdl" type="button" class="data-mini-btn">Copy DDL</button>
          </div>
          <pre class="data-sql-pre">${highlightSqlToHtml(fullDdl)}</pre>
        </div>`;
      body.querySelector("#btnCopyDdl")?.addEventListener("click", () => copyText(fullDdl, "Copied DDL"));
    }
  }

  // ── Pure-JS SQL Editor (Syntax Highlighting + Autocomplete + Multi-Stmt) ───
  function buildAutocompleteCandidates(sql, cursorPos) {
    const before = sql.slice(0, cursorPos);
    const dotMatch = before.match(/([a-zA-Z_][a-zA-Z0-9_]*)\.([a-zA-Z0-9_]*)$/);
    const wordMatch = !dotMatch && before.match(/([a-zA-Z_][a-zA-Z0-9_]*)$/);
    if (!dotMatch && !wordMatch) return null;

    const allTables = [];
    for (const sc of st.dbInspect?.schemas || []) {
      for (const t of sc.tables || []) allTables.push({ name: t.name, kind: "table" });
      for (const v of sc.views || []) allTables.push({ name: v.name, kind: "view" });
    }

    // Parse simple FROM/JOIN aliases in current query for alias.col completion
    const aliasMap = new Map();
    const aliasRe = /\b(?:from|join)\s+["`]?([a-zA-Z_][a-zA-Z0-9_]*)["`]?(?:\s+(?:as\s+)?([a-zA-Z_][a-zA-Z0-9_]*))?/gi;
    let m;
    while ((m = aliasRe.exec(sql)) !== null) {
      const tbl = m[1];
      const al = m[2];
      aliasMap.set(tbl.toLowerCase(), tbl);
      if (al && !SQL_KEYWORDS.has(al.toUpperCase())) aliasMap.set(al.toLowerCase(), tbl);
    }

    if (dotMatch) {
      const prefix = dotMatch[1].toLowerCase();
      const partial = dotMatch[2].toLowerCase();
      const targetTable = aliasMap.get(prefix) || allTables.find((t) => t.name.toLowerCase() === prefix)?.name;
      const cols = targetTable ? st.schemaColumnsCache.get(targetTable) || [] : [];
      const items = cols
        .filter((c) => !partial || c.toLowerCase().startsWith(partial))
        .map((c) => ({ label: c, kind: "col", detail: targetTable }));
      return items.length
        ? { items: items.slice(0, 12), start: cursorPos - dotMatch[2].length, end: cursorPos }
        : null;
    }

    const partial = wordMatch[1].toLowerCase();
    if (partial.length < 1) return null;

    const items = [];
    const seen = new Set();
    const pushItem = (label, kind, detail = "") => {
      const k = `${kind}:${label.toLowerCase()}`;
      if (seen.has(k)) return;
      seen.add(k);
      items.push({ label, kind, detail });
    };

    // Prioritize tables, views, columns of known tables, then SQL keywords & functions
    for (const t of allTables) {
      if (t.name.toLowerCase().startsWith(partial)) pushItem(t.name, t.kind);
    }
    for (const [tblName, cols] of st.schemaColumnsCache.entries()) {
      for (const c of cols) {
        if (c.toLowerCase().startsWith(partial)) pushItem(c, "col", tblName);
      }
    }
    for (const kw of SQL_KEYWORD_LIST) {
      if (kw.toLowerCase().startsWith(partial)) pushItem(kw, "kw");
    }
    for (const fn of SQL_FUNCTION_LIST) {
      if (fn.toLowerCase().startsWith(partial)) pushItem(`${fn}()`, "fn");
    }

    return items.length
      ? { items: items.slice(0, 12), start: cursorPos - wordMatch[1].length, end: cursorPos }
      : null;
  }

  function renderSqliteSqlTab(root) {
    root.innerHTML = `
      <div class="data-sql-editor-layout">
        <div class="data-sql-toolbar">
          <div class="data-sql-tb-left">
            <button id="btnSqlRunAll" type="button" class="data-mini-btn primary" data-tip="Run all statements (⌘↵)">${st.sqlRunning ? "Running…" : "▶ Run All"}</button>
            <button id="btnSqlRunCur" type="button" class="data-mini-btn" data-tip="Run statement at cursor (⌘⇧↵)">Run Current</button>
            <button id="btnSqlFormat" type="button" class="data-mini-btn" data-tip="Format SQL">Format</button>
            <button id="btnSqlReadOnly" type="button" class="data-mini-btn ${st.sqlReadOnly ? "active" : ""}" data-tip="Block INSERT/UPDATE/DELETE/DROP statements">Read-Only</button>
          </div>
          <div class="data-sql-tb-right">
            <div id="sqlHistSelect" class="agy-select compact"></div>
            <button id="btnSqlClear" type="button" class="data-mini-btn">Clear</button>
          </div>
        </div>

        <div class="sql-editor-box">
          <div id="sqlGutter" class="sql-gutter" aria-hidden="true"></div>
          <div class="sql-code-stage">
            <pre id="sqlHighlight" class="sql-highlight" aria-hidden="true"></pre>
            <textarea id="sqlTextarea" class="sql-textarea" spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="SELECT * FROM users LIMIT 50;  (⌘↵ Run All · ⌘⇧↵ Run Current · Ctrl+Space Autocomplete)">${esc(st.sqlText)}</textarea>
            <div id="sqlAcPopup" class="sql-ac-popup hidden"></div>
          </div>
        </div>

        <div id="sqlResultsPane" class="sql-results-pane"></div>
      </div>
    `;

    const ta = root.querySelector("#sqlTextarea");
    const pre = root.querySelector("#sqlHighlight");
    const gutter = root.querySelector("#sqlGutter");
    const acPop = root.querySelector("#sqlAcPopup");

    const syncEditorVisuals = () => {
      pre.innerHTML = highlightSqlToHtml(ta.value);
      const lineCount = Math.max(1, ta.value.split("\n").length);
      let gHtml = "";
      for (let ln = 1; ln <= lineCount; ln++) {
        const isErr = st.sqlErrorLine === ln;
        gHtml += `<div class="sql-ln ${isErr ? "err" : ""}">${ln}</div>`;
      }
      gutter.innerHTML = gHtml;
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
      gutter.scrollTop = ta.scrollTop;
    };

    const closeAc = () => {
      st.acOpen = false;
      st.acItems = [];
      st.acRange = null;
      acPop.classList.add("hidden");
    };

    const renderAc = () => {
      if (!st.acOpen || !st.acItems.length) {
        acPop.classList.add("hidden");
        return;
      }
      acPop.classList.remove("hidden");
      acPop.innerHTML = st.acItems
        .map(
          (item, idx) => `
            <button type="button" class="sql-ac-item ${idx === st.acIndex ? "active" : ""}" data-acidx="${idx}">
              <span class="sql-ac-kind k-${esc(item.kind)}">${esc(item.kind)}</span>
              <span class="sql-ac-label mono">${esc(item.label)}</span>
              ${item.detail ? `<span class="sql-ac-det">${esc(item.detail)}</span>` : ""}
            </button>`
        )
        .join("");
      acPop.querySelectorAll(".sql-ac-item").forEach((b) => {
        b.addEventListener("mousedown", (e) => {
          e.preventDefault();
          applyAc(Number(b.dataset.acidx));
        });
      });
    };

    const applyAc = (idx) => {
      const item = st.acItems[idx];
      if (!item || !st.acRange) return;
      const before = ta.value.slice(0, st.acRange.start);
      const after = ta.value.slice(st.acRange.end);
      const insertText = item.label;
      ta.value = before + insertText + after;
      const newPos = before.length + (insertText.endsWith("()") ? insertText.length - 1 : insertText.length);
      ta.setSelectionRange(newPos, newPos);
      st.sqlText = ta.value;
      closeAc();
      syncEditorVisuals();
      ta.focus();
    };

    const triggerAc = () => {
      const res = buildAutocompleteCandidates(ta.value, ta.selectionStart || 0);
      if (!res) {
        closeAc();
        return;
      }
      st.acItems = res.items;
      st.acRange = { start: res.start, end: res.end };
      st.acIndex = 0;
      st.acOpen = true;
      renderAc();
    };

    ta.addEventListener("input", () => {
      st.sqlText = ta.value;
      st.sqlErrorLine = null;
      syncEditorVisuals();
      triggerAc();
    });
    ta.addEventListener("scroll", () => {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
      gutter.scrollTop = ta.scrollTop;
    });
    ta.addEventListener("blur", () => setTimeout(closeAc, 120));
    ta.addEventListener("keydown", (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key === "Enter") {
        e.preventDefault();
        closeAc();
        runSqlQuery({ currentOnly: e.shiftKey, cursorOffset: ta.selectionStart || 0 });
        return;
      }
      if (e.ctrlKey && e.code === "Space") {
        e.preventDefault();
        triggerAc();
        return;
      }
      if (st.acOpen) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          st.acIndex = (st.acIndex + 1) % st.acItems.length;
          renderAc();
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          st.acIndex = (st.acIndex - 1 + st.acItems.length) % st.acItems.length;
          renderAc();
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          applyAc(st.acIndex);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          closeAc();
          return;
        }
      }
      if (e.key === "Tab") {
        e.preventDefault();
        const s = ta.selectionStart;
        const end = ta.selectionEnd;
        ta.value = ta.value.slice(0, s) + "  " + ta.value.slice(end);
        ta.setSelectionRange(s + 2, s + 2);
        st.sqlText = ta.value;
        syncEditorVisuals();
      }
    });

    syncEditorVisuals();

    // History AGY Select
    const histMount = root.querySelector("#sqlHistSelect");
    if (histMount) {
      const histOpts = st.sqlHistory.length
        ? [
            { value: "", label: `History (${st.sqlHistory.length})`, shortLabel: "History" },
            ...st.sqlHistory.map((q, idx) => ({
              value: String(idx),
              label: q.replace(/\s+/g, " ").slice(0, 64),
              shortLabel: "History",
            })),
          ]
        : [{ value: "", label: "No query history", shortLabel: "History" }];
      sqlHistSelectCtrl = createAgySelect({
        mountEl: histMount,
        value: "",
        menuMaxWidth: 360,
        options: histOpts,
        onChange: (val) => {
          const q = st.sqlHistory[Number(val)];
          if (q) {
            st.sqlText = q;
            ta.value = q;
            syncEditorVisuals();
            ta.focus();
          }
        },
      });
    }

    root.querySelector("#btnSqlRunAll")?.addEventListener("click", () => runSqlQuery({ currentOnly: false }));
    root.querySelector("#btnSqlRunCur")?.addEventListener("click", () =>
      runSqlQuery({ currentOnly: true, cursorOffset: ta.selectionStart || 0 })
    );
    root.querySelector("#btnSqlFormat")?.addEventListener("click", () => {
      st.sqlText = formatSqlClient(ta.value);
      ta.value = st.sqlText;
      syncEditorVisuals();
    });
    root.querySelector("#btnSqlReadOnly")?.addEventListener("click", () => {
      st.sqlReadOnly = !st.sqlReadOnly;
      renderSqliteSqlTab(root);
    });
    root.querySelector("#btnSqlClear")?.addEventListener("click", () => {
      st.sqlText = "";
      st.sqlResults = null;
      st.sqlErrorLine = null;
      ta.value = "";
      syncEditorVisuals();
      renderSqliteSqlResults();
      ta.focus();
    });

    renderSqliteSqlResults();
  }

  function renderSqliteSqlResults() {
    const pane = ui.main.querySelector("#sqlResultsPane");
    if (!pane) return;

    if (st.sqlRunning) {
      pane.innerHTML = `<div class="data-empty-inline">Executing SQL…</div>`;
      return;
    }
    const res = st.sqlResults;
    if (!res) {
      pane.innerHTML = `<div class="data-empty-inline">Press <kbd>⌘↵</kbd> to run script or <kbd>⌘⇧↵</kbd> to run statement at cursor.</div>`;
      return;
    }

    const completed = res.completedResults || [];
    const tabsHtml =
      completed.length > 1 || (completed.length >= 1 && res.error)
        ? `<div class="sql-res-tabs">
            ${completed
              .map(
                (r, idx) =>
                  `<button type="button" class="sql-res-tab ${idx === st.sqlActiveResultIdx ? "active" : ""}" data-residx="${idx}">#${idx + 1} ${esc(r.type.toUpperCase())} (${r.columns?.length ? `${r.rowCount}r` : `${r.changes}Δ`})</button>`
              )
              .join("")}
            ${res.error ? `<span class="sql-res-tab err">#${(res.error.statementIndex ?? completed.length) + 1} ERR · L${res.error.line}</span>` : ""}
          </div>`
        : "";

    const errBanner = res.error
      ? `<div class="sql-err-banner"><strong>Error (Line ${res.error.line || 1}):</strong> ${esc(res.error.message)}</div>`
      : "";

    const active = completed[st.sqlActiveResultIdx];
    let bodyHtml = "";
    if (active) {
      if (active.columns && active.columns.length > 0) {
        bodyHtml = `
          <div class="sql-res-meta">
            <span>${active.rowCount} row${active.rowCount === 1 ? "" : "s"}${active.truncated ? " (capped at 1000)" : ""} · ${active.durationMs}ms</span>
            <div class="sql-res-acts">
              <button id="btnResCopyJson" type="button" class="data-mini-btn">Copy JSON</button>
              <button id="btnResCopyCsv" type="button" class="data-mini-btn">Copy CSV</button>
            </div>
          </div>
          <div class="data-grid-wrap sql-res-grid">
            <table class="data-table sql-grid">
              <thead><tr><th class="col-idx">#</th>${active.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
              <tbody>
                ${active.rows
                  .map((r, i) => `<tr><td class="col-idx mono muted">${i + 1}</td>${active.columns.map((c) => `<td class="mono">${renderCellPreviewHtml(r[c])}</td>`).join("")}</tr>`)
                  .join("")}
              </tbody>
            </table>
          </div>`;
      } else {
        bodyHtml = `<div class="sql-ok-banner">Statement executed (${esc(active.type.toUpperCase())}) · <strong>${active.changes}</strong> row${active.changes === 1 ? "" : "s"} affected${active.lastInsertRowid != null ? ` · lastInsertRowid: <code>${esc(String(active.lastInsertRowid))}</code>` : ""} · ${active.durationMs}ms</div>`;
      }
    }

    pane.innerHTML = tabsHtml + errBanner + bodyHtml;

    pane.querySelectorAll("[data-residx]").forEach((b) => {
      b.addEventListener("click", () => {
        st.sqlActiveResultIdx = Number(b.dataset.residx);
        renderSqliteSqlResults();
      });
    });
    pane.querySelector("#btnResCopyJson")?.addEventListener("click", () => {
      copyText(JSON.stringify(active.rows, null, 2), `Copied ${active.rows.length} rows as JSON`);
    });
    pane.querySelector("#btnResCopyCsv")?.addEventListener("click", () => {
      const escCsv = (v) => {
        if (v === null || v === undefined) return "";
        const s = typeof v === "object" && v.__sqliteType === "blob" ? v.hex : typeof v === "object" ? JSON.stringify(v) : String(v);
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const csv = [active.columns.map(escCsv).join(","), ...active.rows.map((r) => active.columns.map((c) => escCsv(r[c])).join(","))].join("\n");
      copyText(csv, `Copied ${active.rows.length} rows as CSV`);
    });
  }

  // ── AGY Minimal Modals (TypedValueEditor, SQLite Row Edit/Insert, Snapshot Import, Confirm)
  function closeModal() {
    st.modal = null;
    ui.modalBackdrop.classList.add("hidden");
    ui.modalBackdrop.innerHTML = "";
  }

  function showModal(html, onBind) {
    st.modal = true;
    ui.modalBackdrop.innerHTML = `<div class="data-modal" role="dialog" aria-modal="true">${html}</div>`;
    ui.modalBackdrop.classList.remove("hidden");
    const onBg = (e) => {
      if (e.target === ui.modalBackdrop) closeModal();
    };
    ui.modalBackdrop.onclick = onBg;
    onBind?.(ui.modalBackdrop.querySelector(".data-modal"));
  }

  function openConfirmModal({ title, message, confirmLabel = "Confirm", danger = false, extraHtml = "", onConfirm }) {
    showModal(
      `
        <div class="data-modal-head">
          <span class="data-modal-title">${esc(title)}</span>
          <button type="button" class="data-icon-btn modal-x">×</button>
        </div>
        <div class="data-modal-body">
          <p class="data-modal-msg">${esc(message)}</p>
          ${extraHtml}
        </div>
        <div class="data-modal-foot">
          <button type="button" class="data-mini-btn modal-cancel">Cancel</button>
          <button type="button" class="data-mini-btn ${danger ? "danger" : "primary"} modal-ok">${esc(confirmLabel)}</button>
        </div>
      `,
      (m) => {
        m.querySelector(".modal-x").onclick = closeModal;
        m.querySelector(".modal-cancel").onclick = closeModal;
        m.querySelector(".modal-ok").onclick = async () => {
          try {
            await onConfirm(m);
            closeModal();
          } catch (err) {
            showToast(err?.message || String(err), 3400);
          }
        };
      }
    );
  }

  function openStorageEditorModal(storage, existingEntry) {
    const supported = storage.capabilities?.supportedTypes?.length
      ? storage.capabilities.supportedTypes
      : ["string"];
    const isEdit = Boolean(existingEntry);
    let curType = existingEntry?.type && supported.includes(existingEntry.type) ? existingEntry.type : supported[0];
    let curVal = existingEntry ? existingEntry.value : curType === "boolean" ? false : curType === "number" ? 0 : curType === "buffer" ? [] : "";

    const renderForm = (modal) => {
      const keyVal = isEdit ? existingEntry.key : modal.querySelector("#edKeyInput")?.value ?? "";
      let editorHtml = "";
      if (curType === "boolean") {
        editorHtml = `
          <div class="data-bool-seg">
            <button type="button" class="data-bool-opt ${curVal ? "active" : ""}" data-bval="true">true</button>
            <button type="button" class="data-bool-opt ${!curVal ? "active" : ""}" data-bval="false">false</button>
          </div>`;
      } else if (curType === "number") {
        editorHtml = `<input id="edValInput" type="number" step="any" class="data-text-input mono" value="${esc(String(curVal ?? 0))}" />`;
      } else if (curType === "buffer") {
        const hex = (Array.isArray(curVal) ? curVal : []).map((b) => Number(b).toString(16).padStart(2, "0")).join(" ");
        editorHtml = `
          <textarea id="edValInput" class="data-textarea mono" rows="6" placeholder="Hex bytes e.g. 48 65 6c 6c 6f">${esc(hex)}</textarea>
          <div id="edHexHint" class="data-field-hint">${(Array.isArray(curVal) ? curVal.length : 0)} bytes</div>`;
      } else {
        editorHtml = `
          <div class="data-field-head">
            <label class="data-field-label">Value (String / JSON)</label>
            <button id="btnEdFormatJson" type="button" class="data-mini-btn">Format JSON</button>
          </div>
          <textarea id="edValInput" class="data-textarea mono" rows="8" placeholder="Enter string or JSON value…">${esc(String(curVal ?? ""))}</textarea>`;
      }

      modal.innerHTML = `
        <div class="data-modal-head">
          <span class="data-modal-title">${isEdit ? "Edit Entry" : "Add Entry"} · ${esc(storage.name)}</span>
          <button type="button" class="data-icon-btn modal-x">×</button>
        </div>
        <div class="data-modal-body">
          <div class="data-field">
            <label class="data-field-label">Key</label>
            <input id="edKeyInput" type="text" class="data-text-input mono" value="${esc(keyVal)}" ${isEdit ? "readonly" : ""} placeholder="e.g. user.theme" />
          </div>
          ${
            supported.length > 1
              ? `<div class="data-field">
                  <label class="data-field-label">Type</label>
                  <div class="data-mini-seg">${supported.map((t) => `<button type="button" class="data-mseg-btn ${t === curType ? "active" : ""}" data-edtype="${esc(t)}">${esc(t)}</button>`).join("")}</div>
                </div>`
              : ""
          }
          <div class="data-field">${editorHtml}</div>
        </div>
        <div class="data-modal-foot">
          <button type="button" class="data-mini-btn modal-cancel">Cancel</button>
          <button type="button" class="data-mini-btn primary modal-save">${isEdit ? "Save Changes" : "Add Entry"}</button>
        </div>
      `;

      modal.querySelector(".modal-x").onclick = closeModal;
      modal.querySelector(".modal-cancel").onclick = closeModal;

      modal.querySelectorAll("[data-edtype]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextType = btn.dataset.edtype;
          const inp = modal.querySelector("#edValInput");
          if (inp) {
            if (curType === "number") curVal = Number(inp.value);
            else if (curType === "buffer") {
              const p = parseHexInput(inp.value);
              if (p.ok) curVal = p.bytes;
            } else curVal = inp.value;
          }
          curVal = convertStorageEditorValue(curType, nextType, curVal);
          curType = nextType;
          renderForm(modal);
        });
      });

      modal.querySelectorAll(".data-bool-opt").forEach((b) => {
        b.addEventListener("click", () => {
          curVal = b.dataset.bval === "true";
          renderForm(modal);
        });
      });

      modal.querySelector("#btnEdFormatJson")?.addEventListener("click", () => {
        const ta = modal.querySelector("#edValInput");
        try {
          ta.value = JSON.stringify(JSON.parse(ta.value), null, 2);
        } catch (err) {
          showToast(`Not valid JSON: ${err.message}`, 2400);
        }
      });

      if (curType === "buffer") {
        modal.querySelector("#edValInput")?.addEventListener("input", (e) => {
          const p = parseHexInput(e.target.value);
          const hint = modal.querySelector("#edHexHint");
          if (hint) {
            hint.textContent = p.ok ? `${p.bytes.length} bytes` : p.error;
            hint.classList.toggle("err", !p.ok);
          }
        });
      }

      modal.querySelector(".modal-save").onclick = async () => {
        const finalKey = isEdit ? existingEntry.key : (modal.querySelector("#edKeyInput")?.value || "").trim();
        if (!finalKey) { showToast("Key is required", 2200); return; }

        let finalVal = curVal;
        const inp = modal.querySelector("#edValInput");
        if (curType === "number") {
          finalVal = Number(inp.value);
          if (!Number.isFinite(finalVal)) { showToast("Enter a valid number", 2200); return; }
        } else if (curType === "buffer") {
          const p = parseHexInput(inp.value);
          if (!p.ok) { showToast(p.error, 2600); return; }
          finalVal = p.bytes;
        } else if (curType === "string") {
          finalVal = inp.value;
        }

        try {
          const res = await callData("storage_set", {
            packageName: st.activePackage,
            storageId: storage.id,
            key: finalKey,
            type: curType,
            value: finalVal,
          });
          if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
          closeModal();
          showToast(isEdit ? `Updated "${finalKey}"` : `Added "${finalKey}"`);
          await loadStorageList({ forceRefresh: true });
          await selectStorageEntry(finalKey);
        } catch (err) {
          showToast(`Save failed: ${err?.message || err}`, 3200);
        }
      };
    };

    showModal("", (m) => renderForm(m));
  }

  function openSnapshotImportModal(storage) {
    let mode = "merge";
    showModal(
      `
        <div class="data-modal-head">
          <span class="data-modal-title">Import Rozenite Snapshot V1 · ${esc(storage.name)}</span>
          <button type="button" class="data-icon-btn modal-x">×</button>
        </div>
        <div class="data-modal-body">
          <div class="data-field-head">
            <label class="data-field-label">Snapshot JSON</label>
            <label class="data-mini-btn file-pick-lbl">Load .json<input id="snapFileInput" type="file" accept=".json,application/json" hidden /></label>
          </div>
          <textarea id="snapJsonInput" class="data-textarea mono" rows="9" placeholder='{"version":1,"plugin":"@rozenite/storage-plugin","entries":[...]}'></textarea>
          <div class="data-field" style="margin-top:8px">
            <label class="data-field-label">Import Mode</label>
            <div class="data-mini-seg">
              <button type="button" class="data-mseg-btn active" data-imode="merge">Merge (keep existing)</button>
              <button type="button" class="data-mseg-btn" data-imode="replace">Replace All</button>
            </div>
          </div>
        </div>
        <div class="data-modal-foot">
          <button type="button" class="data-mini-btn modal-cancel">Cancel</button>
          <button type="button" class="data-mini-btn primary modal-import">Import Snapshot</button>
        </div>
      `,
      (m) => {
        m.querySelector(".modal-x").onclick = closeModal;
        m.querySelector(".modal-cancel").onclick = closeModal;
        m.querySelectorAll("[data-imode]").forEach((b) => {
          b.addEventListener("click", () => {
            mode = b.dataset.imode;
            m.querySelectorAll("[data-imode]").forEach((x) => x.classList.toggle("active", x === b));
          });
        });
        m.querySelector("#snapFileInput")?.addEventListener("change", async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          m.querySelector("#snapJsonInput").value = await f.text();
        });
        m.querySelector(".modal-import").onclick = async () => {
          const raw = m.querySelector("#snapJsonInput").value.trim();
          if (!raw) { showToast("Paste or choose a snapshot JSON file", 2400); return; }
          try {
            const parsed = JSON.parse(raw);
            const res = await callData("storage_import_snapshot", {
              packageName: st.activePackage,
              storageId: storage.id,
              snapshot: parsed,
              mode,
            });
            if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
            closeModal();
            showToast(`Imported ${res.importedCount} entries (${mode})`);
            await loadStorageList({ forceRefresh: true });
          } catch (err) {
            showToast(`Import failed: ${err?.message || err}`, 3600);
          }
        };
      }
    );
  }

  function extractRowKey(row, rowIdentity) {
    if (!rowIdentity || rowIdentity.mode === "readonly") return null;
    if (rowIdentity.mode === "rowid") {
      return { [HIDDEN_ROWID_COLUMN]: row[HIDDEN_ROWID_COLUMN] };
    }
    const key = {};
    for (const c of rowIdentity.columns || []) key[c] = row[c];
    return key;
  }

  function openSqliteRowModal(row, bd) {
    const cols = bd?.columns || [];
    const canMutate = bd?.rowIdentity && bd.rowIdentity.mode !== "readonly";
    const rowKey = extractRowKey(row, bd?.rowIdentity);
    const cleanRow = {};
    for (const c of cols) cleanRow[c.name] = row[c.name];

    const fieldsHtml = cols
      .map((c) => {
        const val = row[c.name];
        const isNull = val === null || val === undefined;
        const isBlob = typeof val === "object" && val?.__sqliteType === "blob";
        const displayVal = isNull ? "" : isBlob ? val.hex : String(val);
        const editable = canMutate && c.editable;
        return `
          <div class="data-row-field" data-colname="${esc(c.name)}">
            <div class="data-field-head">
              <label class="data-field-label mono">${c.pk ? `<span class="pk-dot">PK</span> ` : ""}${esc(c.name)} <span class="muted">${esc(c.type || "")}</span></label>
              ${editable ? `<label class="data-null-chk"><input type="checkbox" class="fld-null" ${isNull ? "checked" : ""} /> NULL</label>` : ""}
            </div>
            ${
              displayVal.length > 90 || displayVal.includes("\n")
                ? `<textarea class="data-textarea mono fld-val" rows="3" ${editable ? "" : "readonly"} ${isNull ? "disabled" : ""} data-kind="${isBlob ? "blob" : "auto"}">${esc(displayVal)}</textarea>`
                : `<input type="text" class="data-text-input mono fld-val" value="${esc(displayVal)}" ${editable ? "" : "readonly"} ${isNull ? "disabled" : ""} data-kind="${isBlob ? "blob" : "auto"}" />`
            }
          </div>`;
      })
      .join("");

    showModal(
      `
        <div class="data-modal-head">
          <span class="data-modal-title">${canMutate ? "Inspect / Edit Row" : "Inspect Row"} · ${esc(st.selectedEntity?.name)}</span>
          <button type="button" class="data-icon-btn modal-x">×</button>
        </div>
        <div class="data-modal-body data-modal-scroll">${fieldsHtml}</div>
        <div class="data-modal-foot space-between">
          <div class="data-modal-foot-left">
            <button type="button" class="data-mini-btn modal-copy-json">Copy JSON</button>
            ${canMutate ? `<button type="button" class="data-mini-btn danger modal-del-row">Delete Row</button>` : ""}
          </div>
          <div class="data-modal-foot-right">
            <button type="button" class="data-mini-btn modal-cancel">Close</button>
            ${canMutate ? `<button type="button" class="data-mini-btn primary modal-save-row">Save Row</button>` : ""}
          </div>
        </div>
      `,
      (m) => {
        m.querySelector(".modal-x").onclick = closeModal;
        m.querySelector(".modal-cancel").onclick = closeModal;
        m.querySelector(".modal-copy-json").onclick = () => copyText(JSON.stringify(cleanRow, null, 2), "Copied row JSON");

        m.querySelectorAll(".fld-null").forEach((chk) => {
          chk.addEventListener("change", () => {
            const inp = chk.closest(".data-row-field").querySelector(".fld-val");
            if (inp) inp.disabled = chk.checked;
          });
        });

        m.querySelector(".modal-del-row")?.addEventListener("click", async () => {
          try {
            const res = await callData("sqlite_delete_row", {
              packageName: st.activePackage,
              databaseId: st.selectedDbId,
              schema: st.selectedEntity.schema || "main",
              entity: st.selectedEntity.name,
              rowKey,
            });
            if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
            closeModal();
            showToast("Deleted row");
            await loadDbInspect(st.selectedDbId, { silent: true, forceRefresh: true });
          } catch (err) {
            showToast(`Delete failed: ${err?.message || err}`, 3400);
          }
        });

        m.querySelector(".modal-save-row")?.addEventListener("click", async () => {
          const changes = [];
          m.querySelectorAll(".data-row-field").forEach((f) => {
            const colName = f.dataset.colname;
            const colMeta = cols.find((c) => c.name === colName);
            if (!colMeta?.editable) return;
            const nullChk = f.querySelector(".fld-null");
            const inp = f.querySelector(".fld-val");
            const orig = row[colName];
            if (nullChk?.checked) {
              if (orig !== null && orig !== undefined) changes.push({ column: colName, value: null, kind: "null" });
              return;
            }
            const nextRaw = inp.value;
            const origStr = orig === null || orig === undefined ? "" : typeof orig === "object" && orig.__sqliteType === "blob" ? orig.hex : String(orig);
            if (orig === null || orig === undefined || nextRaw !== origStr) {
              const colTypeUpper = String(colMeta.type || "").toUpperCase();
              const isNumType = /INT|REAL|FLOA|DOUB|NUM/.test(colTypeUpper) && nextRaw.trim() !== "" && Number.isFinite(Number(nextRaw));
              const kind = inp.dataset.kind === "blob" ? "blob" : isNumType ? "number" : "text";
              changes.push({ column: colName, value: nextRaw, kind });
            }
          });
          if (!changes.length) {
            closeModal();
            return;
          }
          try {
            const res = await callData("sqlite_update_row", {
              packageName: st.activePackage,
              databaseId: st.selectedDbId,
              schema: st.selectedEntity.schema || "main",
              entity: st.selectedEntity.name,
              rowKey,
              changes,
            });
            if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
            closeModal();
            showToast(`Updated ${changes.length} column${changes.length === 1 ? "" : "s"}`);
            await loadBrowseEntity({ forceRefresh: true });
          } catch (err) {
            showToast(`Update failed: ${err?.message || err}`, 3400);
          }
        });
      }
    );
  }

  function openSqliteInsertModal(bd) {
    const cols = (bd?.columns || []).filter((c) => c.editable);
    const fieldsHtml = cols
      .map(
        (c) => `
          <div class="data-row-field" data-colname="${esc(c.name)}">
            <div class="data-field-head">
              <label class="data-field-label mono">${c.pk ? `<span class="pk-dot">PK</span> ` : ""}${esc(c.name)} <span class="muted">${esc(c.type || "")}</span></label>
              <label class="data-null-chk"><input type="checkbox" class="fld-omit" ${c.pk || c.defaultValue != null || !c.notnull ? "checked" : ""} /> Default/NULL</label>
            </div>
            <input type="text" class="data-text-input mono fld-val" ${c.pk || c.defaultValue != null || !c.notnull ? "disabled" : ""} placeholder="${c.defaultValue != null ? `Default: ${esc(String(c.defaultValue))}` : "Enter value…"}" />
          </div>`
      )
      .join("");

    showModal(
      `
        <div class="data-modal-head">
          <span class="data-modal-title">Insert Row · ${esc(st.selectedEntity?.name)}</span>
          <button type="button" class="data-icon-btn modal-x">×</button>
        </div>
        <div class="data-modal-body data-modal-scroll">${fieldsHtml}</div>
        <div class="data-modal-foot">
          <button type="button" class="data-mini-btn modal-cancel">Cancel</button>
          <button type="button" class="data-mini-btn primary modal-insert">Insert Row</button>
        </div>
      `,
      (m) => {
        m.querySelector(".modal-x").onclick = closeModal;
        m.querySelector(".modal-cancel").onclick = closeModal;
        m.querySelectorAll(".fld-omit").forEach((chk) => {
          chk.addEventListener("change", () => {
            const inp = chk.closest(".data-row-field").querySelector(".fld-val");
            if (inp) {
              inp.disabled = chk.checked;
              if (!chk.checked) inp.focus();
            }
          });
        });
        m.querySelector(".modal-insert").onclick = async () => {
          const values = [];
          m.querySelectorAll(".data-row-field").forEach((f) => {
            if (f.querySelector(".fld-omit")?.checked) return;
            const colName = f.dataset.colname;
            const colMeta = cols.find((c) => c.name === colName);
            const raw = f.querySelector(".fld-val").value;
            const isNum = /INT|REAL|FLOA|DOUB|NUM/i.test(colMeta?.type || "") && raw.trim() !== "" && Number.isFinite(Number(raw));
            values.push({ column: colName, value: raw, kind: isNum ? "number" : "text" });
          });
          try {
            const res = await callData("sqlite_insert_row", {
              packageName: st.activePackage,
              databaseId: st.selectedDbId,
              schema: st.selectedEntity.schema || "main",
              entity: st.selectedEntity.name,
              values,
            });
            if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
            closeModal();
            showToast(`Inserted row${res.lastInsertRowid != null ? ` (#${res.lastInsertRowid})` : ""}`);
            await loadDbInspect(st.selectedDbId, { silent: true, forceRefresh: true });
          } catch (err) {
            showToast(`Insert failed: ${err?.message || err}`, 3400);
          }
        };
      }
    );
  }

  function openDropEntityModal(ent) {
    openConfirmModal({
      title: `Drop ${ent.type} "${ent.name}"?`,
      message: `This will permanently execute DROP ${ent.type.toUpperCase()} "${ent.name}".`,
      confirmLabel: `Drop ${ent.type}`,
      danger: true,
      extraHtml: `<label class="data-null-chk" style="margin-top:8px"><input id="chkDropFk" type="checkbox" /> Temporarily disable PRAGMA foreign_keys</label>`,
      onConfirm: async (m) => {
        const res = await callData("sqlite_drop_entity", {
          packageName: st.activePackage,
          databaseId: st.selectedDbId,
          schema: ent.schema || "main",
          entity: ent.name,
          disableForeignKeys: Boolean(m.querySelector("#chkDropFk")?.checked),
        });
        if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
        if (st.selectedEntity?.name === ent.name) st.selectedEntity = null;
        showToast(`Dropped ${ent.type} "${ent.name}"`);
        await loadDbInspect(st.selectedDbId, { forceRefresh: true });
      },
    });
  }

  function openDropAllModal() {
    const db = st.databases.find((d) => d.id === st.selectedDbId);
    openConfirmModal({
      title: `Drop ALL tables & views in "${db?.name || "DB"}"?`,
      message: `Views will be dropped first, then all non-system tables in schema "main".`,
      confirmLabel: "Drop All",
      danger: true,
      extraHtml: `<label class="data-null-chk" style="margin-top:8px"><input id="chkDropAllFk" type="checkbox" checked /> Temporarily disable PRAGMA foreign_keys</label>`,
      onConfirm: async (m) => {
        const res = await callData("sqlite_drop_all", {
          packageName: st.activePackage,
          databaseId: st.selectedDbId,
          schema: "main",
          disableForeignKeys: Boolean(m.querySelector("#chkDropAllFk")?.checked),
        });
        if (res?.requiresRestart) { st.needsRestart = true; syncRestartBtn(); }
        st.selectedEntity = null;
        st.browseData = null;
        showToast(`Dropped ${(res.droppedViews?.length || 0) + (res.droppedTables?.length || 0)} entities`);
        await loadDbInspect(st.selectedDbId, { forceRefresh: true });
      },
    });
  }

  // ── Public Controller API (matches createProfilerController pattern) ───────
  return {
    setOpen(isOpen) {
      const prev = st.open;
      st.open = Boolean(isOpen);
      if (st.open && !prev) {
        if (!st.activePackage || (!st.storages.length && !st.databases.length)) {
          refreshDiscovery({ forceRefresh: false });
        } else if (st.watching) {
          setWatching(true);
        }
      } else if (!st.open) {
        if (st.watchTimer) {
          clearInterval(st.watchTimer);
          st.watchTimer = null;
        }
      }
    },
    onDeviceChanged() {
      st.activePackage = null;
      st.databases = [];
      st.storages = [];
      st.selectedStorageId = null;
      st.selectedDbId = null;
      st.selectedEntity = null;
      st.storageList = null;
      st.dbInspect = null;
      st.browseData = null;
      st.needsRestart = false;
      syncRestartBtn();
      if (st.open) refreshDiscovery({ forceRefresh: true });
    },
    refresh() {
      refreshDiscovery({ forceRefresh: true });
    },
  };
}
