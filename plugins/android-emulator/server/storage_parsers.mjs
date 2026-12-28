import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

// ============================================================================
// Constants & Preview / Pagination Helpers (Rozenite Storage Plugin Parity)
// ============================================================================

export const MAX_STRING_PREVIEW_CODE_POINTS = 256;
export const MAX_BUFFER_PREVIEW_BYTES = 16;
export const STORAGE_SNAPSHOT_VERSION = 1;
export const STORAGE_SNAPSHOT_PLUGIN = "@rozenite/storage-plugin";

export function md5Hex(input) {
  return crypto.createHash("md5").update(String(input), "utf8").digest("hex");
}

function getUtf8ByteLength(str) {
  return Buffer.byteLength(String(str ?? ""), "utf8");
}

function sliceCodePoints(str, maxPoints) {
  const s = String(str ?? "");
  let count = 0;
  let end = 0;
  for (const ch of s) {
    if (count >= maxPoints) {
      return { text: s.slice(0, end), truncated: true };
    }
    count++;
    end += ch.length;
  }
  return { text: s, truncated: false };
}

export function normalizeBufferValue(val) {
  if (Array.isArray(val)) return val.map((b) => Number(b) & 0xff);
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) return Array.from(val);
  if (typeof val === "string") {
    const clean = val.replace(/^0x/i, "").replace(/[\s,:-]+/g, "");
    if (!clean) return [];
    if (clean.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(clean)) {
      return Array.from(Buffer.from(clean, "hex"));
    }
    return Array.from(Buffer.from(val, "base64"));
  }
  return [];
}

export function toStorageEntryPreview(entry) {
  const key = String(entry.key ?? "");
  const type = entry.type || "string";
  const meta = entry.meta || undefined;

  if (type === "string") {
    const str = String(entry.value ?? "");
    const { text, truncated } = sliceCodePoints(str, MAX_STRING_PREVIEW_CODE_POINTS);
    return {
      key,
      type: "string",
      preview: truncated ? `${text}…` : text,
      valueSize: getUtf8ByteLength(str),
      isTruncated: truncated,
      ...(meta ? { meta } : {}),
    };
  }
  if (type === "number") {
    const n = Number(entry.value);
    const s = Number.isFinite(n) ? String(n) : String(entry.value ?? "0");
    return {
      key,
      type: "number",
      preview: s,
      valueSize: 8,
      isTruncated: false,
      ...(meta ? { meta } : {}),
    };
  }
  if (type === "boolean") {
    const b = Boolean(entry.value);
    return {
      key,
      type: "boolean",
      preview: b ? "true" : "false",
      valueSize: 1,
      isTruncated: false,
      ...(meta ? { meta } : {}),
    };
  }
  if (type === "buffer") {
    const bytes = normalizeBufferValue(entry.value);
    const head = bytes.slice(0, MAX_BUFFER_PREVIEW_BYTES);
    const hex = head.map((b) => b.toString(16).padStart(2, "0")).join(" ");
    const truncated = bytes.length > MAX_BUFFER_PREVIEW_BYTES;
    return {
      key,
      type: "buffer",
      preview: bytes.length === 0 ? "(empty buffer)" : `${hex}${truncated ? " …" : ""}`,
      valueSize: bytes.length,
      isTruncated: truncated,
      ...(meta ? { meta } : {}),
    };
  }
  // encrypted / readonly placeholder
  const preview = String(entry.preview ?? entry.value ?? "Encrypted");
  return {
    key,
    type,
    preview,
    valueSize: Number(entry.valueSize || 0),
    isTruncated: false,
    ...(meta ? { meta } : {}),
  };
}

export function paginateStorageEntries(
  entries = [],
  { offset = 0, limit = 100, query = "", typeFilter = "all", sortBy = "key-asc" } = {}
) {
  const q = String(query || "").trim().toLowerCase();
  const tf = String(typeFilter || "all").toLowerCase();

  let filtered = entries.filter((e) => {
    if (tf && tf !== "all" && String(e.type).toLowerCase() !== tf) return false;
    if (!q) return true;
    if (String(e.key || "").toLowerCase().includes(q)) return true;
    if (e.type === "string" && String(e.value ?? "").toLowerCase().includes(q)) return true;
    if (e.type === "number" && String(e.value ?? "").includes(q)) return true;
    if (e.type === "boolean" && String(e.value ?? "").includes(q)) return true;
    if (e.preview && String(e.preview).toLowerCase().includes(q)) return true;
    return false;
  });

  const sorted = [...filtered];
  if (sortBy === "key-desc") {
    sorted.sort((a, b) => String(b.key).localeCompare(String(a.key)));
  } else if (sortBy === "size-desc") {
    sorted.sort((a, b) => toStorageEntryPreview(b).valueSize - toStorageEntryPreview(a).valueSize);
  } else if (sortBy === "type-asc") {
    sorted.sort((a, b) => String(a.type).localeCompare(String(b.type)) || String(a.key).localeCompare(String(b.key)));
  } else {
    sorted.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  }

  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 100));
  const slice = sorted.slice(safeOffset, safeOffset + safeLimit).map(toStorageEntryPreview);

  return {
    entries: slice,
    totalCount: entries.length,
    filteredCount: sorted.length,
    offset: safeOffset,
    limit: safeLimit,
    hasMore: safeOffset + slice.length < sorted.length,
  };
}

// ============================================================================
// Rozenite Storage Snapshot V1 Import / Export
// ============================================================================

export function buildStorageSnapshotV1({ storage, entries }) {
  const exportable = (entries || [])
    .filter((e) => ["string", "number", "boolean", "buffer"].includes(e.type))
    .map((e) => ({
      key: String(e.key),
      type: e.type,
      value: e.type === "buffer" ? normalizeBufferValue(e.value) : e.value,
    }));

  return {
    version: STORAGE_SNAPSHOT_VERSION,
    plugin: STORAGE_SNAPSHOT_PLUGIN,
    createdAt: new Date().toISOString(),
    storage: {
      adapterId: storage?.adapterId || "unknown",
      storageId: storage?.storageId || storage?.id || "default",
      adapterName: storage?.adapterName || "Storage",
      storageName: storage?.storageName || storage?.name || "Default",
      capabilities: storage?.capabilities || {
        supportedTypes: ["string", "number", "boolean", "buffer"],
        supportsClear: true,
        supportsDelete: true,
      },
    },
    entries: exportable,
  };
}

export function parseStorageSnapshotV1(raw) {
  const errors = [];
  let obj = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch (err) {
      return { ok: false, errors: [`Invalid JSON: ${err.message}`], snapshot: null };
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return { ok: false, errors: ["Snapshot root must be a JSON object."], snapshot: null };
  }
  if (obj.version !== 1) {
    errors.push(`Unsupported snapshot version: ${obj.version} (expected 1).`);
  }
  if (obj.plugin && obj.plugin !== STORAGE_SNAPSHOT_PLUGIN) {
    errors.push(`Unexpected snapshot plugin: ${obj.plugin}.`);
  }
  if (!Array.isArray(obj.entries)) {
    errors.push("Snapshot 'entries' must be an array.");
  }

  const validEntries = [];
  if (Array.isArray(obj.entries)) {
    const seen = new Set();
    for (let i = 0; i < obj.entries.length; i++) {
      const e = obj.entries[i];
      if (!e || typeof e !== "object") {
        errors.push(`Entry #${i} is not an object.`);
        continue;
      }
      if (typeof e.key !== "string" || e.key.length === 0) {
        errors.push(`Entry #${i} has an invalid key.`);
        continue;
      }
      if (seen.has(e.key)) {
        errors.push(`Duplicate key in snapshot: "${e.key}".`);
        continue;
      }
      seen.add(e.key);
      if (e.type === "string" && typeof e.value === "string") {
        validEntries.push({ key: e.key, type: "string", value: e.value });
      } else if (e.type === "number" && typeof e.value === "number" && Number.isFinite(e.value)) {
        validEntries.push({ key: e.key, type: "number", value: e.value });
      } else if (e.type === "boolean" && typeof e.value === "boolean") {
        validEntries.push({ key: e.key, type: "boolean", value: e.value });
      } else if (e.type === "buffer" && Array.isArray(e.value)) {
        validEntries.push({ key: e.key, type: "buffer", value: normalizeBufferValue(e.value) });
      } else {
        errors.push(`Entry "${e.key}" has invalid type/value (${e.type}).`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    snapshot: errors.length === 0 ? { ...obj, entries: validEntries } : null,
  };
}

// ============================================================================
// CRC32 (IEEE 802.3 — identical to zlib/MMKV) & Protobuf Varint Primitives
// ============================================================================

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  const maxPos = Math.min(buf.length, offset + 10);
  while (pos < maxPos) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7n;
  }
  return null;
}

function writeVarint(num) {
  let v = typeof num === "bigint" ? num : BigInt(num);
  if (v < 0n) {
    // Standard protobuf 64-bit two's complement
    v = BigInt.asUintN(64, v);
  }
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}

function isValidUtf8Text(buf, { allowEmpty = false } = {}) {
  if (buf.length === 0) return allowEmpty;
  // Validate UTF-8 byte sequences strictly + reject NUL and binary control bytes
  let i = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0) return false;
    if (b < 0x80) {
      // Allow tab (9), LF (10), CR (13), and printable ASCII (0x20..0x7E)
      if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) return false;
      if (b === 0x7f) return false;
      i++;
    } else if ((b & 0xe0) === 0xc0) {
      if (i + 1 >= buf.length || (buf[i + 1] & 0xc0) !== 0x80) return false;
      const cp = ((b & 0x1f) << 6) | (buf[i + 1] & 0x3f);
      if (cp < 0x80) return false;
      i += 2;
    } else if ((b & 0xf0) === 0xe0) {
      if (i + 2 >= buf.length || (buf[i + 1] & 0xc0) !== 0x80 || (buf[i + 2] & 0xc0) !== 0x80) return false;
      const cp = ((b & 0x0f) << 12) | ((buf[i + 1] & 0x3f) << 6) | (buf[i + 2] & 0x3f);
      if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return false;
      i += 3;
    } else if ((b & 0xf8) === 0xf0) {
      if (
        i + 3 >= buf.length ||
        (buf[i + 1] & 0xc0) !== 0x80 ||
        (buf[i + 2] & 0xc0) !== 0x80 ||
        (buf[i + 3] & 0xc0) !== 0x80
      ) {
        return false;
      }
      const cp =
        ((b & 0x07) << 18) | ((buf[i + 1] & 0x3f) << 12) | ((buf[i + 2] & 0x3f) << 6) | (buf[i + 3] & 0x3f);
      if (cp < 0x10000 || cp > 0x10ffff) return false;
      i += 4;
    } else {
      return false;
    }
  }
  return true;
}

// ============================================================================
// MMKV Binary Format Parser & Writer (Tencent MMKV v1–v4 + optional AES-CFB)
// ============================================================================

export function parseMmkvMeta(crcBuf) {
  if (!crcBuf || crcBuf.length < 28) {
    return {
      crcDigest: 0,
      version: 0,
      sequence: 0,
      iv: Buffer.alloc(16),
      hasIv: false,
      actualSize: 0,
      hasActualSize: false,
      lastActualSize: 0,
      lastCRCDigest: 0,
      flags: 0n,
      enableKeyExpire: false,
      rawLength: crcBuf?.length || 0,
    };
  }
  const crcDigest = crcBuf.readUInt32LE(0);
  const version = crcBuf.readUInt32LE(4);
  const sequence = crcBuf.readUInt32LE(8);
  const iv = Buffer.from(crcBuf.subarray(12, 28));
  const hasIv = iv.some((b) => b !== 0);
  const hasActualSize = version >= 3 && crcBuf.length >= 32;
  const actualSize = hasActualSize ? crcBuf.readUInt32LE(28) : 0;
  const lastActualSize = crcBuf.length >= 36 ? crcBuf.readUInt32LE(32) : 0;
  const lastCRCDigest = crcBuf.length >= 40 ? crcBuf.readUInt32LE(36) : 0;
  const flags = version >= 4 && crcBuf.length >= 112 ? crcBuf.readBigUInt64LE(104) : 0n;
  const enableKeyExpire = Boolean(flags & 1n);
  return {
    crcDigest,
    version,
    sequence,
    iv,
    hasIv,
    actualSize,
    hasActualSize,
    lastActualSize,
    lastCRCDigest,
    flags,
    enableKeyExpire,
    rawLength: crcBuf.length,
  };
}

function makeMmkvAesKey(keyStr) {
  const raw = Buffer.from(String(keyStr || ""), "utf8");
  if (raw.length > 16) {
    // MMKV uses AES-128-CFB with 16-byte key (truncating to 16 bytes in AESCrypt.cpp),
    // unless a 32-byte key is explicitly requested for AES-256-CFB.
    const k16 = Buffer.alloc(16);
    raw.copy(k16, 0, 0, 16);
    return { algo: "aes-128-cfb", key: k16 };
  }
  const k16 = Buffer.alloc(16);
  raw.copy(k16, 0, 0, Math.min(raw.length, 16));
  return { algo: "aes-128-cfb", key: k16 };
}

export function decryptMmkvBytes(payloadBuf, keyStr, ivBuf) {
  const { algo, key } = makeMmkvAesKey(keyStr);
  const iv = Buffer.alloc(16);
  if (ivBuf) ivBuf.copy(iv, 0, 0, Math.min(ivBuf.length, 16));
  const decipher = crypto.createDecipheriv(algo, key, iv);
  return Buffer.concat([decipher.update(payloadBuf), decipher.final()]);
}

export function encryptMmkvBytes(payloadBuf, keyStr, ivBuf) {
  const { algo, key } = makeMmkvAesKey(keyStr);
  const iv = Buffer.alloc(16);
  if (ivBuf) ivBuf.copy(iv, 0, 0, Math.min(ivBuf.length, 16));
  const cipher = crypto.createCipheriv(algo, key, iv);
  return Buffer.concat([cipher.update(payloadBuf), cipher.final()]);
}

export function decodeMmkvRawValue(rawVal) {
  if (!rawVal || rawVal.length === 0) {
    return { type: "string", value: "", meta: { mmkvEncoding: "empty" } };
  }

  // 1. Single byte 0x00 or 0x01 -> boolean (0x01 is unambiguously true; 0x00 is false or empty string)
  if (rawVal.length === 1 && (rawVal[0] === 0x00 || rawVal[0] === 0x01)) {
    return {
      type: "boolean",
      value: rawVal[0] === 0x01,
      meta: { mmkvEncoding: "bool", rawHex: rawVal.toString("hex") },
    };
  }

  // 2. Length-prefixed UTF-8 string or raw byte buffer (MMKV writes varint(len) + bytes)
  const lv = readVarint(rawVal, 0);
  if (lv && lv.value >= 0n && lv.value <= BigInt(rawVal.length)) {
    const innerLen = Number(lv.value);
    if (lv.nextOffset + innerLen === rawVal.length) {
      const inner = rawVal.subarray(lv.nextOffset);
      if (isValidUtf8Text(inner, { allowEmpty: true })) {
        return {
          type: "string",
          value: inner.toString("utf8"),
          meta: { mmkvEncoding: "string" },
        };
      }
      return {
        type: "buffer",
        value: Array.from(inner),
        meta: { mmkvEncoding: "bytes" },
      };
    }
  }

  // 3. 8-byte IEEE 754 little-endian double (react-native-mmkv stores ALL JS numbers as double!)
  if (rawVal.length === 8) {
    const d = rawVal.readDoubleLE(0);
    if (Number.isFinite(d) && (d === 0 || (Math.abs(d) >= 1e-12 && Math.abs(d) <= 1e18))) {
      return {
        type: "number",
        value: d,
        meta: { mmkvEncoding: "double" },
      };
    }
  }

  // 4. Varint integer (int32 / int64)
  if (lv && lv.nextOffset === rawVal.length) {
    const signed = BigInt.asIntN(64, lv.value);
    const asNum = Number(signed);
    if (Number.isSafeInteger(asNum)) {
      return {
        type: "number",
        value: asNum,
        meta: { mmkvEncoding: "varint" },
      };
    }
    return {
      type: "string",
      value: signed.toString(),
      meta: { mmkvEncoding: "int64" },
    };
  }

  // 5. 4-byte IEEE 754 little-endian float
  if (rawVal.length === 4) {
    const f = rawVal.readFloatLE(0);
    if (Number.isFinite(f) && (f === 0 || (Math.abs(f) >= 1e-7 && Math.abs(f) <= 1e12))) {
      return {
        type: "number",
        value: Math.round(f * 1e6) / 1e6,
        meta: { mmkvEncoding: "float" },
      };
    }
  }

  // 6. Fallback raw binary buffer
  return {
    type: "buffer",
    value: Array.from(rawVal),
    meta: { mmkvEncoding: "raw" },
  };
}

export function encodeMmkvRawValue(type, value, encodingHint) {
  if (type === "boolean") {
    return Buffer.from([value ? 1 : 0]);
  }
  if (type === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`Invalid MMKV number: ${value}`);
    if (encodingHint === "varint" && Number.isInteger(n)) {
      return writeVarint(BigInt(n));
    }
    if (encodingHint === "float") {
      const b = Buffer.alloc(4);
      b.writeFloatLE(n, 0);
      return b;
    }
    // Default 8-byte IEEE 754 double (matches react-native-mmkv)
    const b = Buffer.alloc(8);
    b.writeDoubleLE(n, 0);
    return b;
  }
  if (type === "buffer") {
    const bytes = Buffer.from(normalizeBufferValue(value));
    return Buffer.concat([writeVarint(bytes.length), bytes]);
  }
  // string
  const utf8 = Buffer.from(String(value ?? ""), "utf8");
  return Buffer.concat([writeVarint(utf8.length), utf8]);
}

function walkMmkvPairsFrom(payload, startPos = 0) {
  const map = new Map();
  let pos = startPos;
  let parsedPairs = 0;

  while (pos < payload.length) {
    const kLenVar = readVarint(payload, pos);
    if (!kLenVar || kLenVar.value < 0n || kLenVar.value > 65536n) {
      return { ok: false, reason: "Invalid key length varint" };
    }
    const kLen = Number(kLenVar.value);
    pos = kLenVar.nextOffset;
    if (kLen === 0) {
      return { ok: false, reason: "Zero-length key encountered" };
    }
    if (pos + kLen > payload.length) {
      return { ok: false, reason: "Key extends beyond payload" };
    }
    const keyBuf = payload.subarray(pos, pos + kLen);
    if (!isValidUtf8Text(keyBuf)) {
      return { ok: false, reason: "Non-UTF8 key bytes (likely encrypted)" };
    }
    const key = keyBuf.toString("utf8");
    pos += kLen;

    const vLenVar = readVarint(payload, pos);
    if (!vLenVar || vLenVar.value < 0n || vLenVar.value > BigInt(payload.length - pos)) {
      return { ok: false, reason: "Invalid value length varint" };
    }
    const vLen = Number(vLenVar.value);
    pos = vLenVar.nextOffset;
    if (pos + vLen > payload.length) {
      return { ok: false, reason: "Value extends beyond payload" };
    }
    const valBuf = Buffer.from(payload.subarray(pos, pos + vLen));
    pos += vLen;
    parsedPairs++;

    if (vLen === 0) {
      // Empty value marks deletion in MMKV append log
      map.delete(key);
    } else {
      map.set(key, valBuf);
    }
  }

  return { ok: true, map, parsedPairs };
}

function tryWalkMmkvPayload(payload) {
  if (!payload || payload.length === 0) {
    return { ok: true, map: new Map(), parsedPairs: 0, hasLeadingVarint: false };
  }
  // Official Tencent MMKV (MiniPBCoder::decodeOneMap) ALWAYS starts by reading an initial
  // varint32 header (`m_inputData->readInt32()`) before looping `readString(key) + readData(val)`.
  const lead = readVarint(payload, 0);
  if (lead && lead.nextOffset <= payload.length) {
    const withLead = walkMmkvPairsFrom(payload, lead.nextOffset);
    if (withLead.ok) {
      return { ...withLead, hasLeadingVarint: true };
    }
  }
  // Fallback for payloads without a leading container-size varint
  const direct = walkMmkvPairsFrom(payload, 0);
  if (direct.ok) {
    return { ...direct, hasLeadingVarint: false };
  }
  return direct;
}

/**
 * Parses an MMKV data buffer + optional `.crc` meta buffer (supports MMKV v0–v4).
 * Supports unencrypted files AND AES-128-CFB encrypted files when encryptionKey is supplied.
 */
export function parseMmkvFile(dataBuf, crcBuf = null, { encryptionKey = null } = {}) {
  const meta = parseMmkvMeta(crcBuf);
  if (!dataBuf || dataBuf.length < 4) {
    return {
      ok: true,
      encrypted: meta.hasIv,
      locked: false,
      entries: [],
      rawMap: new Map(),
      meta,
      actualSize: 0,
    };
  }

  // MMKV v3+ (MMKVVersionActualSize) stores actualSize in `.crc` meta[28..31] and leaves data[0..3] = 0.
  // MMKV v0–v2 stores actualSize directly at data[0..3].
  const headerActualSize = dataBuf.readUInt32LE(0);
  const actualSize = meta.version >= 3 && meta.hasActualSize ? meta.actualSize : headerActualSize;
  if (actualSize === 0) {
    return {
      ok: true,
      encrypted: meta.hasIv,
      locked: false,
      entries: [],
      rawMap: new Map(),
      meta,
      actualSize: 0,
    };
  }
  if (4 + actualSize > dataBuf.length) {
    return {
      ok: false,
      encrypted: meta.hasIv,
      locked: meta.hasIv,
      error: `MMKV actualSize (${actualSize}) exceeds file length (${dataBuf.length - 4}).`,
      entries: [],
      rawMap: new Map(),
      meta,
      actualSize,
    };
  }

  const rawPayload = dataBuf.subarray(4, 4 + actualSize);
  const decodeEntries = (map) => {
    const out = [];
    for (const [k, rawV] of map.entries()) {
      // When MMKV EnableKeyExpire flag is active, each value has a 4-byte uint32 expire timestamp appended
      const effectiveVal = meta.enableKeyExpire && rawV.length >= 4 ? rawV.subarray(0, rawV.length - 4) : rawV;
      const dec = decodeMmkvRawValue(effectiveVal);
      out.push({ key: k, type: dec.type, value: dec.value, meta: dec.meta });
    }
    return out;
  };

  // Check if encrypted (non-zero IV in .crc or plain parse fails)
  if (meta.hasIv) {
    if (!encryptionKey) {
      return {
        ok: true,
        encrypted: true,
        locked: true,
        entries: [],
        rawMap: new Map(),
        meta,
        actualSize,
      };
    }
    const decrypted = decryptMmkvBytes(rawPayload, encryptionKey, meta.iv);
    const walked = tryWalkMmkvPayload(decrypted);
    if (!walked.ok) {
      return {
        ok: false,
        encrypted: true,
        locked: true,
        error: "Decryption failed — check encryption key.",
        entries: [],
        rawMap: new Map(),
        meta,
        actualSize,
      };
    }
    return {
      ok: true,
      encrypted: true,
      locked: false,
      entries: decodeEntries(walked.map),
      rawMap: walked.map,
      meta,
      actualSize,
    };
  }

  const walked = tryWalkMmkvPayload(rawPayload);
  if (!walked.ok) {
    // Could be encrypted without `.crc` provided or with custom key
    if (encryptionKey) {
      const decrypted = decryptMmkvBytes(rawPayload, encryptionKey, meta.iv);
      const retry = tryWalkMmkvPayload(decrypted);
      if (retry.ok) {
        return {
          ok: true,
          encrypted: true,
          locked: false,
          entries: decodeEntries(retry.map),
          rawMap: retry.map,
          meta,
          actualSize,
        };
      }
    }
    return {
      ok: false,
      encrypted: true,
      locked: true,
      error: walked.reason,
      entries: [],
      rawMap: new Map(),
      meta,
      actualSize,
    };
  }

  return {
    ok: true,
    encrypted: false,
    locked: false,
    entries: decodeEntries(walked.map),
    rawMap: walked.map,
    meta,
    actualSize,
  };
}

/**
 * Serializes a Map<string, Buffer> back to MMKV data + `.crc` buffers (MMKV v1–v4 spec-exact,
 * page-aligned, valid CRC32, leading MiniPBCoder container varint, and meta actualSize/sequence).
 */
export function serializeMmkvFile(rawMap, prevCrcBuf = null, { encryptionKey = null } = {}) {
  const prevMeta = parseMmkvMeta(prevCrcBuf);
  const bodyChunks = [];
  for (const [key, rawVal] of rawMap.entries()) {
    const kBuf = Buffer.from(String(key), "utf8");
    const vBuf = Buffer.isBuffer(rawVal) ? rawVal : Buffer.from(rawVal);
    bodyChunks.push(writeVarint(kBuf.length), kBuf, writeVarint(vBuf.length), vBuf);
  }
  const bodyBuf = Buffer.concat(bodyChunks);
  // Official MiniPBCoder::writeRootObject prepends a leading varint (`readInt32()` skipped on decode)
  const plainPayload = bodyBuf.length > 0 ? Buffer.concat([writeVarint(bodyBuf.length), bodyBuf]) : Buffer.alloc(0);

  let payload = plainPayload;
  let iv = Buffer.alloc(16);
  if (encryptionKey && (prevMeta.hasIv || encryptionKey.length > 0)) {
    iv = prevMeta.hasIv ? Buffer.from(prevMeta.iv) : crypto.randomBytes(16);
    payload = encryptMmkvBytes(plainPayload, encryptionKey, iv);
  }

  const actualSize = payload.length;
  const targetVersion = prevMeta.version > 0 ? Math.max(prevMeta.version, 3) : 4;
  const totalNeeded = 4 + actualSize;
  const pageSize = 4096;
  const allocSize = Math.max(pageSize, Math.ceil(totalNeeded / pageSize) * pageSize);
  const dataBuf = Buffer.alloc(allocSize);
  // MMKV v3+ reads actualSize from `.crc` meta[28..31]; write 0 in data[0..3] for v3+, or actualSize for v0–v2
  dataBuf.writeUInt32LE(targetVersion < 3 ? actualSize : 0, 0);
  payload.copy(dataBuf, 4);

  const digest = actualSize > 0 ? crc32(payload) : 0;
  const crcSize = Math.max(4096, prevCrcBuf?.length || 4096);
  const crcBuf = prevCrcBuf && prevCrcBuf.length >= 112 ? Buffer.from(prevCrcBuf) : Buffer.alloc(crcSize);
  crcBuf.writeUInt32LE(digest >>> 0, 0);
  crcBuf.writeUInt32LE(targetVersion >>> 0, 4);
  crcBuf.writeUInt32LE(((prevMeta.sequence || 0) + 1) >>> 0, 8);
  iv.copy(crcBuf, 12, 0, 16);
  // m_actualSize (offset 28) & m_lastConfirmedMetaInfo (offsets 32, 36)
  crcBuf.writeUInt32LE(actualSize >>> 0, 28);
  crcBuf.writeUInt32LE(actualSize >>> 0, 32);
  crcBuf.writeUInt32LE(digest >>> 0, 36);
  if (targetVersion >= 4 && (!prevCrcBuf || prevCrcBuf.length < 112)) {
    crcBuf.writeBigUInt64LE(prevMeta.flags || 0n, 104);
  }

  return { dataBuf, crcBuf, actualSize, crcDigest: digest };
}

// ============================================================================
// Android SharedPreferences XML Parser & Writer
// ============================================================================

function decodeXmlEntities(str) {
  return String(str ?? "")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function encodeXmlEntities(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function isEncryptedSharedPrefs(fileName, entries = []) {
  const lower = String(fileName || "").toLowerCase();
  if (lower.includes("securestore") || lower.includes("secure_store") || lower.includes("encrypted")) {
    return true;
  }
  for (const e of entries) {
    if (String(e.key || "").includes("__androidx_security_crypto_encrypted_prefs")) {
      return true;
    }
  }
  return false;
}

export function parseSharedPrefsXml(xmlText) {
  const src = String(xmlText || "");
  const entries = [];

  // Match <string name="...">...</string>, <set name="...">...</set>, and self-closing <int|long|float|boolean|string name="..." value="..." />
  const tagRe =
    /<(string|int|long|float|boolean|set)\s+name="([^"]*)"(?:\s+value="([^"]*)")?\s*(?:\/>|>([\s\S]*?)<\/\1>)/g;

  let m;
  while ((m = tagRe.exec(src)) !== null) {
    const tag = m[1];
    const key = decodeXmlEntities(m[2]);
    const attrVal = m[3];
    const inner = m[4];

    if (tag === "string") {
      const text = decodeXmlEntities(inner !== undefined ? inner : attrVal ?? "");
      entries.push({ key, type: "string", value: text, meta: { xmlTag: "string" } });
    } else if (tag === "boolean") {
      entries.push({
        key,
        type: "boolean",
        value: String(attrVal).toLowerCase() === "true",
        meta: { xmlTag: "boolean" },
      });
    } else if (tag === "int" || tag === "long" || tag === "float") {
      const n = Number(attrVal);
      entries.push({
        key,
        type: "number",
        value: Number.isFinite(n) ? n : 0,
        meta: { xmlTag: tag },
      });
    } else if (tag === "set") {
      const items = [];
      const itemRe = /<string>([\s\S]*?)<\/string>/g;
      let sm;
      while ((sm = itemRe.exec(inner || "")) !== null) {
        items.push(decodeXmlEntities(sm[1]));
      }
      entries.push({
        key,
        type: "string",
        value: JSON.stringify(items),
        meta: { xmlTag: "set" },
      });
    }
  }

  return entries;
}

export function serializeSharedPrefsXml(entries = []) {
  const lines = ["<?xml version='1.0' encoding='utf-8' standalone='yes' ?>", "<map>"];
  for (const e of entries) {
    const nameAttr = encodeXmlEntities(e.key);
    const hint = e.meta?.xmlTag;

    if (e.type === "boolean") {
      lines.push(`    <boolean name="${nameAttr}" value="${e.value ? "true" : "false"}" />`);
    } else if (e.type === "number") {
      const n = Number(e.value);
      const tag =
        hint === "int" || hint === "long" || hint === "float"
          ? hint
          : Number.isInteger(n)
            ? n >= -2147483648 && n <= 2147483647
              ? "int"
              : "long"
            : "float";
      lines.push(`    <${tag} name="${nameAttr}" value="${Number.isFinite(n) ? n : 0}" />`);
    } else if (hint === "set") {
      let arr = [];
      try {
        const parsed = JSON.parse(String(e.value));
        if (Array.isArray(parsed)) arr = parsed.map((x) => String(x));
      } catch {
        arr = [String(e.value ?? "")];
      }
      lines.push(`    <set name="${nameAttr}">`);
      for (const item of arr) {
        lines.push(`        <string>${encodeXmlEntities(item)}</string>`);
      }
      lines.push("    </set>");
    } else if (e.type === "buffer") {
      const b64 = Buffer.from(normalizeBufferValue(e.value)).toString("base64");
      lines.push(`    <string name="${nameAttr}">${encodeXmlEntities(b64)}</string>`);
    } else {
      lines.push(`    <string name="${nameAttr}">${encodeXmlEntities(e.value)}</string>`);
    }
  }
  lines.push("</map>", "");
  return lines.join("\n");
}

// ============================================================================
// Jetpack Preferences DataStore (.preferences_pb) Protobuf Parser & Writer
// ============================================================================

function skipPbField(buf, offset, wireType) {
  if (wireType === 0) {
    const v = readVarint(buf, offset);
    return v ? v.nextOffset : buf.length;
  }
  if (wireType === 1) return Math.min(buf.length, offset + 8);
  if (wireType === 2) {
    const len = readVarint(buf, offset);
    return len ? Math.min(buf.length, len.nextOffset + Number(len.value)) : buf.length;
  }
  if (wireType === 5) return Math.min(buf.length, offset + 4);
  return buf.length;
}

function parseDataStoreValueMessage(buf) {
  let pos = 0;
  while (pos < buf.length) {
    const tagVar = readVarint(buf, pos);
    if (!tagVar) break;
    pos = tagVar.nextOffset;
    const tag = Number(tagVar.value);
    const fieldNum = tag >>> 3;
    const wireType = tag & 0x07;

    if (fieldNum === 1 && wireType === 0) {
      const v = readVarint(buf, pos);
      return { type: "boolean", value: v ? v.value !== 0n : false, meta: { pbKind: "bool" } };
    }
    if (fieldNum === 2 && wireType === 5 && pos + 4 <= buf.length) {
      const f = buf.readFloatLE(pos);
      return { type: "number", value: Math.round(f * 1e6) / 1e6, meta: { pbKind: "float" } };
    }
    if (fieldNum === 3 && wireType === 0) {
      const v = readVarint(buf, pos);
      const signed = v ? Number(BigInt.asIntN(32, v.value)) : 0;
      return { type: "number", value: signed, meta: { pbKind: "int" } };
    }
    if (fieldNum === 4 && wireType === 0) {
      const v = readVarint(buf, pos);
      const signed = v ? BigInt.asIntN(64, v.value) : 0n;
      const asNum = Number(signed);
      return Number.isSafeInteger(asNum)
        ? { type: "number", value: asNum, meta: { pbKind: "long" } }
        : { type: "string", value: signed.toString(), meta: { pbKind: "long" } };
    }
    if (fieldNum === 5 && wireType === 2) {
      const len = readVarint(buf, pos);
      if (!len) break;
      const s = buf.subarray(len.nextOffset, len.nextOffset + Number(len.value)).toString("utf8");
      return { type: "string", value: s, meta: { pbKind: "string" } };
    }
    if (fieldNum === 6 && wireType === 2) {
      const len = readVarint(buf, pos);
      if (!len) break;
      const setBuf = buf.subarray(len.nextOffset, len.nextOffset + Number(len.value));
      const strings = [];
      let sp = 0;
      while (sp < setBuf.length) {
        const st = readVarint(setBuf, sp);
        if (!st) break;
        sp = st.nextOffset;
        const sf = Number(st.value) >>> 3;
        const sw = Number(st.value) & 0x07;
        if (sf === 1 && sw === 2) {
          const sl = readVarint(setBuf, sp);
          if (!sl) break;
          strings.push(setBuf.subarray(sl.nextOffset, sl.nextOffset + Number(sl.value)).toString("utf8"));
          sp = sl.nextOffset + Number(sl.value);
        } else {
          sp = skipPbField(setBuf, sp, sw);
        }
      }
      return { type: "string", value: JSON.stringify(strings), meta: { pbKind: "stringSet" } };
    }
    if (fieldNum === 7 && wireType === 1 && pos + 8 <= buf.length) {
      return { type: "number", value: buf.readDoubleLE(pos), meta: { pbKind: "double" } };
    }
    if (fieldNum === 8 && wireType === 2) {
      const len = readVarint(buf, pos);
      if (!len) break;
      const bytes = Array.from(buf.subarray(len.nextOffset, len.nextOffset + Number(len.value)));
      return { type: "buffer", value: bytes, meta: { pbKind: "bytes" } };
    }
    pos = skipPbField(buf, pos, wireType);
  }
  return { type: "string", value: "", meta: { pbKind: "string" } };
}

export function parseDataStorePb(buf) {
  if (!buf || buf.length === 0) return [];
  const entries = [];
  let pos = 0;
  while (pos < buf.length) {
    const tagVar = readVarint(buf, pos);
    if (!tagVar) break;
    pos = tagVar.nextOffset;
    const fieldNum = Number(tagVar.value) >>> 3;
    const wireType = Number(tagVar.value) & 0x07;

    if (fieldNum === 1 && wireType === 2) {
      const lenVar = readVarint(buf, pos);
      if (!lenVar) break;
      const entryBuf = buf.subarray(lenVar.nextOffset, lenVar.nextOffset + Number(lenVar.value));
      pos = lenVar.nextOffset + Number(lenVar.value);

      let key = "";
      let valDecoded = { type: "string", value: "", meta: { pbKind: "string" } };
      let ep = 0;
      while (ep < entryBuf.length) {
        const et = readVarint(entryBuf, ep);
        if (!et) break;
        ep = et.nextOffset;
        const ef = Number(et.value) >>> 3;
        const ew = Number(et.value) & 0x07;
        if (ef === 1 && ew === 2) {
          const kl = readVarint(entryBuf, ep);
          if (!kl) break;
          key = entryBuf.subarray(kl.nextOffset, kl.nextOffset + Number(kl.value)).toString("utf8");
          ep = kl.nextOffset + Number(kl.value);
        } else if (ef === 2 && ew === 2) {
          const vl = readVarint(entryBuf, ep);
          if (!vl) break;
          valDecoded = parseDataStoreValueMessage(
            entryBuf.subarray(vl.nextOffset, vl.nextOffset + Number(vl.value))
          );
          ep = vl.nextOffset + Number(vl.value);
        } else {
          ep = skipPbField(entryBuf, ep, ew);
        }
      }
      if (key) {
        entries.push({ key, ...valDecoded });
      }
    } else {
      pos = skipPbField(buf, pos, wireType);
    }
  }
  return entries;
}

function encodePbLengthDelimited(fieldNum, payloadBuf) {
  const tag = writeVarint((fieldNum << 3) | 2);
  return Buffer.concat([tag, writeVarint(payloadBuf.length), payloadBuf]);
}

function encodeDataStoreValueMessage(entry) {
  const hint = entry.meta?.pbKind;
  if (entry.type === "boolean") {
    return Buffer.concat([writeVarint((1 << 3) | 0), writeVarint(entry.value ? 1 : 0)]);
  }
  if (entry.type === "number") {
    const n = Number(entry.value);
    if (hint === "float") {
      const b = Buffer.alloc(4);
      b.writeFloatLE(n, 0);
      return Buffer.concat([writeVarint((2 << 3) | 5), b]);
    }
    if (hint === "int" || (hint !== "double" && hint !== "long" && Number.isInteger(n) && n >= -2147483648 && n <= 2147483647)) {
      return Buffer.concat([writeVarint((3 << 3) | 0), writeVarint(BigInt(Math.trunc(n)))]);
    }
    if (hint === "long" || (hint !== "double" && Number.isInteger(n))) {
      return Buffer.concat([writeVarint((4 << 3) | 0), writeVarint(BigInt(Math.trunc(n)))]);
    }
    const b = Buffer.alloc(8);
    b.writeDoubleLE(n, 0);
    return Buffer.concat([writeVarint((7 << 3) | 1), b]);
  }
  if (entry.type === "buffer") {
    return encodePbLengthDelimited(8, Buffer.from(normalizeBufferValue(entry.value)));
  }
  if (hint === "stringSet") {
    let arr = [];
    try {
      const parsed = JSON.parse(String(entry.value));
      if (Array.isArray(parsed)) arr = parsed.map((x) => String(x));
    } catch {
      arr = [String(entry.value ?? "")];
    }
    const inner = Buffer.concat(arr.map((s) => encodePbLengthDelimited(1, Buffer.from(s, "utf8"))));
    return encodePbLengthDelimited(6, inner);
  }
  return encodePbLengthDelimited(5, Buffer.from(String(entry.value ?? ""), "utf8"));
}

export function serializeDataStorePb(entries = []) {
  const chunks = [];
  for (const entry of entries) {
    const keyPart = encodePbLengthDelimited(1, Buffer.from(String(entry.key), "utf8"));
    const valPart = encodePbLengthDelimited(2, encodeDataStoreValueMessage(entry));
    chunks.push(encodePbLengthDelimited(1, Buffer.concat([keyPart, valPart])));
  }
  return Buffer.concat(chunks);
}

// ============================================================================
// iOS AsyncStorage (RCTAsyncLocalStorage_V1) File Store Helpers
// ============================================================================

const IOS_ASYNC_STORAGE_INLINE_LIMIT = 1024;

export async function readIosAsyncStorageDir(dirPath) {
  const manifestPath = path.join(dirPath, "manifest.json");
  let manifest = {};
  try {
    const raw = await fs.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      manifest = parsed;
    }
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }

  const entries = [];
  for (const [key, val] of Object.entries(manifest)) {
    if (val === null) {
      // External sibling file named md5(key)
      const extFile = path.join(dirPath, md5Hex(key));
      try {
        const extVal = await fs.readFile(extFile, "utf8");
        entries.push({ key, type: "string", value: extVal, meta: { externalFile: true } });
      } catch {
        entries.push({ key, type: "string", value: "", meta: { externalFile: true, missing: true } });
      }
    } else {
      entries.push({ key, type: "string", value: String(val), meta: { externalFile: false } });
    }
  }
  return entries;
}

export async function writeIosAsyncStorageEntry(dirPath, key, value) {
  await fs.mkdir(dirPath, { recursive: true });
  const manifestPath = path.join(dirPath, "manifest.json");
  let manifest = {};
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) || {};
  } catch {
    manifest = {};
  }

  const strVal = String(value ?? "");
  const extFile = path.join(dirPath, md5Hex(key));
  if (strVal.length > IOS_ASYNC_STORAGE_INLINE_LIMIT) {
    await fs.writeFile(extFile, strVal, "utf8");
    manifest[key] = null;
  } else {
    manifest[key] = strVal;
    await fs.unlink(extFile).catch(() => {});
  }
  await fs.writeFile(manifestPath, JSON.stringify(manifest), "utf8");
  return { ok: true };
}

export async function deleteIosAsyncStorageEntry(dirPath, key) {
  const manifestPath = path.join(dirPath, "manifest.json");
  let manifest = {};
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) || {};
  } catch {
    return { ok: true };
  }
  delete manifest[key];
  await fs.unlink(path.join(dirPath, md5Hex(key))).catch(() => {});
  await fs.writeFile(manifestPath, JSON.stringify(manifest), "utf8");
  return { ok: true };
}

export async function clearIosAsyncStorageDir(dirPath) {
  const manifestPath = path.join(dirPath, "manifest.json");
  let manifest = {};
  try {
    manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) || {};
  } catch {
    return { ok: true };
  }
  for (const [key, val] of Object.entries(manifest)) {
    if (val === null) {
      await fs.unlink(path.join(dirPath, md5Hex(key))).catch(() => {});
    }
  }
  await fs.writeFile(manifestPath, "{}", "utf8");
  return { ok: true };
}

// ============================================================================
// iOS UserDefaults (plutil JSON output) Normalization
// ============================================================================

export function normalizeUserDefaultsObject(obj = {}) {
  const entries = [];
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return entries;
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "boolean") {
      entries.push({ key, type: "boolean", value: val, meta: { plistKind: "bool" } });
    } else if (typeof val === "number") {
      entries.push({
        key,
        type: "number",
        value: val,
        meta: { plistKind: Number.isInteger(val) ? "int" : "float" },
      });
    } else if (typeof val === "string") {
      entries.push({ key, type: "string", value: val, meta: { plistKind: "string" } });
    } else if (val === null || val === undefined) {
      entries.push({ key, type: "string", value: "", meta: { plistKind: "string" } });
    } else {
      entries.push({
        key,
        type: "string",
        value: JSON.stringify(val, null, 2),
        meta: { plistKind: Array.isArray(val) ? "array" : "dict" },
      });
    }
  }
  return entries;
}
