import { createRequire } from "node:module";
import fs from "node:fs/promises";
import path from "node:path";

const require = createRequire(import.meta.url);

export const HIDDEN_ROWID_COLUMN = "__sqlite-hidden-rowid__";
export const SQLITE_MAGIC_HEADER = Buffer.from("SQLite format 3\0", "utf8");
const DEFAULT_MAX_QUERY_ROWS = 1000;
const MAX_PREVIEW_BLOB_BYTES = 64 * 1024;

let _DatabaseSync = null;
function getDatabaseSync() {
  if (_DatabaseSync) return _DatabaseSync;
  try {
    const mod = require("node:sqlite");
    if (mod && typeof mod.DatabaseSync === "function") {
      _DatabaseSync = mod.DatabaseSync;
      return _DatabaseSync;
    }
  } catch (err) {
    throw new Error(
      `Built-in node:sqlite is unavailable in this Node.js runtime (${process.version}). Upgrade to Node.js 22.5+ (Node 24 recommended). Cause: ${err?.message || err}`
    );
  }
  throw new Error(`node:sqlite DatabaseSync unavailable in Node ${process.version}`);
}

export function isSqliteMagicBuffer(buf) {
  if (!buf || buf.length < SQLITE_MAGIC_HEADER.length) return false;
  return buf.subarray(0, SQLITE_MAGIC_HEADER.length).equals(SQLITE_MAGIC_HEADER);
}

export async function isSqliteFile(filePath) {
  let fh;
  try {
    fh = await fs.open(filePath, "r");
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return bytesRead === 16 && isSqliteMagicBuffer(buf);
  } catch {
    return false;
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

export function quoteSqlIdentifier(name) {
  return `"${String(name ?? "").replace(/"/g, '""')}"`;
}

export function escapeSqlString(val) {
  return `'${String(val ?? "").replace(/'/g, "''")}'`;
}

export function qualifyEntityName(schema, entity) {
  const s = String(schema || "main").trim() || "main";
  return `${quoteSqlIdentifier(s)}.${quoteSqlIdentifier(entity)}`;
}

// ============================================================================
// SQL Lexer, Splitter (with Trigger BEGIN..END support), Classifier & Formatter
// ============================================================================

export function stripLeadingCommentsAndWhitespace(sql) {
  const src = String(sql || "");
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "-" && src[i + 1] === "-") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    break;
  }
  return src.slice(i);
}

export function classifyStatementType(sql) {
  const clean = stripLeadingCommentsAndWhitespace(sql);
  const m = clean.match(/^([a-zA-Z]+)/);
  if (!m) return "other";
  const kw = m[1].toLowerCase();
  if (kw === "select" || kw === "values") return "select";
  if (kw === "with") return "with";
  if (kw === "insert" || kw === "replace") return "insert";
  if (kw === "update") return "update";
  if (kw === "delete") return "delete";
  if (kw === "pragma") return "pragma";
  if (kw === "create") return "create";
  if (kw === "alter") return "alter";
  if (kw === "drop") return "drop";
  if (kw === "explain") return "explain";
  if (kw === "begin" || kw === "commit" || kw === "end" || kw === "rollback" || kw === "savepoint" || kw === "release") {
    return "transaction";
  }
  return "other";
}

export function isReadOnlyStatement(sql) {
  const clean = stripLeadingCommentsAndWhitespace(sql);
  const type = classifyStatementType(clean);
  if (type === "select" || type === "explain") return true;
  if (type === "pragma") {
    // PRAGMA name = val or PRAGMA name(val) with mutating pragmas
    const body = clean.replace(/^pragma\s+/i, "");
    if (/=/.test(body)) return false;
    if (/^(wal_checkpoint|optimize|shrink_memory|incremental_vacuum|analysis_limit)/i.test(body)) return false;
    return true;
  }
  if (type === "with") {
    // CTE could end in INSERT/UPDATE/DELETE; inspect top-level keywords outside quotes/parens
    return !/\b(insert|update|delete|replace)\b/i.test(clean);
  }
  return false;
}

function countLineAt(src, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src[i] === "\n") line++;
  }
  return line;
}

/**
 * Splits a multi-statement SQLite script into statements, preserving strings,
 * quoted identifiers, comments, and CREATE TRIGGER ... BEGIN ... END blocks.
 */
export function splitSqlStatements(sql) {
  const src = String(sql || "");
  const n = src.length;
  const statements = [];

  let stmtStart = 0;
  let i = 0;
  let inTriggerBlock = false;
  let caseDepth = 0;
  let stmtTokens = [];

  const pushStatement = (endOffset) => {
    const raw = src.slice(stmtStart, endOffset);
    const trimmed = raw.trim();
    const meaningful = stripLeadingCommentsAndWhitespace(trimmed).trim();
    if (meaningful.length > 0) {
      // Find exact non-whitespace start for accurate line numbers
      let realStart = stmtStart;
      while (realStart < endOffset && /\s/.test(src[realStart])) realStart++;
      let realEnd = endOffset;
      while (realEnd > realStart && /\s/.test(src[realEnd - 1])) realEnd--;
      statements.push({
        index: statements.length,
        sql: trimmed,
        startOffset: realStart,
        endOffset: realEnd,
        startLine: countLineAt(src, realStart),
        endLine: countLineAt(src, Math.max(realStart, realEnd - 1)),
        type: classifyStatementType(trimmed),
      });
    }
    stmtStart = endOffset + 1;
    inTriggerBlock = false;
    caseDepth = 0;
    stmtTokens = [];
  };

  while (i < n) {
    const ch = src[i];

    // Single-line comment
    if (ch === "-" && src[i + 1] === "-") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    // Block comment
    if (ch === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    // Single-quoted string
    if (ch === "'") {
      i++;
      while (i < n) {
        if (src[i] === "'" && src[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (src[i] === "'") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Double-quoted identifier
    if (ch === '"') {
      i++;
      while (i < n) {
        if (src[i] === '"' && src[i + 1] === '"') {
          i += 2;
          continue;
        }
        if (src[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Backtick identifier
    if (ch === "`") {
      i++;
      while (i < n) {
        if (src[i] === "`" && src[i + 1] === "`") {
          i += 2;
          continue;
        }
        if (src[i] === "`") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Bracket identifier [...]
    if (ch === "[") {
      i++;
      while (i < n && src[i] !== "]") i++;
      if (i < n) i++;
      continue;
    }

    // Word tokens to detect CREATE [TEMP|TEMPORARY] TRIGGER ... BEGIN ... END
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[a-zA-Z0-9_]/.test(src[i])) i++;
      const word = src.slice(start, i).toLowerCase();
      if (stmtTokens.length < 6) stmtTokens.push(word);

      const isCreateTrigger =
        stmtTokens[0] === "create" &&
        (stmtTokens[1] === "trigger" ||
          ((stmtTokens[1] === "temp" || stmtTokens[1] === "temporary") && stmtTokens[2] === "trigger"));

      if (isCreateTrigger) {
        if (word === "begin" && !inTriggerBlock) {
          inTriggerBlock = true;
          caseDepth = 0;
        } else if (inTriggerBlock) {
          if (word === "case") {
            caseDepth++;
          } else if (word === "end") {
            if (caseDepth > 0) {
              caseDepth--;
            } else {
              inTriggerBlock = false;
            }
          }
        }
      }
      continue;
    }

    if (ch === ";" && !inTriggerBlock) {
      pushStatement(i);
      i++;
      continue;
    }

    i++;
  }

  if (stmtStart < n) {
    pushStatement(n);
  }

  return statements;
}

export function normalizeSingleStatementSql(sql) {
  const stmts = splitSqlStatements(sql);
  if (stmts.length === 0) throw new Error("SQL statement is empty.");
  if (stmts.length > 1) throw new Error(`Expected a single SQL statement, got ${stmts.length}.`);
  return stmts[0].sql.replace(/;\s*$/, "").trim();
}

export function getStatementAtCursor(sql, cursorOffset = 0) {
  const stmts = splitSqlStatements(sql);
  if (stmts.length === 0) return null;
  const pos = Math.max(0, Number(cursorOffset) || 0);
  // Exact match inside statement range (inclusive of endOffset + trailing semicolon)
  for (const s of stmts) {
    if (pos >= s.startOffset && pos <= s.endOffset + 1) {
      return s;
    }
  }
  // Nearest preceding statement
  let prev = null;
  for (const s of stmts) {
    if (s.endOffset < pos) prev = s;
  }
  return prev || stmts[0];
}

/**
 * Lightweight SQLite formatter that preserves quoted literals and comments.
 */
export function formatSql(sql) {
  const stmts = splitSqlStatements(sql);
  if (stmts.length === 0) return String(sql || "").trim();

  const CLAUSE_NEWLINE = new Set([
    "SELECT",
    "FROM",
    "WHERE",
    "GROUP",
    "HAVING",
    "ORDER",
    "LIMIT",
    "OFFSET",
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "VALUES",
    "SET",
    "LEFT",
    "RIGHT",
    "INNER",
    "OUTER",
    "CROSS",
    "JOIN",
    "ON",
    "RETURNING",
  ]);
  const MULTI_WORD_KEEP = new Set(["GROUP BY", "ORDER BY", "LEFT JOIN", "LEFT OUTER JOIN", "INNER JOIN", "CROSS JOIN", "UNION ALL", "INSERT INTO", "DELETE FROM"]);

  const formatOne = (raw) => {
    const tokens = [];
    let i = 0;
    const n = raw.length;
    while (i < n) {
      const ch = raw[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (ch === "-" && raw[i + 1] === "-") {
        const s = i;
        while (i < n && raw[i] !== "\n") i++;
        tokens.push({ kind: "comment", text: raw.slice(s, i) });
        continue;
      }
      if (ch === "/" && raw[i + 1] === "*") {
        const s = i;
        i += 2;
        while (i < n && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
        i = Math.min(n, i + 2);
        tokens.push({ kind: "comment", text: raw.slice(s, i) });
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        const q = ch;
        const s = i++;
        while (i < n) {
          if (raw[i] === q && raw[i + 1] === q) {
            i += 2;
            continue;
          }
          if (raw[i] === q) {
            i++;
            break;
          }
          i++;
        }
        tokens.push({ kind: "quoted", text: raw.slice(s, i) });
        continue;
      }
      if (/[a-zA-Z_]/.test(ch)) {
        const s = i++;
        while (i < n && /[a-zA-Z0-9_]/.test(raw[i])) i++;
        tokens.push({ kind: "word", text: raw.slice(s, i) });
        continue;
      }
      if (/[0-9]/.test(ch)) {
        const s = i++;
        while (i < n && /[0-9.xXa-fA-F]/.test(raw[i])) i++;
        tokens.push({ kind: "num", text: raw.slice(s, i) });
        continue;
      }
      if ("(),.".includes(ch)) {
        tokens.push({ kind: "punct", text: ch });
        i++;
        continue;
      }
      // Operators (2-char or 1-char)
      const two = raw.slice(i, i + 2);
      if (["!=", "<>", "<=", ">=", "||", "=="].includes(two)) {
        tokens.push({ kind: "op", text: two });
        i += 2;
        continue;
      }
      tokens.push({ kind: "op", text: ch });
      i++;
    }

    const lines = [];
    let line = "";
    let depth = 0;

    const flush = () => {
      if (line.trim()) lines.push(line.trimEnd());
      line = "";
    };

    for (let idx = 0; idx < tokens.length; idx++) {
      const tok = tokens[idx];
      const upper = tok.kind === "word" ? tok.text.toUpperCase() : "";
      const prev = tokens[idx - 1];
      const next = tokens[idx + 1];

      if (tok.kind === "comment") {
        if (line.trim()) flush();
        lines.push("  ".repeat(depth) + tok.text);
        continue;
      }

      if (tok.text === "(") {
        const noSpaceBefore = prev && prev.kind === "word" && !CLAUSE_NEWLINE.has(prev.text.toUpperCase()) && !["AND", "OR", "IN", "AS", "ON", "VALUES", "SET"].includes(prev.text.toUpperCase());
        line += (line && !noSpaceBefore && !line.endsWith("(") ? " " : "") + "(";
        depth++;
        continue;
      }
      if (tok.text === ")") {
        depth = Math.max(0, depth - 1);
        line += ")";
        continue;
      }
      if (tok.text === ",") {
        line += ",";
        if (depth === 0) {
          flush();
          line = "  ";
        }
        continue;
      }
      if (tok.text === ".") {
        line += ".";
        continue;
      }

      if (depth === 0 && tok.kind === "word") {
        const prevUpper = prev?.kind === "word" ? prev.text.toUpperCase() : "";
        const twoUpper = `${prevUpper} ${upper}`;
        if (
          CLAUSE_NEWLINE.has(upper) &&
          !MULTI_WORD_KEEP.has(twoUpper) &&
          !(upper === "JOIN" && ["LEFT", "RIGHT", "INNER", "OUTER", "CROSS"].includes(prevUpper)) &&
          !(upper === "OUTER" && ["LEFT", "RIGHT"].includes(prevUpper))
        ) {
          if (line.trim()) flush();
          const indent = upper === "ON" ? "  " : "";
          line = indent + upper;
          continue;
        }
        if (upper === "AND" || upper === "OR") {
          if (line.trim()) flush();
          line = `  ${upper}`;
          continue;
        }
      }

      const display = tok.kind === "word" && SQL_KEYWORDS_UPPER.has(upper) ? upper : tok.text;
      const needsSpace =
        line.length > 0 &&
        !line.endsWith(" ") &&
        !line.endsWith("(") &&
        !line.endsWith(".") &&
        !(next === undefined && tok.text === ";");
      line += (needsSpace ? " " : "") + display;
    }
    flush();
    return lines.join("\n").trim();
  };

  return stmts.map((s) => formatOne(s.sql.replace(/;\s*$/, ""))).join(";\n\n") + (stmts.length > 1 ? ";" : "");
}

const SQL_KEYWORDS_UPPER = new Set([
  "SELECT", "DISTINCT", "ALL", "FROM", "WHERE", "AS", "AND", "OR", "NOT", "IN", "IS", "NULL",
  "LIKE", "GLOB", "BETWEEN", "EXISTS", "CASE", "WHEN", "THEN", "ELSE", "END", "CAST",
  "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "CROSS", "NATURAL", "ON", "USING",
  "GROUP", "BY", "HAVING", "ORDER", "ASC", "DESC", "LIMIT", "OFFSET",
  "UNION", "INTERSECT", "EXCEPT",
  "INSERT", "INTO", "VALUES", "DEFAULT", "REPLACE", "UPDATE", "SET", "DELETE", "RETURNING",
  "CREATE", "TABLE", "VIEW", "INDEX", "TRIGGER", "TEMP", "TEMPORARY", "IF", "UNIQUE",
  "PRIMARY", "KEY", "AUTOINCREMENT", "FOREIGN", "REFERENCES", "CHECK", "CONSTRAINT",
  "ALTER", "ADD", "COLUMN", "RENAME", "TO", "DROP", "PRAGMA", "EXPLAIN", "QUERY", "PLAN",
  "WITH", "RECURSIVE", "BEGIN", "COMMIT", "ROLLBACK", "TRANSACTION", "VACUUM", "ANALYZE",
  "COUNT", "SUM", "AVG", "MIN", "MAX", "COALESCE", "IFNULL", "NULLIF", "TYPEOF", "LENGTH",
  "LOWER", "UPPER", "SUBSTR", "TRIM", "JSON", "JSON_EXTRACT", "DATETIME", "STRFTIME",
]);

// ============================================================================
// Cell Value Serialization & Coercion
// ============================================================================

export function serializeCellValue(value, { fullBlob = false } = {}) {
  if (value === null || value === undefined) return null;
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    const previewBytes = buf.subarray(0, 16);
    const previewHex = Array.from(previewBytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
    const truncated = !fullBlob && buf.length > MAX_PREVIEW_BLOB_BYTES;
    const outBuf = truncated ? buf.subarray(0, MAX_PREVIEW_BLOB_BYTES) : buf;
    return {
      __sqliteType: "blob",
      byteLength: buf.length,
      preview: `BLOB (${buf.length} B)${buf.length > 0 ? ` · ${previewHex}${buf.length > 16 ? " …" : ""}` : ""}`,
      hex: Array.from(outBuf, (b) => b.toString(16).padStart(2, "0")).join(" "),
      base64: outBuf.toString("base64"),
      truncated,
    };
  }
  if (typeof value === "bigint") {
    const asNum = Number(value);
    return Number.isSafeInteger(asNum) ? asNum : value.toString();
  }
  return value;
}

export function coerceCellInput(value, kind = "auto") {
  if (kind === "null" || value === null || value === undefined) return null;
  if (typeof value === "object" && value.__sqliteType === "blob") {
    if (typeof value.base64 === "string") return Buffer.from(value.base64, "base64");
    if (typeof value.hex === "string") return parseHexToBuffer(value.hex);
  }
  if (kind === "blob") {
    if (value instanceof Uint8Array || Buffer.isBuffer(value)) return Buffer.from(value);
    const s = String(value).trim();
    if (s.startsWith("base64:")) return Buffer.from(s.slice(7), "base64");
    return parseHexToBuffer(s);
  }
  if (kind === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`Invalid numeric value: "${value}"`);
    return n;
  }
  if (kind === "boolean") {
    if (typeof value === "boolean") return value ? 1 : 0;
    const s = String(value).trim().toLowerCase();
    if (s === "true" || s === "1" || s === "yes") return 1;
    if (s === "false" || s === "0" || s === "no") return 0;
    throw new Error(`Invalid boolean value: "${value}"`);
  }
  if (kind === "json") {
    const s = typeof value === "string" ? value : JSON.stringify(value);
    JSON.parse(s); // validate JSON syntax
    return s;
  }
  if (kind === "text") {
    return String(value);
  }
  // auto
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number" || typeof value === "string") return value;
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) return Buffer.from(value);
  return JSON.stringify(value);
}

export function parseHexToBuffer(hexStr) {
  const clean = String(hexStr || "")
    .replace(/^0x/i, "")
    .replace(/[\s,:-]+/g, "");
  if (clean.length === 0) return Buffer.alloc(0);
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error("Invalid hex byte sequence (must contain even number of 0-9 / A-F characters).");
  }
  return Buffer.from(clean, "hex");
}

// ============================================================================
// Database Operations (via Node built-in node:sqlite DatabaseSync)
// ============================================================================

function openDb(dbPath, { readOnly = true } = {}) {
  const DatabaseSync = getDatabaseSync();
  const db = new DatabaseSync(dbPath, { readOnly, timeout: 3000 });
  return db;
}

function withDb(dbPath, opts, fn) {
  const db = openDb(dbPath, opts);
  try {
    return fn(db);
  } finally {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
  }
}

function getSchemaTableName(schema) {
  return schema === "temp" ? "sqlite_temp_master" : `${quoteSqlIdentifier(schema)}.sqlite_master`;
}

function readSinglePragma(db, pragmaSql, fallback = null) {
  try {
    const row = db.prepare(pragmaSql).get();
    if (!row) return fallback;
    const vals = Object.values(row);
    return vals.length > 0 ? vals[0] : fallback;
  } catch {
    return fallback;
  }
}

function extractColumnNames(stmt, rows) {
  try {
    if (typeof stmt.columns === "function") {
      const cols = stmt.columns();
      if (Array.isArray(cols) && cols.length > 0) {
        return cols.map((c) => c.name);
      }
    }
  } catch {
    // fallback to row keys
  }
  if (Array.isArray(rows) && rows.length > 0 && rows[0] && typeof rows[0] === "object") {
    return Object.keys(rows[0]);
  }
  return [];
}

/**
 * Inspect database schemas, tables, views, pragmas, and row counts.
 */
export function inspectDatabase(dbPath, { includeRowCounts = true } = {}) {
  return withDb(dbPath, { readOnly: true }, (db) => {
    const dbList = db.prepare("PRAGMA database_list").all();
    const pageSize = Number(readSinglePragma(db, "PRAGMA page_size", 4096)) || 4096;
    const pageCount = Number(readSinglePragma(db, "PRAGMA page_count", 0)) || 0;
    const journalMode = String(readSinglePragma(db, "PRAGMA journal_mode", "delete") || "delete");
    const foreignKeys = Boolean(Number(readSinglePragma(db, "PRAGMA foreign_keys", 0)));
    const userVersion = Number(readSinglePragma(db, "PRAGMA user_version", 0)) || 0;
    const encoding = String(readSinglePragma(db, "PRAGMA encoding", "UTF-8") || "UTF-8");

    const schemas = [];
    for (const d of dbList) {
      const schemaName = String(d.name || "main");
      const master = getSchemaTableName(schemaName);
      let items = [];
      try {
        items = db
          .prepare(
            `SELECT type, name, tbl_name, sql FROM ${master}
             WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
             ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name COLLATE NOCASE ASC`
          )
          .all();
      } catch {
        items = [];
      }

      const tables = [];
      const views = [];
      for (const item of items) {
        const entityName = String(item.name);
        const type = item.type === "view" ? "view" : "table";
        const ddl = String(item.sql || "");
        const isWithoutRowid = /\bWITHOUT\s+ROWID\b/i.test(ddl);
        let rowCount = null;
        if (includeRowCounts) {
          try {
            const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${qualifyEntityName(schemaName, entityName)}`).get();
            rowCount = Number(cntRow?.cnt ?? 0);
          } catch {
            rowCount = null;
          }
        }
        const entry = {
          schema: schemaName,
          name: entityName,
          type,
          rowCount,
          isWithoutRowid,
          sql: ddl,
        };
        if (type === "table") tables.push(entry);
        else views.push(entry);
      }

      schemas.push({
        name: schemaName,
        file: d.file || "",
        tables,
        views,
      });
    }

    return {
      schemas,
      meta: {
        pageSize,
        pageCount,
        estimatedSizeBytes: pageSize * pageCount,
        journalMode,
        foreignKeys,
        userVersion,
        encoding,
      },
    };
  });
}

function getEntityStructureFromDb(db, schema, entity) {
  const schemaName = String(schema || "main").trim() || "main";
  const master = getSchemaTableName(schemaName);
  const metaRow = db
    .prepare(`SELECT type, name, sql FROM ${master} WHERE name = ? AND type IN ('table', 'view')`)
    .get(entity);
  if (!metaRow) {
    throw new Error(`Entity "${schemaName}.${entity}" not found.`);
  }

  const entityType = metaRow.type === "view" ? "view" : "table";
  const ddl = String(metaRow.sql || "");
  const isWithoutRowid = /\bWITHOUT\s+ROWID\b/i.test(ddl);

  let rawCols = [];
  try {
    rawCols = db.prepare(`PRAGMA ${quoteSqlIdentifier(schemaName)}.table_xinfo(${quoteSqlIdentifier(entity)})`).all();
  } catch {
    rawCols = db.prepare(`PRAGMA ${quoteSqlIdentifier(schemaName)}.table_info(${quoteSqlIdentifier(entity)})`).all();
  }

  const columns = rawCols.map((c) => {
    const hidden = Number(c.hidden || 0); // 0=normal, 1=hidden(virtual), 2=generated virtual, 3=generated stored
    const pk = Number(c.pk || 0);
    return {
      cid: Number(c.cid),
      name: String(c.name),
      type: String(c.type || ""),
      notnull: Boolean(c.notnull),
      defaultValue: c.dflt_value ?? null,
      pk,
      hidden,
      generated: hidden === 2 || hidden === 3,
      editable: entityType === "table" && hidden === 0,
    };
  });

  const pkColumns = columns
    .filter((c) => c.pk > 0)
    .sort((a, b) => a.pk - b.pk)
    .map((c) => c.name);

  let foreignKeys = [];
  if (entityType === "table") {
    try {
      const fks = db
        .prepare(`PRAGMA ${quoteSqlIdentifier(schemaName)}.foreign_key_list(${quoteSqlIdentifier(entity)})`)
        .all();
      foreignKeys = fks.map((fk) => ({
        id: Number(fk.id),
        seq: Number(fk.seq),
        table: String(fk.table),
        from: String(fk.from),
        to: fk.to ? String(fk.to) : null,
        onUpdate: String(fk.on_update || "NO ACTION"),
        onDelete: String(fk.on_delete || "NO ACTION"),
        match: String(fk.match || "NONE"),
      }));
    } catch {
      foreignKeys = [];
    }
  }

  let indexes = [];
  if (entityType === "table") {
    try {
      const idxList = db
        .prepare(`PRAGMA ${quoteSqlIdentifier(schemaName)}.index_list(${quoteSqlIdentifier(entity)})`)
        .all();
      indexes = idxList.map((idx) => {
        const idxName = String(idx.name);
        let idxCols = [];
        try {
          idxCols = db
            .prepare(`PRAGMA ${quoteSqlIdentifier(schemaName)}.index_info(${quoteSqlIdentifier(idxName)})`)
            .all()
            .sort((a, b) => Number(a.seqno) - Number(b.seqno))
            .map((ic) => (ic.name != null ? String(ic.name) : "<expr>"));
        } catch {
          idxCols = [];
        }
        return {
          name: idxName,
          unique: Boolean(idx.unique),
          origin: String(idx.origin || "c"),
          partial: Boolean(idx.partial),
          columns: idxCols,
        };
      });
    } catch {
      indexes = [];
    }
  }

  let triggers = [];
  try {
    triggers = db
      .prepare(`SELECT name, sql FROM ${master} WHERE type = 'trigger' AND tbl_name = ? ORDER BY name ASC`)
      .all(entity)
      .map((t) => ({ name: String(t.name), sql: String(t.sql || "") }));
  } catch {
    triggers = [];
  }

  // Determine row identity strategy for safe inline UPDATE / DELETE (Rozenite parity)
  let rowIdentity;
  if (entityType === "view") {
    rowIdentity = { mode: "readonly", reason: "Views are read-only" };
  } else if (pkColumns.length > 0) {
    rowIdentity = { mode: "primary_key", columns: pkColumns };
  } else if (!isWithoutRowid) {
    const colSet = new Set(columns.map((c) => c.name.toLowerCase()));
    const rowidAlias = !colSet.has("rowid") ? "rowid" : !colSet.has("_rowid_") ? "_rowid_" : !colSet.has("oid") ? "oid" : null;
    if (rowidAlias) {
      rowIdentity = { mode: "rowid", rowidColumn: rowidAlias, hiddenAlias: HIDDEN_ROWID_COLUMN };
    } else {
      rowIdentity = { mode: "readonly", reason: "Table shadows rowid, _rowid_, and oid without a primary key" };
    }
  } else {
    rowIdentity = { mode: "readonly", reason: "WITHOUT ROWID table without a primary key" };
  }

  return {
    schema: schemaName,
    name: entity,
    type: entityType,
    sql: ddl,
    isWithoutRowid,
    columns,
    primaryKeyColumns: pkColumns,
    foreignKeys,
    indexes,
    triggers,
    rowIdentity,
  };
}

export function inspectEntityStructure(dbPath, schema = "main", entity) {
  return withDb(dbPath, { readOnly: true }, (db) => getEntityStructureFromDb(db, schema, entity));
}

/**
 * Browse table/view rows with pagination, sorting, quick search, and optional WHERE clause.
 */
export function browseEntity(
  dbPath,
  {
    schema = "main",
    entity,
    limit = 100,
    offset = 0,
    sortColumn = null,
    sortDirection = "asc",
    whereClause = "",
    search = "",
  } = {}
) {
  const t0 = performance.now();
  const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 100));
  const safeOffset = Math.max(0, Number(offset) || 0);

  return withDb(dbPath, { readOnly: true }, (db) => {
    const structure = getEntityStructureFromDb(db, schema, entity);
    const qualified = qualifyEntityName(structure.schema, structure.name);
    const visibleCols = structure.columns.filter((c) => c.hidden === 0 || c.hidden === 2 || c.hidden === 3);
    const colNameSet = new Set(visibleCols.map((c) => c.name));

    const selectParts = [];
    if (structure.rowIdentity.mode === "rowid") {
      selectParts.push(`${structure.rowIdentity.rowidColumn} AS ${quoteSqlIdentifier(HIDDEN_ROWID_COLUMN)}`);
    }
    if (visibleCols.length > 0) {
      for (const c of visibleCols) selectParts.push(quoteSqlIdentifier(c.name));
    } else {
      selectParts.push("*");
    }

    const whereParts = [];
    const params = [];

    const trimmedWhere = String(whereClause || "").trim();
    if (trimmedWhere) {
      whereParts.push(`(${trimmedWhere})`);
    }

    const trimmedSearch = String(search || "").trim();
    if (trimmedSearch && visibleCols.length > 0) {
      const pattern = `%${trimmedSearch}%`;
      const orParts = visibleCols.map((c) => `CAST(${quoteSqlIdentifier(c.name)} AS TEXT) LIKE ?`);
      for (let k = 0; k < visibleCols.length; k++) params.push(pattern);
      whereParts.push(`(${orParts.join(" OR ")})`);
    }

    const whereSql = whereParts.length > 0 ? ` WHERE ${whereParts.join(" AND ")}` : "";

    let orderSql = "";
    if (sortColumn && colNameSet.has(sortColumn)) {
      const dir = String(sortDirection || "asc").toLowerCase() === "desc" ? "DESC" : "ASC";
      orderSql = ` ORDER BY ${quoteSqlIdentifier(sortColumn)} ${dir}`;
    }

    const countStmt = db.prepare(`SELECT COUNT(*) AS cnt FROM ${qualified}${whereSql}`);
    const totalCount = Number(countStmt.get(...params)?.cnt ?? 0);

    const dataSql = `SELECT ${selectParts.join(", ")} FROM ${qualified}${whereSql}${orderSql} LIMIT ? OFFSET ?`;
    const dataStmt = db.prepare(dataSql);
    const rawRows = dataStmt.all(...params, safeLimit, safeOffset);

    const rows = rawRows.map((row) => {
      const out = {};
      for (const [k, v] of Object.entries(row)) {
        out[k] = serializeCellValue(v);
      }
      return out;
    });

    const durationMs = Math.round((performance.now() - t0) * 100) / 100;
    return {
      schema: structure.schema,
      entity: structure.name,
      entityType: structure.type,
      columns: visibleCols,
      rows,
      totalCount,
      limit: safeLimit,
      offset: safeOffset,
      hasMore: safeOffset + rows.length < totalCount,
      rowIdentity: structure.rowIdentity,
      structure,
      durationMs,
    };
  });
}

// ============================================================================
// Safe Row Mutations (UPDATE / INSERT / DELETE)
// ============================================================================

function buildRowIdentityWhere(structure, rowKey) {
  const id = structure.rowIdentity;
  if (!id || id.mode === "readonly") {
    throw new Error(id?.reason || `Entity "${structure.name}" does not support row mutations.`);
  }
  if (!rowKey || typeof rowKey !== "object") {
    throw new Error("Missing rowKey identifying the target row.");
  }

  if (id.mode === "rowid") {
    const rawVal = rowKey[HIDDEN_ROWID_COLUMN] ?? rowKey[id.rowidColumn] ?? rowKey.rowid;
    if (rawVal === undefined || rawVal === null) {
      throw new Error(`Missing rowid in rowKey (${HIDDEN_ROWID_COLUMN}).`);
    }
    return { sql: `${id.rowidColumn} = ?`, params: [coerceCellInput(rawVal, "number")] };
  }

  // Primary key columns
  const clauses = [];
  const params = [];
  for (const pkCol of id.columns) {
    if (!(pkCol in rowKey)) {
      throw new Error(`Missing primary key column "${pkCol}" in rowKey.`);
    }
    const v = rowKey[pkCol];
    if (v === null || v === undefined) {
      clauses.push(`${quoteSqlIdentifier(pkCol)} IS NULL`);
    } else {
      clauses.push(`${quoteSqlIdentifier(pkCol)} = ?`);
      params.push(coerceCellInput(v, "auto"));
    }
  }
  return { sql: clauses.join(" AND "), params };
}

export function updateRow(dbPath, { schema = "main", entity, rowKey, changes } = {}) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    const structure = getEntityStructureFromDb(db, schema, entity);
    const colMap = new Map(structure.columns.map((c) => [c.name, c]));
    const { sql: whereSql, params: whereParams } = buildRowIdentityWhere(structure, rowKey);

    const changeList = Array.isArray(changes)
      ? changes
      : Object.entries(changes || {}).map(([column, spec]) =>
          spec && typeof spec === "object" && ("value" in spec || "kind" in spec)
            ? { column, value: spec.value, kind: spec.kind }
            : { column, value: spec, kind: "auto" }
        );

    if (changeList.length === 0) {
      throw new Error("No column changes provided.");
    }

    const setParts = [];
    const setParams = [];
    for (const ch of changeList) {
      const col = colMap.get(ch.column);
      if (!col) throw new Error(`Unknown column "${ch.column}" on "${structure.name}".`);
      if (!col.editable) throw new Error(`Column "${ch.column}" is generated or read-only.`);
      setParts.push(`${quoteSqlIdentifier(ch.column)} = ?`);
      setParams.push(coerceCellInput(ch.value, ch.kind || "auto"));
    }

    const qualified = qualifyEntityName(structure.schema, structure.name);
    const sql = `UPDATE ${qualified} SET ${setParts.join(", ")} WHERE ${whereSql}`;
    const info = db.prepare(sql).run(...setParams, ...whereParams);
    return {
      ok: true,
      changes: Number(info?.changes ?? 0),
      mutated: Number(info?.changes ?? 0) > 0,
    };
  });
}

export function insertRow(dbPath, { schema = "main", entity, values = {} } = {}) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    const structure = getEntityStructureFromDb(db, schema, entity);
    if (structure.type !== "table") {
      throw new Error(`Cannot insert into view "${structure.name}".`);
    }
    const colMap = new Map(structure.columns.map((c) => [c.name, c]));
    const entries = Array.isArray(values)
      ? values
      : Object.entries(values || {}).map(([column, spec]) =>
          spec && typeof spec === "object" && ("value" in spec || "kind" in spec)
            ? { column, value: spec.value, kind: spec.kind }
            : { column, value: spec, kind: "auto" }
        );

    const qualified = qualifyEntityName(structure.schema, structure.name);
    if (entries.length === 0) {
      const info = db.prepare(`INSERT INTO ${qualified} DEFAULT VALUES`).run();
      return {
        ok: true,
        changes: Number(info?.changes ?? 1),
        lastInsertRowid: serializeCellValue(info?.lastInsertRowid ?? null),
        mutated: true,
      };
    }

    const cols = [];
    const placeholders = [];
    const params = [];
    for (const item of entries) {
      const col = colMap.get(item.column);
      if (!col) throw new Error(`Unknown column "${item.column}" on "${structure.name}".`);
      if (!col.editable) throw new Error(`Column "${item.column}" is generated or read-only.`);
      cols.push(quoteSqlIdentifier(item.column));
      placeholders.push("?");
      params.push(coerceCellInput(item.value, item.kind || "auto"));
    }

    const sql = `INSERT INTO ${qualified} (${cols.join(", ")}) VALUES (${placeholders.join(", ")})`;
    const info = db.prepare(sql).run(...params);
    return {
      ok: true,
      changes: Number(info?.changes ?? 1),
      lastInsertRowid: serializeCellValue(info?.lastInsertRowid ?? null),
      mutated: true,
    };
  });
}

export function deleteRow(dbPath, { schema = "main", entity, rowKey } = {}) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    const structure = getEntityStructureFromDb(db, schema, entity);
    const { sql: whereSql, params: whereParams } = buildRowIdentityWhere(structure, rowKey);
    const qualified = qualifyEntityName(structure.schema, structure.name);
    const info = db.prepare(`DELETE FROM ${qualified} WHERE ${whereSql}`).run(...whereParams);
    return {
      ok: true,
      changes: Number(info?.changes ?? 0),
      mutated: Number(info?.changes ?? 0) > 0,
    };
  });
}

// ============================================================================
// Drop Entity & Drop All Entities (Rozenite sqlite-drop-mutations parity)
// ============================================================================

export function dropEntity(dbPath, { schema = "main", entity, disableForeignKeys = false } = {}) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    const structure = getEntityStructureFromDb(db, schema, entity);
    const prevFk = Number(readSinglePragma(db, "PRAGMA foreign_keys", 0));
    try {
      if (disableForeignKeys) db.exec("PRAGMA foreign_keys = OFF");
      const keyword = structure.type === "view" ? "VIEW" : "TABLE";
      db.exec(`DROP ${keyword} ${qualifyEntityName(structure.schema, structure.name)}`);
      return { ok: true, dropped: { schema: structure.schema, name: structure.name, type: structure.type }, mutated: true };
    } finally {
      if (disableForeignKeys) {
        try {
          db.exec(`PRAGMA foreign_keys = ${prevFk ? "ON" : "OFF"}`);
        } catch {}
      }
    }
  });
}

export function dropAllEntities(dbPath, { schema = "main", disableForeignKeys = true } = {}) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    const schemaName = String(schema || "main").trim() || "main";
    const master = getSchemaTableName(schemaName);
    const items = db
      .prepare(`SELECT type, name FROM ${master} WHERE type IN ('view', 'table') AND name NOT LIKE 'sqlite_%'`)
      .all();

    const views = items.filter((i) => i.type === "view").map((i) => String(i.name));
    const tables = items.filter((i) => i.type === "table").map((i) => String(i.name));

    const prevFk = Number(readSinglePragma(db, "PRAGMA foreign_keys", 0));
    try {
      if (disableForeignKeys) db.exec("PRAGMA foreign_keys = OFF");
      // Always drop views before tables
      for (const v of views) {
        db.exec(`DROP VIEW IF EXISTS ${qualifyEntityName(schemaName, v)}`);
      }
      for (const t of tables) {
        db.exec(`DROP TABLE IF EXISTS ${qualifyEntityName(schemaName, t)}`);
      }
      return {
        ok: true,
        schema: schemaName,
        droppedViews: views,
        droppedTables: tables,
        mutated: views.length > 0 || tables.length > 0,
      };
    } finally {
      if (disableForeignKeys) {
        try {
          db.exec(`PRAGMA foreign_keys = ${prevFk ? "ON" : "OFF"}`);
        } catch {}
      }
    }
  });
}

// ============================================================================
// Multi-Statement SQL Script Execution (with error isolation & metadata)
// ============================================================================

export function executeScript(
  dbPath,
  sql,
  { readOnly = false, params = [], maxRowsPerResult = DEFAULT_MAX_QUERY_ROWS } = {}
) {
  const statements = splitSqlStatements(sql);
  if (statements.length === 0) {
    throw new Error("No executable SQL statements found.");
  }

  const allReadOnly = statements.every((s) => isReadOnlyStatement(s.sql));
  const openReadOnly = readOnly || allReadOnly;
  const maxRows = Math.min(5000, Math.max(1, Number(maxRowsPerResult) || DEFAULT_MAX_QUERY_ROWS));

  return withDb(dbPath, { readOnly: openReadOnly }, (db) => {
    const completedResults = [];
    let mutated = false;
    let failedStatementIndex = null;
    let errorInfo = null;
    const scriptStart = performance.now();

    for (const stmtMeta of statements) {
      const t0 = performance.now();
      const bindParams = statements.length === 1 && Array.isArray(params) ? params : [];
      try {
        const stmt = db.prepare(stmtMeta.sql);
        const returnsRows =
          stmtMeta.type === "select" ||
          stmtMeta.type === "explain" ||
          stmtMeta.type === "pragma" ||
          (stmtMeta.type === "with" && isReadOnlyStatement(stmtMeta.sql)) ||
          /\bRETURNING\b/i.test(stmtMeta.sql);

        if (returnsRows) {
          let rows = [];
          let truncated = false;
          let columns = [];
          try {
            const allRows = stmt.all(...bindParams);
            columns = extractColumnNames(stmt, allRows);
            if (allRows.length > maxRows) {
              truncated = true;
              rows = allRows.slice(0, maxRows);
            } else {
              rows = allRows;
            }
            rows = rows.map((r) => {
              const out = {};
              for (const [k, v] of Object.entries(r)) out[k] = serializeCellValue(v);
              return out;
            });
          } catch (innerErr) {
            // Some PRAGMAs don't return rows via .all() in certain modes; retry .run()
            if (stmtMeta.type === "pragma") {
              const info = stmt.run(...bindParams);
              if (!isReadOnlyStatement(stmtMeta.sql)) mutated = true;
              completedResults.push({
                index: stmtMeta.index,
                sql: stmtMeta.sql,
                type: stmtMeta.type,
                startLine: stmtMeta.startLine,
                endLine: stmtMeta.endLine,
                durationMs: Math.round((performance.now() - t0) * 100) / 100,
                columns: [],
                rows: [],
                rowCount: 0,
                truncated: false,
                changes: Number(info?.changes ?? 0),
                lastInsertRowid: null,
              });
              continue;
            }
            throw innerErr;
          }

          if (!isReadOnlyStatement(stmtMeta.sql)) mutated = true;
          completedResults.push({
            index: stmtMeta.index,
            sql: stmtMeta.sql,
            type: stmtMeta.type,
            startLine: stmtMeta.startLine,
            endLine: stmtMeta.endLine,
            durationMs: Math.round((performance.now() - t0) * 100) / 100,
            columns,
            rows,
            rowCount: rows.length,
            truncated,
            changes: 0,
            lastInsertRowid: null,
          });
        } else {
          if (readOnly) {
            throw new Error(`Write statement (${stmtMeta.type.toUpperCase()}) is blocked in read-only mode.`);
          }
          const info = stmt.run(...bindParams);
          if (stmtMeta.type !== "transaction") mutated = true;
          completedResults.push({
            index: stmtMeta.index,
            sql: stmtMeta.sql,
            type: stmtMeta.type,
            startLine: stmtMeta.startLine,
            endLine: stmtMeta.endLine,
            durationMs: Math.round((performance.now() - t0) * 100) / 100,
            columns: [],
            rows: [],
            rowCount: 0,
            truncated: false,
            changes: Number(info?.changes ?? 0),
            lastInsertRowid: serializeCellValue(info?.lastInsertRowid ?? null),
          });
        }
      } catch (err) {
        failedStatementIndex = stmtMeta.index;
        errorInfo = {
          message: err?.message || String(err),
          line: stmtMeta.startLine,
          endLine: stmtMeta.endLine,
          statementIndex: stmtMeta.index,
          sql: stmtMeta.sql,
        };
        break;
      }
    }

    return {
      ok: errorInfo === null,
      statementsCount: statements.length,
      completedResults,
      failedStatementIndex,
      error: errorInfo,
      mutated,
      totalDurationMs: Math.round((performance.now() - scriptStart) * 100) / 100,
    };
  });
}

// ============================================================================
// Export CSV / JSON & WAL Checkpoint
// ============================================================================

function escapeCsvCell(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "object" && val.__sqliteType === "blob") {
    return `"${val.hex || ""}"`;
  }
  const s = typeof val === "object" ? JSON.stringify(val) : String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportEntity(
  dbPath,
  { schema = "main", entity, format = "json", whereClause = "", sortColumn = null, sortDirection = "asc", limit = 5000 } = {}
) {
  const safeLimit = Math.min(20000, Math.max(1, Number(limit) || 5000));
  const res = browseEntity(dbPath, {
    schema,
    entity,
    limit: safeLimit,
    offset: 0,
    sortColumn,
    sortDirection,
    whereClause,
  });

  const colNames = res.columns.map((c) => c.name);
  const cleanRows = res.rows.map((r) => {
    const out = {};
    for (const c of colNames) out[c] = r[c];
    return out;
  });

  if (format === "csv") {
    const header = colNames.map(escapeCsvCell).join(",");
    const body = cleanRows.map((r) => colNames.map((c) => escapeCsvCell(r[c])).join(",")).join("\n");
    return {
      format: "csv",
      mimeType: "text/csv",
      filename: `${entity}.csv`,
      rowCount: cleanRows.length,
      totalCount: res.totalCount,
      truncated: cleanRows.length < res.totalCount,
      content: `${header}\n${body}`,
    };
  }

  return {
    format: "json",
    mimeType: "application/json",
    filename: `${entity}.json`,
    rowCount: cleanRows.length,
    totalCount: res.totalCount,
    truncated: cleanRows.length < res.totalCount,
    content: JSON.stringify(cleanRows, null, 2),
  };
}

export function checkpointWal(dbPath) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    try {
      return db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() || { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
}

/**
 * Helper used to inspect Android RKStorage (AsyncStorage) SQLite table directly.
 */
export function readRkStorageEntries(dbPath) {
  return withDb(dbPath, { readOnly: true }, (db) => {
    const tbl = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='catalystLocalStorage'")
      .get();
    if (!tbl) return [];
    const rows = db.prepare("SELECT key, value FROM catalystLocalStorage ORDER BY key ASC").all();
    return rows.map((r) => ({
      key: String(r.key),
      type: "string",
      value: r.value == null ? "" : String(r.value),
    }));
  });
}

export function writeRkStorageEntry(dbPath, key, value) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    db.prepare("CREATE TABLE IF NOT EXISTS catalystLocalStorage (key TEXT PRIMARY KEY, value TEXT NOT NULL)").run();
    db.prepare("INSERT OR REPLACE INTO catalystLocalStorage (key, value) VALUES (?, ?)").run(
      String(key),
      String(value ?? "")
    );
    return { ok: true };
  });
}

export function deleteRkStorageEntry(dbPath, key) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    db.prepare("DELETE FROM catalystLocalStorage WHERE key = ?").run(String(key));
    return { ok: true };
  });
}

export function clearRkStorage(dbPath) {
  return withDb(dbPath, { readOnly: false }, (db) => {
    db.prepare("DELETE FROM catalystLocalStorage").run();
    return { ok: true };
  });
}
