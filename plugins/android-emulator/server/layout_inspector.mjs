/**
 * High-Performance Hybrid Layout Inspector for Android (Native + WebView CDP).
 *
 * Architecture:
 *  - Stage 1 (Instant ~40-90ms):
 *      1. Single combined ADB call: `dumpsys activity top` (visible native View Hierarchy +
 *         foreground package/PID) + `/proc/net/unix` (active WebView / Chrome DevTools sockets).
 *      2. Warm-pooled WebView CDP connection (`adb forward` + persistent WebSocket reuse)
 *         running a single ~10ms visible DOM walker (supports Shadow DOM & same-origin iframes)
 *         mapped to exact Android screen pixel coordinates.
 *      3. If the native view fingerprint (`nativeSig`) matches a cached enriched `uiautomator`
 *         snapshot (e.g., scrolling/navigating inside a WebView while native chrome is unchanged),
 *         we merge the cached enriched native tree (full `text`, `contentDesc`, Compose semantics,
 *         exact translated bounds) with the LIVE WebView CDP DOM in ~40ms with ZERO `uiautomator` call!
 *  - Stage 2 (Non-blocking background AX enrichment):
 *      Runs single-flight `uiautomator dump /dev/tty` (no `/sdcard/` disk I/O, no redundant
 *      `getDisplayInfo(forceRefresh)`), caches the enriched native hierarchy keyed by `nativeSig`,
 *      re-stitches the live WebView CDP DOM subtree inside the `WebView` node (never downgrading
 *      real HTML elements back to generic `android.view.View`), and notifies connected UIs via
 *      a tiny WebSocket event (`inspector_enriched`).
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import WebSocket from "ws";

const WEBVIEW_CLASS_RE = /(WebView|GeckoView|XWalkView)/i;
const WEBVIEW_WRAPPER_RE = /WebViewWrapper/i;
const CHROME_PKG_RE = /^(com\.android\.chrome|com\.chrome\.|org\.chromium\.|com\.sec\.android\.app\.sbrowser|com\.microsoft\.emmx|com\.brave\.browser|com\.opera\.browser)/i;

const ENRICH_CACHE_TTL_MS = 45_000;
const ENRICH_CACHE_MAX = 16;
const CDP_FORWARD_IDLE_MS = 90_000;
const CDP_WS_IDLE_MS = 45_000;
const MAX_WEB_NODES_PER_VIEW = 2200;

function shortClassName(cls) {
  if (!cls) return "View";
  const parts = String(cls).split(".");
  return parts[parts.length - 1] || cls;
}

function httpGetJson(urlStr, timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.get(urlStr, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error("CDP HTTP timeout")));
    req.on("error", reject);
  });
}

/**
 * Single-pass visible DOM walker executed inside Android WebView via CDP `Runtime.evaluate`.
 * Handles Shadow DOM, same-origin iframes, visibility/opacity filtering, viewport clipping,
 * interactive detection, and lightweight computed CSS in ~8-15ms.
 */
const WEBVIEW_DOM_WALKER_EXPR = `(() => {
  const MAX_NODES = ${MAX_WEB_NODES_PER_VIEW};
  const dpr = window.devicePixelRatio || 1;
  const vw = window.innerWidth || document.documentElement?.clientWidth || 1;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 1;
  const pageUrl = String(location.href || "").slice(0, 260);
  const pageTitle = String(document.title || "").slice(0, 120);
  const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, META: 1, LINK: 1, HEAD: 1, TEMPLATE: 1, TITLE: 1, BASE: 1 };
  const INTERACTIVE_TAGS = { A: 1, BUTTON: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, SUMMARY: 1, DETAILS: 1, OPTION: 1, LABEL: 1 };
  const INTERACTIVE_ROLES = { button: 1, link: 1, tab: 1, menuitem: 1, checkbox: 1, radio: 1, switch: 1, textbox: 1, searchbox: 1, combobox: 1, option: 1, slider: 1 };

  const out = [];
  const refs = [];
  let truncated = false;

  const walk = (el, parentIdx, depth, offX, offY) => {
    if (truncated || !el || el.nodeType !== 1) return;
    const tagUpper = el.tagName;
    if (SKIP_TAGS[tagUpper]) return;

    const r = el.getBoundingClientRect();
    const left = r.left + offX;
    const top = r.top + offY;
    const width = r.width;
    const height = r.height;

    const hasArea = width >= 1 && height >= 1;
    const inViewport = hasArea && (left + width > -16) && (top + height > -16) && (left < vw + 16) && (top < vh + 16);

    // Quick computed style check when needed
    let st = null;
    if (inViewport || el.childElementCount > 0 || el.shadowRoot) {
      st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") {
        return;
      }
      // Prune completely off-screen subtrees that clip overflow
      if (!inViewport && hasArea) {
        const ov = st.overflow || "";
        if ((ov === "hidden" || ov === "clip" || ov === "scroll" || ov === "auto") &&
            (left + width < -40 || top + height < -40 || left > vw + 40 || top > vh + 40)) {
          return;
        }
      }
    }

    let myIdx = parentIdx;
    if (inViewport) {
      if (out.length >= MAX_NODES) {
        truncated = true;
        return;
      }
      const tag = tagUpper.toLowerCase();
      let directText = "";
      for (let c = el.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          const t = c.nodeValue.trim();
          if (t) {
            directText += (directText ? " " : "") + t;
            if (directText.length >= 140) break;
          }
        }
      }
      if (directText.length > 140) directText = directText.slice(0, 140);

      const id = el.id ? String(el.id).slice(0, 80) : "";
      const rawCls = typeof el.className === "string"
        ? el.className
        : (el.className && typeof el.className.baseVal === "string" ? el.className.baseVal : "");
      const cls = rawCls.trim().replace(/\\s+/g, " ").slice(0, 100);
      const ariaLabel = (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt") || "").trim().slice(0, 120);
      const roleAttr = (el.getAttribute("role") || "").trim().toLowerCase().slice(0, 40);
      const testId = (el.getAttribute("data-testid") || el.getAttribute("data-test-id") || el.getAttribute("data-cy") || "").trim().slice(0, 80);
      const href = tag === "a" ? String(el.getAttribute("href") || "").slice(0, 160) : "";
      const src = (tag === "img" || tag === "video" || tag === "iframe") ? String(el.getAttribute("src") || "").slice(0, 160) : "";
      const placeholder = (tag === "input" || tag === "textarea") ? String(el.getAttribute("placeholder") || "").slice(0, 80) : "";
      const inputType = tag === "input" ? String(el.getAttribute("type") || "text").slice(0, 24) : "";
      const val = (tag === "input" || tag === "textarea" || tag === "select") && inputType !== "password"
        ? String(el.value || "").slice(0, 80)
        : "";
      const disabled = Boolean(el.disabled || el.getAttribute("aria-disabled") === "true");
      const checked = Boolean(el.checked || el.getAttribute("aria-checked") === "true");
      const selected = Boolean(el.selected || el.getAttribute("aria-selected") === "true");
      const focused = document.activeElement === el;
      const tabIdx = el.getAttribute("tabindex");
      const clickable = Boolean(
        INTERACTIVE_TAGS[tagUpper] ||
        INTERACTIVE_ROLES[roleAttr] ||
        typeof el.onclick === "function" ||
        el.hasAttribute("onclick") ||
        (tabIdx !== null && tabIdx !== "-1") ||
        (st && st.cursor === "pointer")
      );
      const scrollable = Boolean(
        st && (
          ((st.overflowY === "auto" || st.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 4) ||
          ((st.overflowX === "auto" || st.overflowX === "scroll") && el.scrollWidth > el.clientWidth + 4)
        )
      );

      // Compact CSS summary (only non-empty/meaningful values)
      const cssDisplay = st ? st.display : "";
      const cssFontSize = (directText || val || placeholder) && st ? st.fontSize : "";
      const cssColor = (directText || val) && st ? st.color : "";
      const cssBg = st && st.backgroundColor && st.backgroundColor !== "rgba(0, 0, 0, 0)" && st.backgroundColor !== "transparent"
        ? st.backgroundColor
        : "";

      myIdx = out.length;
      refs.push(el);
      out.push([
        myIdx,
        parentIdx,
        depth,
        tag,
        id,
        cls,
        directText,
        ariaLabel,
        roleAttr,
        testId,
        href,
        src,
        placeholder,
        val,
        inputType,
        clickable ? 1 : 0,
        scrollable ? 1 : 0,
        checked ? 1 : 0,
        selected ? 1 : 0,
        focused ? 1 : 0,
        disabled ? 1 : 0,
        Math.round(left * 10) / 10,
        Math.round(top * 10) / 10,
        Math.round(width * 10) / 10,
        Math.round(height * 10) / 10,
        cssDisplay,
        cssFontSize,
        cssColor,
        cssBg,
      ]);
    }

    // Shadow DOM children
    if (el.shadowRoot && el.shadowRoot.children) {
      const sKids = el.shadowRoot.children;
      for (let i = 0; i < sKids.length && !truncated; i++) {
        walk(sKids[i], myIdx, depth + 1, offX, offY);
      }
    }

    // Same-origin iframe children
    if (tagUpper === "IFRAME") {
      try {
        const iDoc = el.contentDocument;
        if (iDoc && iDoc.body) {
          walk(iDoc.body, myIdx, depth + 1, left, top);
        }
      } catch {
        // Cross-origin iframe — safely ignored
      }
      return;
    }

    // Standard DOM children
    const kids = el.children;
    for (let i = 0; i < kids.length && !truncated; i++) {
      walk(kids[i], myIdx, depth + 1, offX, offY);
    }
  };

  if (document.body) {
    walk(document.body, -1, 0, 0, 0);
  } else if (document.documentElement) {
    walk(document.documentElement, -1, 0, 0, 0);
  }
  try {
    window.__agyInspRefs = refs;
  } catch {}
  return { dpr, vw, vh, pageUrl, pageTitle, truncated, nodes: out };
})()`;

/**
 * Parses `dumpsys activity top` output into visible native View Hierarchy nodes,
 * foreground packageName, foreground PID, and a deterministic `nativeSig` fingerprint.
 */
export function parseDumpsysActivityTop(rawText, display = null) {
  const text = String(rawText || "");
  if (!text) return null;

  // Split by Activity sections (`ACTIVITY pkg/cls hash pid=1234`)
  const activityRe = /^\s*ACTIVITY\s+([^\s/]+)\/(\S+)\s+\S+(?:\s+pid=(\d+))?/gm;
  const sections = [];
  let m;
  while ((m = activityRe.exec(text)) !== null) {
    sections.push({
      packageName: m[1],
      activity: m[2],
      pid: m[3] ? Number(m[3]) : null,
      start: m.index,
    });
  }
  for (let i = 0; i < sections.length; i++) {
    sections[i].end = i + 1 < sections.length ? sections[i + 1].start : text.length;
  }

  // Fallback if no ACTIVITY header was present
  if (sections.length === 0) {
    sections.push({ packageName: undefined, activity: undefined, pid: null, start: 0, end: text.length });
  }

  const lineRe =
    /^(\s*)([A-Za-z0-9_.$]+)\{([0-9a-f]+)\s+([VIG.])([F.])([E.])([D.])([H.])([V.])([C.])([L.])([C.])\s+([^\s}]+)\s+(-?\d+),(-?\d+)-(-?\d+),(-?\d+)(?:\s+([^}]*))?\}/;

  let chosenPkg = undefined;
  let chosenPid = null;
  let chosenActivity = undefined;
  const nodes = [];
  const sigParts = [];

  // Process from LAST activity to FIRST (resumed/topmost activity is usually last in `dumpsys activity top`)
  // Collect all visible DecorView hierarchies from the topmost visible activity.
  let pickedVisibleActivity = false;

  for (let sIdx = sections.length - 1; sIdx >= 0; sIdx--) {
    const sec = sections[sIdx];
    const slice = text.slice(sec.start, sec.end);
    const vhBlocks = slice.split(/\n\s*View Hierarchy:\r?\n/);
    if (vhBlocks.length < 2) continue;

    const activityNodes = [];
    const activitySig = [];
    let hasVisibleRoot = false;

    for (let b = 1; b < vhBlocks.length; b++) {
      const lines = vhBlocks[b].split(/\r?\n/);
      // Determine root indent from first non-empty line
      const firstNonEmpty = lines.find((l) => l.trim().length > 0);
      if (!firstNonEmpty) continue;
      const rootIndent = firstNonEmpty.length - firstNonEmpty.trimStart().length;

      // Stack entries: { indent, nodeIdx, screenX, screenY, hidden }
      const stack = [];
      let blockRootVisible = false;

      for (const rawLine of lines) {
        if (!rawLine.trim()) continue;
        const indent = rawLine.length - rawLine.trimStart().length;
        if (indent < rootIndent) break; // Left the View Hierarchy section

        // Pop stack to find parent at strictly smaller indent
        while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
          stack.pop();
        }

        const parent = stack.length > 0 ? stack[stack.length - 1] : null;
        if (parent?.hidden) {
          stack.push({ indent, nodeIdx: parent.nodeIdx, screenX: parent.screenX, screenY: parent.screenY, hidden: true });
          continue;
        }

        const lm = rawLine.match(lineRe);
        if (!lm) continue;

        const cls = lm[2];
        const objHash = lm[3];
        const vis = lm[4]; // V, I, G
        const focusable = lm[5] === "F";
        const enabled = lm[6] === "E";
        const hScroll = lm[8] === "H";
        const vScroll = lm[9] === "V";
        const clickable = lm[10] === "C";
        const longClickable = lm[11] === "L";
        const stateFlags2 = lm[13] || "";
        const focused = stateFlags2[1] === "F";
        const selected = stateFlags2[2] === "S";

        if (vis !== "V") {
          stack.push({
            indent,
            nodeIdx: parent ? parent.nodeIdx : null,
            screenX: parent ? parent.screenX : 0,
            screenY: parent ? parent.screenY : 0,
            hidden: true,
          });
          continue;
        }

        if (!parent) blockRootVisible = true;

        const localL = Number(lm[14]);
        const localT = Number(lm[15]);
        const localR = Number(lm[16]);
        const localB = Number(lm[17]);
        const extra = lm[18] || "";

        const sx = (parent ? parent.screenX : 0) + localL;
        const sy = (parent ? parent.screenY : 0) + localT;
        const width = Math.max(0, localR - localL);
        const height = Math.max(0, localB - localT);

        // Extract named resource id (e.g. `app:id/foo` or `android:id/content`), ignoring raw numeric RN view tags (`#e30`)
        let resourceId = undefined;
        let shortId = undefined;
        const idMatch = extra.match(/#[0-9a-f]+\s+([^\s]+:id\/[^\s}]+)/i);
        if (idMatch) {
          resourceId = idMatch[1];
          shortId = resourceId.includes(":id/") ? resourceId.split(":id/")[1] : resourceId;
        }

        const role = shortClassName(cls);
        const scrollable =
          hScroll ||
          vScroll ||
          /ScrollView|RecyclerView|ListView|ViewPager/i.test(role);

        let myIdx = parent ? parent.nodeIdx : null;
        if (width > 0 && height > 0) {
          const idx = nodes.length + activityNodes.length;
          const depth = stack.length;
          activityNodes.push({
            index: idx,
            parentIndex: parent ? parent.nodeIdx : null,
            depth,
            role,
            className: cls,
            source: "native",
            id: resourceId,
            shortId,
            packageName: sec.packageName,
            clickable,
            longClickable,
            focusable,
            enabled,
            scrollable,
            checkable: /CheckBox|Switch|RadioButton|ToggleButton/i.test(role),
            checked: false,
            focused,
            selected,
            x: sx,
            y: sy,
            width,
            height,
            cx: Math.round(sx + width / 2),
            cy: Math.round(sy + height / 2),
          });
          activitySig.push(`${cls}|${objHash}|${localL},${localT}-${localR},${localB}|${clickable ? 1 : 0}${selected ? 1 : 0}${focused ? 1 : 0}|${shortId || ""}`);
          myIdx = idx;
        }

        stack.push({ indent, nodeIdx: myIdx, screenX: sx, screenY: sy, hidden: false });
      }

      if (blockRootVisible) hasVisibleRoot = true;
    }

    if (hasVisibleRoot && activityNodes.length > 0) {
      nodes.push(...activityNodes);
      sigParts.push(`${sec.packageName || ""}:${sec.pid || 0}`, ...activitySig);
      if (!pickedVisibleActivity) {
        chosenPkg = sec.packageName;
        chosenPid = sec.pid;
        chosenActivity = sec.activity;
        pickedVisibleActivity = true;
      }
      // Usually the topmost visible activity owns the screen; stop once we captured it
      // (Dialogs belonging to the same activity appear as additional View Hierarchy blocks inside the same section)
      break;
    }
  }

  if (nodes.length === 0) return null;

  const nativeSig = crypto
    .createHash("sha1")
    .update(sigParts.join("\n"))
    .digest("hex")
    .slice(0, 16);

  const hasCompose = nodes.some((n) => /AndroidComposeView|ComposeView/i.test(n.className || ""));
  const hasWebViewNode = nodes.some((n) => WEBVIEW_CLASS_RE.test(n.className || ""));
  const hasNativeTextLike = nodes.some((n) => /TextView|EditText|Button|CheckBox|Switch|Tab/i.test(n.role || ""));

  return {
    appPackage: chosenPkg,
    pid: chosenPid,
    activity: chosenActivity,
    display,
    nodes,
    nativeSig,
    hasCompose,
    hasWebViewNode,
    hasNativeTextLike,
  };
}

/**
 * Finds the innermost visible WebView nodes in a native node array.
 */
function findNativeWebViewNodes(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) return [];
  const childrenByParent = new Map();
  for (const n of nodes) {
    if (n.parentIndex !== null && n.parentIndex !== undefined) {
      let arr = childrenByParent.get(n.parentIndex);
      if (!arr) {
        arr = [];
        childrenByParent.set(n.parentIndex, arr);
      }
      arr.push(n);
    }
  }

  const hasWebViewDescendant = (idx) => {
    const kids = childrenByParent.get(idx);
    if (!kids) return false;
    for (const k of kids) {
      if (WEBVIEW_CLASS_RE.test(k.className || k.role || "") && !WEBVIEW_WRAPPER_RE.test(k.className || "")) {
        return true;
      }
      if (hasWebViewDescendant(k.index)) return true;
    }
    return false;
  };

  return nodes.filter((n) => {
    if (!WEBVIEW_CLASS_RE.test(n.className || n.role || "")) return false;
    if (n.width <= 0 || n.height <= 0) return false;
    // Skip outer wrapper like RNCWebViewWrapper if it contains an inner RNCWebView
    if (WEBVIEW_WRAPPER_RE.test(n.className || "") && hasWebViewDescendant(n.index)) return false;
    return true;
  });
}

/**
 * Stitches live WebView CDP DOM trees cleanly inside their matching native WebView parent nodes.
 * Strips slow/generic accessibility children under matched native WebView nodes so the unified
 * tree always shows real HTML tags, `#id`, `.class`, and CSS layout.
 */
export function stitchWebViewsIntoNativeTree(nativeNodes, webViewSnapshots) {
  if (!Array.isArray(webViewSnapshots) || webViewSnapshots.length === 0) {
    return nativeNodes;
  }
  if (!Array.isArray(nativeNodes) || nativeNodes.length === 0) {
    // Pure WebView fallback (no native hierarchy available)
    const flat = [];
    for (const wv of webViewSnapshots) {
      const base = flat.length;
      for (const wn of wv.nodes) {
        flat.push({
          ...wn,
          index: base + wn.localIdx,
          parentIndex: wn.localParentIdx >= 0 ? base + wn.localParentIdx : null,
          depth: wn.localDepth,
        });
      }
    }
    return flat;
  }

  const wvNativeNodes = findNativeWebViewNodes(nativeNodes);

  // Match each WebView CDP snapshot to its best native WebView host node
  const hostAttachments = new Map(); // nativeNode.index -> webViewSnapshot[]
  const usedHosts = new Set();

  for (const snap of webViewSnapshots) {
    let bestHost = null;
    let bestScore = -1;
    const sr = snap.screenRect;

    for (const host of wvNativeNodes) {
      if (usedHosts.has(host.index) && wvNativeNodes.length >= webViewSnapshots.length) continue;
      if (!sr) {
        bestHost = host;
        break;
      }
      // Overlap score between CDP target rect and native WebView rect
      const ix1 = Math.max(host.x, sr.x);
      const iy1 = Math.max(host.y, sr.y);
      const ix2 = Math.min(host.x + host.width, sr.x + sr.width);
      const iy2 = Math.min(host.y + host.height, sr.y + sr.height);
      const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
      const union = host.width * host.height + sr.width * sr.height - inter;
      const iou = union > 0 ? inter / union : 0;
      if (iou > bestScore) {
        bestScore = iou;
        bestHost = host;
      }
    }

    if (!bestHost && wvNativeNodes.length > 0) {
      bestHost = wvNativeNodes[0];
    }
    if (!bestHost) {
      bestHost = nativeNodes[0];
    }

    usedHosts.add(bestHost.index);
    let list = hostAttachments.get(bestHost.index);
    if (!list) {
      list = [];
      hostAttachments.set(bestHost.index, list);
    }
    list.push(snap);
  }

  // Identify any existing accessibility children UNDER attached native WebView hosts so we replace them cleanly
  const parentByOrigIdx = new Map();
  for (const n of nativeNodes) parentByOrigIdx.set(n.index, n.parentIndex);

  const attachedHostIndices = new Set(hostAttachments.keys());
  const isInsideAttachedWebViewHost = (n) => {
    // Only strip descendants of actual WebView nodes (not if we fell back to root DecorView)
    let p = n.parentIndex;
    let guard = 0;
    while (p !== null && p !== undefined && guard++ < 64) {
      if (attachedHostIndices.has(p) && wvNativeNodes.some((w) => w.index === p)) {
        return true;
      }
      p = parentByOrigIdx.get(p);
    }
    return false;
  };

  // Rebuild unified tree with clean sequential indices
  const out = [];
  const origToNewIdx = new Map();

  for (const n of nativeNodes) {
    if (isInsideAttachedWebViewHost(n)) continue;
    const newIdx = out.length;
    origToNewIdx.set(n.index, newIdx);
    const mappedParent =
      n.parentIndex !== null && n.parentIndex !== undefined && origToNewIdx.has(n.parentIndex)
        ? origToNewIdx.get(n.parentIndex)
        : null;
    const snaps = hostAttachments.get(n.index);
    const cloned = {
      ...n,
      index: newIdx,
      parentIndex: mappedParent,
      ...(snaps
        ? {
            hasWebViewDom: true,
            webUrl: snaps[0]?.pageUrl || undefined,
            webTitle: snaps[0]?.pageTitle || undefined,
          }
        : {}),
    };
    out.push(cloned);

    if (snaps) {
      for (const snap of snaps) {
        // Prefer Chromium's exact `getLocationOnScreen()` rect from CDP `/json/list`
        // (accurate even when the WebView is inside a scrolled/translated native container).
        const hostRect =
          snap.screenRect && snap.screenRect.width > 0 && snap.screenRect.height > 0
            ? snap.screenRect
            : wvNativeNodes.some((w) => w.index === n.index)
              ? { x: n.x, y: n.y, width: n.width, height: n.height }
              : { x: 0, y: 0, width: 1080, height: 2400 };
        const scaleX = snap.vw > 0 ? hostRect.width / snap.vw : snap.dpr || 1;
        const scaleY = snap.vh > 0 ? hostRect.height / snap.vh : snap.dpr || scaleX;
        const baseIdx = out.length;
        const baseDepth = (cloned.depth || 0) + 1;

        for (const wn of snap.nodes) {
          const px = Math.round(hostRect.x + wn.cssX * scaleX);
          const py = Math.round(hostRect.y + wn.cssY * scaleY);
          const pw = Math.max(1, Math.round(wn.cssW * scaleX));
          const ph = Math.max(1, Math.round(wn.cssH * scaleY));

          out.push({
            index: baseIdx + wn.localIdx,
            parentIndex: wn.localParentIdx >= 0 ? baseIdx + wn.localParentIdx : newIdx,
            depth: baseDepth + wn.localDepth,
            source: "webview",
            webTargetId: snap.targetId || undefined,
            domRef: wn.localIdx,
            role: `<${wn.tag}>`,
            tagName: wn.tag,
            className: `<${wn.tag}>`,
            webClasses: wn.webClasses || undefined,
            id: wn.id || undefined,
            shortId: wn.id || undefined,
            testId: wn.testId || undefined,
            label: wn.text || wn.ariaLabel || wn.placeholder || wn.value || undefined,
            text: wn.text || undefined,
            contentDesc: wn.ariaLabel || undefined,
            ariaRole: wn.ariaRole || undefined,
            href: wn.href || undefined,
            src: wn.src || undefined,
            hint: wn.placeholder || undefined,
            placeholder: wn.placeholder || undefined,
            value: wn.value || undefined,
            inputType: wn.inputType || undefined,
            css: wn.css || undefined,
            webUrl: snap.pageUrl || undefined,
            clickable: wn.clickable,
            longClickable: false,
            enabled: !wn.disabled,
            scrollable: wn.scrollable,
            checkable: wn.tag === "input" && (wn.inputType === "checkbox" || wn.inputType === "radio"),
            checked: wn.checked,
            focused: wn.focused,
            selected: wn.selected,
            x: px,
            y: py,
            width: pw,
            height: ph,
            cx: Math.round(px + pw / 2),
            cy: Math.round(py + ph / 2),
          });
        }
      }
    }
  }

  return out;
}

export class AndroidLayoutInspector {
  constructor(androidManager, { onEnriched = null } = {}) {
    this.android = androidManager;
    this.onEnriched = onEnriched;

    // Warm `adb forward` pool: `${serial}:${socketName}` -> { serial, socketName, port, lastUsed, timer }
    this.forwardPool = new Map();
    // Warm CDP WebSocket pool: `wsUrl` -> { ws, nextId, pending: Map, lastUsed, timer }
    this.wsPool = new Map();
    // Active WebView target mapping: `${serial}:${targetId}` -> wsUrl (for live CSS tweaks)
    this.webTargetWs = new Map();
    // Cached enriched native `uiautomator` trees: `${serial}:${nativeSig}` -> { parsed, ts }
    this.enrichedNativeCache = new Map();
    // Latest ready enriched full payload per serial (so UI fetches in <2ms on WS notification)
    this.latestEnriched = new Map(); // serial -> { enrichToken, payload, ts }
    // Single-flight lock per serial for slow `uiautomator` calls
    this.uiaInFlight = new Map(); // serial -> Promise
    this.latestTokenBySerial = new Map(); // serial -> number
    this._tokenSeq = 0;
  }

  // ── Warm WebView CDP Connection Pool ───────────────────────────────────────

  async _ensureForwardPort(serial, socketName) {
    const key = `${serial}:${socketName}`;
    const existing = this.forwardPool.get(key);
    if (existing) {
      existing.lastUsed = Date.now();
      this._resetForwardTimer(key, existing);
      return existing.port;
    }

    const { stdout } = await this.android.adb(
      serial,
      ["forward", "tcp:0", `localabstract:${socketName}`],
      { timeout: 4000 }
    );
    const port = Number(String(stdout || "").trim());
    if (!Number.isFinite(port) || port <= 0) {
      throw new Error(`Invalid forwarded port for ${socketName}`);
    }
    const entry = { serial, socketName, port, lastUsed: Date.now(), timer: null };
    this.forwardPool.set(key, entry);
    this._resetForwardTimer(key, entry);
    return port;
  }

  _resetForwardTimer(key, entry) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      this._dropForward(key).catch(() => {});
    }, CDP_FORWARD_IDLE_MS);
    if (entry.timer.unref) entry.timer.unref();
  }

  async _dropForward(key) {
    const entry = this.forwardPool.get(key);
    if (!entry) return;
    this.forwardPool.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    // Drop any WS connections on that local port
    const prefix = `ws://127.0.0.1:${entry.port}/`;
    const prefixLocal = `ws://localhost:${entry.port}/`;
    for (const [url, conn] of this.wsPool.entries()) {
      if (url.startsWith(prefix) || url.startsWith(prefixLocal)) {
        this._closeWsConn(url, conn);
      }
    }
    await this.android.adb(entry.serial, ["forward", "--remove", `tcp:${entry.port}`], { timeout: 2000 }).catch(() => {});
  }

  _closeWsConn(url, conn) {
    this.wsPool.delete(url);
    if (conn.timer) clearTimeout(conn.timer);
    for (const p of conn.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("WebView CDP socket closed"));
    }
    conn.pending.clear();
    try {
      conn.ws.close();
    } catch {
      // ignore
    }
  }

  async _getWarmWs(wsUrl, timeoutMs = 2000) {
    const existing = this.wsPool.get(wsUrl);
    if (existing && existing.ws.readyState === WebSocket.OPEN) {
      existing.lastUsed = Date.now();
      this._resetWsTimer(wsUrl, existing);
      return existing;
    }
    if (existing) this._closeWsConn(wsUrl, existing);

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { handshakeTimeout: timeoutMs });
      const conn = { ws, nextId: 1, pending: new Map(), lastUsed: Date.now(), timer: null };
      let settled = false;

      const openTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.terminate(); } catch {}
        reject(new Error("WebView CDP WS connect timeout"));
      }, timeoutMs);

      ws.once("open", () => {
        if (settled) return;
        settled = true;
        clearTimeout(openTimer);
        this.wsPool.set(wsUrl, conn);
        this._resetWsTimer(wsUrl, conn);
        resolve(conn);
      });

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8"));
          if (msg.id && conn.pending.has(msg.id)) {
            const p = conn.pending.get(msg.id);
            conn.pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error.message || "CDP error"));
            else p.resolve(msg.result);
          }
        } catch {
          // ignore
        }
      });

      ws.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(openTimer);
          reject(err);
        } else {
          this._closeWsConn(wsUrl, conn);
        }
      });

      ws.on("close", () => {
        if (this.wsPool.get(wsUrl) === conn) {
          this._closeWsConn(wsUrl, conn);
        }
      });
    });
  }

  _resetWsTimer(wsUrl, conn) {
    if (conn.timer) clearTimeout(conn.timer);
    conn.timer = setTimeout(() => {
      this._closeWsConn(wsUrl, conn);
    }, CDP_WS_IDLE_MS);
    if (conn.timer.unref) conn.timer.unref();
  }

  async _sendCdp(wsUrl, method, params = {}, timeoutMs = 2500) {
    const conn = await this._getWarmWs(wsUrl, 2000);
    const id = conn.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(new Error(`CDP ${method} timed out`));
      }, timeoutMs);
      conn.pending.set(id, { resolve, reject, timer });
      try {
        conn.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        conn.pending.delete(id);
        this._closeWsConn(wsUrl, conn);
        reject(err);
      }
    });
  }

  _pickRelevantSockets(unixText, foregroundPid, foregroundPkg) {
    const sockets = new Set();
    for (const line of String(unixText || "").split(/\r?\n/)) {
      const m = line.match(/@((?:webview_devtools_remote_\d+|chrome_devtools_remote\S*))/);
      if (m) sockets.add(m[1]);
    }
    if (sockets.size === 0) return [];

    const all = [...sockets];
    // 1. Exact PID match for foreground app's WebView (highest priority)
    if (foregroundPid) {
      const exact = `webview_devtools_remote_${foregroundPid}`;
      if (sockets.has(exact)) return [exact];
    }
    // 2. Chrome / Chromium / Custom Tab when foreground app is a browser
    if (foregroundPkg && CHROME_PKG_RE.test(foregroundPkg)) {
      const chromeSocks = all.filter((s) => s.startsWith("chrome_devtools_remote"));
      if (chromeSocks.length > 0) return chromeSocks;
    }
    // 3. Fallback: if foreground app has a WebView node in its View Hierarchy, probe active webview sockets
    return all.filter((s) => s.startsWith("webview_devtools_remote_")).slice(0, 2);
  }

  async _captureWebViewSnapshots(serial, socketNames) {
    if (!socketNames || socketNames.length === 0) return [];

    const captureSocket = async (socketName) => {
      let port;
      try {
        port = await this._ensureForwardPort(serial, socketName);
      } catch {
        return [];
      }

      let targets;
      try {
        targets = await httpGetJson(`http://127.0.0.1:${port}/json/list`, 1000);
      } catch {
        // Stale forward port (e.g. app restarted with same PID or adbd reset) -> recreate once
        await this._dropForward(`${serial}:${socketName}`).catch(() => {});
        try {
          port = await this._ensureForwardPort(serial, socketName);
          targets = await httpGetJson(`http://127.0.0.1:${port}/json/list`, 1000);
        } catch {
          return [];
        }
      }

      if (!Array.isArray(targets) || targets.length === 0) return [];

      const visiblePages = targets.filter((t) => {
        if (t.type !== "page" || !t.webSocketDebuggerUrl) return false;
        let desc = {};
        try {
          desc = JSON.parse(t.description || "{}");
        } catch {
          // ignore
        }
        if (desc.empty === true || desc.visible === false) return false;
        if (desc.width === 0 || desc.height === 0) return false;
        return true;
      });

      const pageList = visiblePages.length > 0 ? visiblePages.slice(0, 3) : [];
      const snapshots = await Promise.all(
        pageList.map(async (t) => {
          let desc = {};
          try {
            desc = JSON.parse(t.description || "{}");
          } catch {
            // ignore
          }
          const wsUrl = String(t.webSocketDebuggerUrl).replace(/^ws:\/\/localhost(?=[:/])/i, "ws://127.0.0.1");
          if (t.id) {
            this.webTargetWs.set(`${serial}:${t.id}`, wsUrl);
          }
          try {
            const evalRes = await this._sendCdp(
              wsUrl,
              "Runtime.evaluate",
              {
                expression: WEBVIEW_DOM_WALKER_EXPR,
                returnByValue: true,
                awaitPromise: false,
                silent: true,
              },
              2200
            );
            const val = evalRes?.result?.value;
            if (!val || !Array.isArray(val.nodes)) return null;

            const nodes = val.nodes.map((row) => {
              const css = {};
              if (row[25]) css.display = row[25];
              if (row[26]) css.fontSize = row[26];
              if (row[27]) css.color = row[27];
              if (row[28]) css.backgroundColor = row[28];

              return {
                localIdx: row[0],
                localParentIdx: row[1],
                localDepth: row[2],
                tag: row[3],
                id: row[4] || "",
                webClasses: row[5] || "",
                text: row[6] || "",
                ariaLabel: row[7] || "",
                ariaRole: row[8] || "",
                testId: row[9] || "",
                href: row[10] || "",
                src: row[11] || "",
                placeholder: row[12] || "",
                value: row[13] || "",
                inputType: row[14] || "",
                clickable: row[15] === 1,
                scrollable: row[16] === 1,
                checked: row[17] === 1,
                selected: row[18] === 1,
                focused: row[19] === 1,
                disabled: row[20] === 1,
                cssX: row[21],
                cssY: row[22],
                cssW: row[23],
                cssH: row[24],
                css: Object.keys(css).length > 0 ? css : null,
              };
            });

            const screenRect =
              Number.isFinite(desc.width) && desc.width > 0 && Number.isFinite(desc.height) && desc.height > 0
                ? {
                    x: Number(desc.screenX) || 0,
                    y: Number(desc.screenY) || 0,
                    width: Number(desc.width),
                    height: Number(desc.height),
                  }
                : null;

            return {
              socketName,
              targetId: t.id,
              pageUrl: val.pageUrl || t.url || "",
              pageTitle: val.pageTitle || t.title || "",
              dpr: Number(val.dpr) || 1,
              vw: Number(val.vw) || 1,
              vh: Number(val.vh) || 1,
              truncated: Boolean(val.truncated),
              screenRect,
              nodes,
            };
          } catch {
            return null;
          }
        })
      );

      return snapshots.filter(Boolean);
    };

    const nested = await Promise.all(socketNames.map(captureSocket));
    return nested.flat();
  }

  // ── Fast Combined Native + Socket Probe ────────────────────────────────────

  async _probeTopAndSockets(serial) {
    const cmd =
      'echo "===AGY_UNIX==="; grep -E "webview_devtools_remote|chrome_devtools_remote" /proc/net/unix 2>/dev/null || true; echo "===AGY_TOP==="; dumpsys activity top 2>/dev/null';
    const { stdout } = await this.android.adb(serial, ["shell", cmd], { timeout: 6000 });
    const markerTop = stdout.indexOf("===AGY_TOP===");
    const unixText = markerTop !== -1 ? stdout.slice(0, markerTop) : "";
    const topText = markerTop !== -1 ? stdout.slice(markerTop + "===AGY_TOP===".length) : stdout;
    return { unixText, topText };
  }

  // ── Single-Flight Fast uiautomator Dump (`/dev/tty` first, zero disk I/O) ─

  async _runUiAutomatorDump(serial, display) {
    if (this.uiaInFlight.has(serial)) {
      return this.uiaInFlight.get(serial);
    }

    const work = (async () => {
      let xml = "";
      try {
        // Direct `/dev/tty` via `exec-out` skips `/sdcard/` disk write + `cat` + `rm`
        const { stdout } = await this.android.adb(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"], {
          timeout: 14_000,
        });
        if (stdout && stdout.includes("<hierarchy")) {
          xml = stdout;
        }
      } catch {
        // fallback below
      }
      if (!xml) {
        const { stdout } = await this.android.adb(
          serial,
          [
            "shell",
            "uiautomator dump /sdcard/.agy_ui_dump.xml >/dev/null 2>&1 && cat /sdcard/.agy_ui_dump.xml && rm -f /sdcard/.agy_ui_dump.xml",
          ],
          { timeout: 14_000 }
        );
        xml = stdout;
      }
      return this.android.parseUiAutomatorXml(xml, display);
    })();

    this.uiaInFlight.set(serial, work);
    try {
      return await work;
    } finally {
      if (this.uiaInFlight.get(serial) === work) {
        this.uiaInFlight.delete(serial);
      }
    }
  }

  _getCachedEnrichedNative(serial, nativeSig) {
    if (!nativeSig) return null;
    const key = `${serial}:${nativeSig}`;
    const entry = this.enrichedNativeCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.ts > ENRICH_CACHE_TTL_MS) {
      this.enrichedNativeCache.delete(key);
      return null;
    }
    return entry.parsed;
  }

  _setCachedEnrichedNative(serial, nativeSig, parsed) {
    if (!nativeSig || !parsed) return;
    const key = `${serial}:${nativeSig}`;
    this.enrichedNativeCache.set(key, { parsed, ts: Date.now() });
    if (this.enrichedNativeCache.size > ENRICH_CACHE_MAX) {
      const oldestKey = this.enrichedNativeCache.keys().next().value;
      if (oldestKey) this.enrichedNativeCache.delete(oldestKey);
    }
  }

  // ── Public Unified Inspect Entrypoint ──────────────────────────────────────

  /**
   * High-speed hybrid inspect.
   *
   * Strategies:
   *  - `"hybrid"` (default for UI Inspector): Returns in ~40-90ms using `dumpsys activity top`
   *    + live WebView CDP DOM (reusing cached native AX enrichment if native shell didn't change!),
   *    and kicks off non-blocking background AX enrichment only when needed.
   *  - `"cached_enriched"`: Instant (<2ms) read of the just-completed Stage 2 enriched snapshot.
   *  - `"full_wait"` (default for AI agent `describe_ui`): Waits for complete native AX + live
   *    WebView CDP DOM (still ~40ms on native cache hit, and skips slow WebView AX traversal!).
   */
  async inspect(serial, { mode = "full", strategy = "hybrid", x, y } = {}) {
    const t0 = performance.now();

    if (strategy === "cached_enriched") {
      const latest = this.latestEnriched.get(serial);
      if (latest && Date.now() - latest.ts < 30_000) {
        return latest.payload;
      }
      // Fall through to normal hybrid if cache expired
    }

    if (mode === "raw") {
      const display = await this.android.getDisplayInfo(serial, { forceRefresh: false });
      const { stdout } = await this.android.adb(serial, ["exec-out", "uiautomator", "dump", "/dev/tty"], {
        timeout: 15_000,
      });
      return { mode, display, xml: stdout };
    }

    // Step 1: Run cached display info + combined `dumpsys activity top` + `/proc/net/unix` in PARALLEL!
    const [display, probe] = await Promise.all([
      this.android.getDisplayInfo(serial, { forceRefresh: false }),
      this._probeTopAndSockets(serial).catch(() => ({ unixText: "", topText: "" })),
    ]);

    const topParsed = parseDumpsysActivityTop(probe.topText, display);
    const candidateSockets = this._pickRelevantSockets(
      probe.unixText,
      topParsed?.pid || null,
      topParsed?.appPackage || null
    );

    // Only probe WebView CDP if foreground PID matches a devtools socket, OR a WebView node is visible,
    // OR foreground app is a browser
    const shouldProbeWebView =
      candidateSockets.length > 0 &&
      (Boolean(topParsed?.pid && candidateSockets.includes(`webview_devtools_remote_${topParsed.pid}`)) ||
        Boolean(topParsed?.hasWebViewNode) ||
        Boolean(topParsed?.appPackage && CHROME_PKG_RE.test(topParsed.appPackage)));

    const webViewSnapshots = shouldProbeWebView
      ? await this._captureWebViewSnapshots(serial, candidateSockets)
      : [];
    const hasLiveWebView = webViewSnapshots.length > 0;
    const webNodeCount = webViewSnapshots.reduce((sum, s) => sum + s.nodes.length, 0);

    // Check if we already have an enriched native `uiautomator` snapshot for this exact native view signature!
    const cachedEnriched = topParsed ? this._getCachedEnrichedNative(serial, topParsed.nativeSig) : null;

    if (cachedEnriched) {
      const mergedNodes = hasLiveWebView
        ? stitchWebViewsIntoNativeTree(cachedEnriched.allNodes, webViewSnapshots)
        : cachedEnriched.allNodes;
      const elapsedMs = Math.round(performance.now() - t0);
      return this._formatResult({
        mode,
        x,
        y,
        display,
        appPackage: topParsed?.appPackage || cachedEnriched.appPackage,
        allNodes: mergedNodes,
        inspectMeta: {
          source: hasLiveWebView ? "hybrid-cdp" : "ax-cached",
          enriched: true,
          enrichmentPending: false,
          webViewCount: webViewSnapshots.length,
          webNodeCount,
          elapsedMs,
        },
      });
    }

    // Strategy = "full_wait" (used by AI agents) OR fallback when `dumpsys activity top` returned nothing
    if (strategy === "full_wait" || !topParsed) {
      try {
        const axParsed = await this._runUiAutomatorDump(serial, display);
        if (topParsed?.nativeSig) {
          this._setCachedEnrichedNative(serial, topParsed.nativeSig, axParsed);
        }
        const mergedNodes = hasLiveWebView
          ? stitchWebViewsIntoNativeTree(axParsed.allNodes, webViewSnapshots)
          : axParsed.allNodes;
        const elapsedMs = Math.round(performance.now() - t0);
        return this._formatResult({
          mode,
          x,
          y,
          display,
          appPackage: topParsed?.appPackage || axParsed.appPackage,
          allNodes: mergedNodes,
          inspectMeta: {
            source: hasLiveWebView ? "hybrid-cdp" : "uiautomator",
            enriched: true,
            enrichmentPending: false,
            webViewCount: webViewSnapshots.length,
            webNodeCount,
            elapsedMs,
          },
        });
      } catch (err) {
        if (!topParsed) throw err;
        // If uiautomator failed (e.g. idle timeout on animated WebView!), STILL return our fast hybrid tree!
      }
    }

    // Strategy = "hybrid": Return INSTANTLY (~45-90ms) with `dumpsys` native views + live WebView CDP DOM!
    const fastNodes = hasLiveWebView
      ? stitchWebViewsIntoNativeTree(topParsed.nodes, webViewSnapshots)
      : topParsed.nodes;
    const elapsedMs = Math.round(performance.now() - t0);

    // Decide whether Stage 2 background AX enrichment adds value (e.g. native TextView text / Compose semantics)
    const needsEnrichment = Boolean(topParsed.hasNativeTextLike || topParsed.hasCompose || !hasLiveWebView);
    let enrichToken = null;

    if (needsEnrichment) {
      enrichToken = ++this._tokenSeq;
      this.latestTokenBySerial.set(serial, enrichToken);
      this._scheduleBackgroundEnrichment({
        serial,
        display,
        nativeSig: topParsed.nativeSig,
        appPackage: topParsed.appPackage,
        candidateSockets: shouldProbeWebView ? candidateSockets : [],
        fallbackWebSnapshots: webViewSnapshots,
        enrichToken,
        mode,
      });
    }

    return this._formatResult({
      mode,
      x,
      y,
      display,
      appPackage: topParsed.appPackage,
      allNodes: fastNodes,
      inspectMeta: {
        source: hasLiveWebView ? "hybrid-cdp" : "native-fast",
        enriched: !needsEnrichment,
        enrichmentPending: needsEnrichment,
        enrichToken,
        webViewCount: webViewSnapshots.length,
        webNodeCount,
        elapsedMs,
      },
    });
  }

  _scheduleBackgroundEnrichment({
    serial,
    display,
    nativeSig,
    appPackage,
    candidateSockets,
    fallbackWebSnapshots,
    enrichToken,
    mode,
  }) {
    const tBg = performance.now();
    this._runUiAutomatorDump(serial, display)
      .then(async (axParsed) => {
        if (!axParsed?.allNodes?.length) return;
        this._setCachedEnrichedNative(serial, nativeSig, axParsed);

        // Ignore push if user already triggered a newer inspect
        if (this.latestTokenBySerial.get(serial) !== enrichToken) return;

        // Refresh live WebView CDP DOM in ~12ms if a WebView was active so DOM stays 100% up-to-date
        let webSnaps = fallbackWebSnapshots;
        if (candidateSockets.length > 0) {
          const fresh = await this._captureWebViewSnapshots(serial, candidateSockets).catch(() => []);
          if (fresh.length > 0) webSnaps = fresh;
        }

        const hasLiveWebView = webSnaps.length > 0;
        const mergedNodes = hasLiveWebView
          ? stitchWebViewsIntoNativeTree(axParsed.allNodes, webSnaps)
          : axParsed.allNodes;

        const payload = this._formatResult({
          mode,
          display,
          appPackage: appPackage || axParsed.appPackage,
          allNodes: mergedNodes,
          inspectMeta: {
            source: hasLiveWebView ? "hybrid-cdp" : "uiautomator",
            enriched: true,
            enrichmentPending: false,
            enrichToken,
            webViewCount: webSnaps.length,
            webNodeCount: webSnaps.reduce((s, w) => s + w.nodes.length, 0),
            elapsedMs: Math.round(performance.now() - tBg),
          },
        });

        this.latestEnriched.set(serial, { enrichToken, payload, ts: Date.now() });
        this.onEnriched?.({
          serial,
          enrichToken,
          nativeSig,
          source: payload.inspectMeta.source,
          elementCount: payload.elementCount,
        });
      })
      .catch(() => {
        // Silent — user already has the fast Stage 1 tree!
      });
  }

  _formatResult({ mode, x, y, display, appPackage, allNodes, inspectMeta }) {
    const compact = allNodes.filter(
      (n) =>
        n.text ||
        n.contentDesc ||
        n.hint ||
        n.placeholder ||
        n.id ||
        n.testId ||
        n.href ||
        n.clickable ||
        n.scrollable ||
        n.checkable ||
        n.focused ||
        /EditText|Button|ImageButton|Switch|CheckBox|RadioButton|Tab|WebView|input|select|textarea|a|img/i.test(n.role || "")
    );
    const effectiveCompact = compact.length > 0 ? compact : allNodes;

    if (mode === "point" && x !== undefined && y !== undefined) {
      const px = Number(x);
      const py = Number(y);
      const hits = effectiveCompact
        .filter((el) => px >= el.x && px <= el.x + el.width && py >= el.y && py <= el.y + el.height)
        .sort((a, b) => a.width * a.height - b.width * b.height || b.depth - a.depth);
      return {
        mode: "point",
        display,
        point: { x: px, y: py },
        element: hits[0] || null,
        ancestors: hits.slice(1, 6),
        inspectMeta,
      };
    }

    if (mode === "full") {
      return {
        mode: "full",
        appPackage,
        display,
        elementCount: allNodes.length,
        elements: allNodes,
        inspectMeta,
      };
    }

    return {
      mode: "compact",
      appPackage,
      display,
      elementCount: effectiveCompact.length,
      elements: effectiveCompact,
      inspectMeta,
    };
  }

  // ── Live WebView CSS Tweak + WCAG Contrast (CDP) ─────────────────────────

  async getWebViewStyles(serial, { targetId, domRef } = {}) {
    const wsUrl = this.webTargetWs.get(`${serial}:${targetId}`);
    if (!wsUrl) {
      throw new Error("WebView CDP session expired — refresh Inspector first.");
    }
    const idx = Number(domRef);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error("Invalid WebView element reference.");
    }

    const expr = `(() => {
      const refs = window.__agyInspRefs;
      const el = Array.isArray(refs) ? refs[${idx}] : null;
      if (!el || !el.isConnected) return { ok: false, error: "Element detached — refresh Inspector" };
      const PROPS = [
        ["padding", "padding"],
        ["margin", "margin"],
        ["gap", "gap"],
        ["fontSize", "font-size"],
        ["borderRadius", "border-radius"],
        ["color", "color"],
        ["backgroundColor", "background-color"],
        ["opacity", "opacity"]
      ];
      const st = getComputedStyle(el);
      const computed = {};
      for (const [jsProp] of PROPS) computed[jsProp] = st[jsProp] || "";

      // Parse rgb/rgba and resolve effective opaque background by walking ancestors
      const parseRgba = (str) => {
        const m = String(str || "").match(/rgba?\\((\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?)(?:,\\s*(\\d+(?:\\.\\d+)?))?\\)/i);
        if (!m) return null;
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
      };
      const blend = (fg, bg) => {
        const a = fg[3];
        return [
          fg[0] * a + bg[0] * (1 - a),
          fg[1] * a + bg[1] * (1 - a),
          fg[2] * a + bg[2] * (1 - a),
          1,
        ];
      };
      const bgStack = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const c = parseRgba(getComputedStyle(cur).backgroundColor);
        if (c && c[3] > 0.01) {
          bgStack.push(c);
          if (c[3] >= 0.99) break;
        }
        cur = cur.parentElement;
      }
      let effBg = [255, 255, 255, 1];
      for (let i = bgStack.length - 1; i >= 0; i--) effBg = blend(bgStack[i], effBg);
      const fgRaw = parseRgba(st.color);
      let wcag = null;
      if (fgRaw) {
        const fg = fgRaw[3] < 0.99 ? blend(fgRaw, effBg) : fgRaw;
        const lum = (rgb) => {
          const [r, g, b] = rgb.slice(0, 3).map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const l1 = lum(fg), l2 = lum(effBg);
        const ratio = Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
        const fontSizePx = parseFloat(st.fontSize) || 14;
        const isBold = (parseInt(st.fontWeight, 10) || 400) >= 700;
        const isLarge = fontSizePx >= 18.66 && isBold || fontSizePx >= 24;
        const grade = ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : (isLarge && ratio >= 3) ? "AA Large" : "Fail";
        wcag = { ratio, grade };
      }

      const store = window.__agyOrigStyles instanceof WeakMap ? window.__agyOrigStyles : null;
      const rec = store ? store.get(el) : null;
      const diff = [];
      if (rec) {
        for (const [jsProp, cssProp] of PROPS) {
          if (rec.overrides && rec.overrides[jsProp] !== undefined && rec.overrides[jsProp] !== "") {
            const before = rec.origComputed[jsProp] || "";
            const after = computed[jsProp] || rec.overrides[jsProp];
            if (before !== after) diff.push({ prop: jsProp, cssProp, before, after });
          }
        }
      }
      return {
        ok: true,
        computed,
        original: rec ? rec.origComputed : computed,
        overrides: rec ? rec.overrides : {},
        diff,
        wcag,
      };
    })()`;

    const res = await this._sendCdp(
      wsUrl,
      "Runtime.evaluate",
      { expression: expr, returnByValue: true, awaitPromise: false, silent: true },
      2500
    );
    const val = res?.result?.value;
    if (!val?.ok) throw new Error(val?.error || "Failed to read WebView CSS styles");
    return val;
  }

  async applyWebViewCss(serial, { targetId, domRef, styles = {}, reset = false } = {}) {
    const wsUrl = this.webTargetWs.get(`${serial}:${targetId}`);
    if (!wsUrl) {
      throw new Error("WebView CDP session expired — refresh Inspector first.");
    }
    const idx = Number(domRef);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error("Invalid WebView element reference.");
    }

    const ALLOWED = new Set([
      "padding",
      "margin",
      "gap",
      "fontSize",
      "borderRadius",
      "color",
      "backgroundColor",
      "opacity",
    ]);
    const sanitized = {};
    if (styles && typeof styles === "object") {
      for (const [k, v] of Object.entries(styles)) {
        if (!ALLOWED.has(k)) continue;
        sanitized[k] = String(v ?? "").trim().slice(0, 80);
      }
    }

    const payloadJson = JSON.stringify({ sanitized, reset: Boolean(reset) });
    const expr = `(() => {
      const { sanitized, reset } = ${payloadJson};
      const refs = window.__agyInspRefs;
      const el = Array.isArray(refs) ? refs[${idx}] : null;
      if (!el || !el.isConnected) return { ok: false, error: "Element detached — refresh Inspector" };
      const PROPS = [
        ["padding", "padding"],
        ["margin", "margin"],
        ["gap", "gap"],
        ["fontSize", "font-size"],
        ["borderRadius", "border-radius"],
        ["color", "color"],
        ["backgroundColor", "background-color"],
        ["opacity", "opacity"]
      ];
      if (!(window.__agyOrigStyles instanceof WeakMap)) {
        window.__agyOrigStyles = new WeakMap();
      }
      let rec = window.__agyOrigStyles.get(el);
      if (!rec) {
        const st0 = getComputedStyle(el);
        const origInline = {};
        const origComputed = {};
        for (const [jsProp] of PROPS) {
          origInline[jsProp] = el.style[jsProp] || "";
          origComputed[jsProp] = st0[jsProp] || "";
        }
        rec = { origInline, origComputed, overrides: {} };
        window.__agyOrigStyles.set(el, rec);
      }

      if (reset) {
        for (const [jsProp] of PROPS) {
          el.style[jsProp] = rec.origInline[jsProp] || "";
        }
        rec.overrides = {};
      } else {
        for (const [jsProp, val] of Object.entries(sanitized)) {
          if (val === "") {
            el.style[jsProp] = rec.origInline[jsProp] || "";
            delete rec.overrides[jsProp];
          } else {
            el.style[jsProp] = val;
            rec.overrides[jsProp] = val;
          }
        }
      }

      const st = getComputedStyle(el);
      const computed = {};
      const diff = [];
      for (const [jsProp, cssProp] of PROPS) {
        computed[jsProp] = st[jsProp] || "";
        if (rec.overrides[jsProp] !== undefined && rec.overrides[jsProp] !== "") {
          const before = rec.origComputed[jsProp] || "";
          const after = computed[jsProp] || rec.overrides[jsProp];
          if (before !== after) diff.push({ prop: jsProp, cssProp, before, after });
        }
      }

      // Recompute WCAG contrast
      const parseRgba = (str) => {
        const m = String(str || "").match(/rgba?\\((\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?),\\s*(\\d+(?:\\.\\d+)?)(?:,\\s*(\\d+(?:\\.\\d+)?))?\\)/i);
        if (!m) return null;
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
      };
      const blend = (fg, bg) => {
        const a = fg[3];
        return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
      };
      const bgStack = [];
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const c = parseRgba(getComputedStyle(cur).backgroundColor);
        if (c && c[3] > 0.01) {
          bgStack.push(c);
          if (c[3] >= 0.99) break;
        }
        cur = cur.parentElement;
      }
      let effBg = [255, 255, 255, 1];
      for (let i = bgStack.length - 1; i >= 0; i--) effBg = blend(bgStack[i], effBg);
      const fgRaw = parseRgba(st.color);
      let wcag = null;
      if (fgRaw) {
        const fg = fgRaw[3] < 0.99 ? blend(fgRaw, effBg) : fgRaw;
        const lum = (rgb) => {
          const [r, g, b] = rgb.slice(0, 3).map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const l1 = lum(fg), l2 = lum(effBg);
        const ratio = Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100;
        const fontSizePx = parseFloat(st.fontSize) || 14;
        const isBold = (parseInt(st.fontWeight, 10) || 400) >= 700;
        const isLarge = fontSizePx >= 18.66 && isBold || fontSizePx >= 24;
        const grade = ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : (isLarge && ratio >= 3) ? "AA Large" : "Fail";
        wcag = { ratio, grade };
      }

      return { ok: true, computed, original: rec.origComputed, overrides: rec.overrides, diff, wcag };
    })()`;

    const res = await this._sendCdp(
      wsUrl,
      "Runtime.evaluate",
      { expression: expr, returnByValue: true, awaitPromise: false, silent: true },
      2500
    );
    const val = res?.result?.value;
    if (!val?.ok) throw new Error(val?.error || "Failed to apply WebView CSS");
    return val;
  }

  invalidateSerial(serial) {
    for (const key of [...this.enrichedNativeCache.keys()]) {
      if (key.startsWith(`${serial}:`)) this.enrichedNativeCache.delete(key);
    }
    for (const key of [...this.webTargetWs.keys()]) {
      if (key.startsWith(`${serial}:`)) this.webTargetWs.delete(key);
    }
    this.latestEnriched.delete(serial);
  }

  disposeSync() {
    for (const [url, conn] of [...this.wsPool.entries()]) {
      this._closeWsConn(url, conn);
    }
    const adbBin = this.android?.adbBin || "adb";
    for (const [key, entry] of [...this.forwardPool.entries()]) {
      this.forwardPool.delete(key);
      if (entry.timer) clearTimeout(entry.timer);
      try {
        execFileSync(adbBin, ["-s", entry.serial, "forward", "--remove", `tcp:${entry.port}`], {
          timeout: 1500,
          stdio: "ignore",
        });
      } catch {
        // ignore
      }
    }
    this.enrichedNativeCache.clear();
    this.latestEnriched.clear();
  }

  async dispose() {
    for (const [url, conn] of [...this.wsPool.entries()]) {
      this._closeWsConn(url, conn);
    }
    const keys = [...this.forwardPool.keys()];
    await Promise.all(keys.map((k) => this._dropForward(k).catch(() => {})));
    this.enrichedNativeCache.clear();
    this.latestEnriched.clear();
  }
}
