// Shared Mobile Visual Review Pro Engine (AGY Minimal)
// Used identically by both Android Emulator and iOS Simulator MCP App UIs.
//
// Features:
//  1. Floating Action Pill (Comment C | Add to chat ⌘L | CSS S | Tap)
//  2. Inline Comment Composer with Quick Tags + "+ Recent errors" auto-context
//  3. Multi-Pin Visual Review (numbered pins 1, 2, 3... + batch sync/send to AI)
//  4. Figma-style Distance Measure (Alt + hover or Measure toggle -> dp/pt guides)
//  5. Shift-drag Region / Area Comment (crops region + lists enclosed components)
//  6. Live WebView CSS Tweak -> CSS Diff + WCAG Contrast (Android WebView CDP)

import { getNodeBounds, shortNodeRole, shortNodeId, nodePrimaryText, nodeKey } from "./inspector_tree.js";

const QUICK_TAGS = ["Spacing", "Alignment", "Color", "Touch target", "Overflow", "Bug"];

const CSS_TWEAK_FIELDS = [
  { key: "padding", css: "padding", label: "padding", placeholder: "12px 16px" },
  { key: "margin", css: "margin", label: "margin", placeholder: "0px" },
  { key: "gap", css: "gap", label: "gap", placeholder: "8px" },
  { key: "fontSize", css: "font-size", label: "font-size", placeholder: "14px" },
  { key: "borderRadius", css: "border-radius", label: "radius", placeholder: "8px" },
  { key: "opacity", css: "opacity", label: "opacity", placeholder: "1" },
  { key: "color", css: "color", label: "color", placeholder: "#111827", isColor: true },
  { key: "backgroundColor", css: "background-color", label: "bg", placeholder: "transparent", isColor: true },
];

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function truncateText(str, max = 32) {
  const s = String(str ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function rgbToHex(str) {
  const m = String(str || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (!m) return "#888888";
  const hex = (n) => clamp(Number(n) || 0, 0, 255).toString(16).padStart(2, "0");
  return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
}

export function formatMobileDistance(rawVal, platform, display, { compact = false } = {}) {
  const n = Math.round(Math.abs(Number(rawVal) || 0));
  if (platform === "ios") {
    return `${n}pt`;
  }
  const dpi = Number(display?.density) || 420;
  const dp = Math.round((n * 160) / dpi);
  if (compact) return `${dp}dp`;
  return `${dp}dp (${n}px)`;
}

export function formatMobileDims(w, h, platform, display) {
  const rw = Math.round(w || 0);
  const rh = Math.round(h || 0);
  if (platform === "ios") {
    return `${rw}×${rh}pt`;
  }
  const dpi = Number(display?.density) || 420;
  const dw = Math.round((rw * 160) / dpi);
  const dh = Math.round((rh * 160) / dpi);
  return `${dw}×${dh}dp (${rw}×${rh}px)`;
}

/**
 * Computes Figma-style measurement guide lines and gap badges between rect A and rect B
 * (or between rect A and the screen bounds when rectB is null or identical to rectA).
 * All coordinates are in screen logical/pixel units matching `display`.
 */
export function computeMeasureGuides(rectA, rectB, screenRect) {
  if (!rectA || rectA.width <= 0 || rectA.height <= 0) {
    return { lines: [], dashed: [], labels: [], targetRect: null };
  }
  const sr = screenRect && screenRect.width > 0 && screenRect.height > 0
    ? { x: 0, y: 0, width: screenRect.width, height: screenRect.height }
    : { x: 0, y: 0, width: 1080, height: 2400 };

  const a = {
    x1: rectA.x,
    y1: rectA.y,
    x2: rectA.x + rectA.width,
    y2: rectA.y + rectA.height,
    cx: rectA.x + rectA.width / 2,
    cy: rectA.y + rectA.height / 2,
  };

  const sameAsA =
    !rectB ||
    rectB.width <= 0 ||
    rectB.height <= 0 ||
    (Math.abs(rectB.x - rectA.x) <= 1 &&
      Math.abs(rectB.y - rectA.y) <= 1 &&
      Math.abs(rectB.width - rectA.width) <= 1 &&
      Math.abs(rectB.height - rectA.height) <= 1);

  const bRaw = sameAsA ? sr : rectB;
  const b = {
    x1: bRaw.x,
    y1: bRaw.y,
    x2: bRaw.x + bRaw.width,
    y2: bRaw.y + bRaw.height,
    cx: bRaw.x + bRaw.width / 2,
    cy: bRaw.y + bRaw.height / 2,
  };

  const lines = [];
  const dashed = [];
  const labels = [];

  const addSeg = (x1, y1, x2, y2, dist, orientation) => {
    const d = Math.round(Math.abs(dist));
    if (d <= 0) return;
    lines.push({ x1, y1, x2, y2, orientation });
    labels.push({
      x: (x1 + x2) / 2,
      y: (y1 + y2) / 2,
      dist: d,
      orientation,
    });
  };

  const aInsideB = a.x1 >= b.x1 && a.y1 >= b.y1 && a.x2 <= b.x2 && a.y2 <= b.y2;
  const bInsideA = b.x1 >= a.x1 && b.y1 >= a.y1 && b.x2 <= a.x2 && b.y2 <= a.y2;

  if (aInsideB || bInsideA) {
    const inner = aInsideB ? a : b;
    const outer = aInsideB ? b : a;
    addSeg(inner.cx, outer.y1, inner.cx, inner.y1, inner.y1 - outer.y1, "v");
    addSeg(inner.cx, inner.y2, inner.cx, outer.y2, outer.y2 - inner.y2, "v");
    addSeg(outer.x1, inner.cy, inner.x1, inner.cy, inner.x1 - outer.x1, "h");
    addSeg(inner.x2, inner.cy, outer.x2, inner.cy, outer.x2 - inner.x2, "h");
    return { lines, dashed, labels, targetRect: sameAsA ? null : bRaw };
  }

  // Horizontal relationship
  const hOverlapStart = Math.max(a.x1, b.x1);
  const hOverlapEnd = Math.min(a.x2, b.x2);
  const vOverlapStart = Math.max(a.y1, b.y1);
  const vOverlapEnd = Math.min(a.y2, b.y2);

  // Horizontal gap (disjoint on X)
  if (a.x2 <= b.x1) {
    const yMid = vOverlapEnd > vOverlapStart ? (vOverlapStart + vOverlapEnd) / 2 : a.cy;
    addSeg(a.x2, yMid, b.x1, yMid, b.x1 - a.x2, "h");
    if (vOverlapEnd <= vOverlapStart) {
      dashed.push({ x1: b.x1, y1: yMid, x2: b.x1, y2: b.cy });
    }
  } else if (b.x2 <= a.x1) {
    const yMid = vOverlapEnd > vOverlapStart ? (vOverlapStart + vOverlapEnd) / 2 : a.cy;
    addSeg(b.x2, yMid, a.x1, yMid, a.x1 - b.x2, "h");
    if (vOverlapEnd <= vOverlapStart) {
      dashed.push({ x1: b.x2, y1: yMid, x2: b.x2, y2: b.cy });
    }
  }

  // Vertical gap (disjoint on Y)
  if (a.y2 <= b.y1) {
    const xMid = hOverlapEnd > hOverlapStart ? (hOverlapStart + hOverlapEnd) / 2 : a.cx;
    addSeg(xMid, a.y2, xMid, b.y1, b.y1 - a.y2, "v");
    if (hOverlapEnd <= hOverlapStart) {
      dashed.push({ x1: xMid, y1: b.y1, x2: b.cx, y2: b.y1 });
    }
  } else if (b.y2 <= a.y1) {
    const xMid = hOverlapEnd > hOverlapStart ? (hOverlapStart + hOverlapEnd) / 2 : a.cx;
    addSeg(xMid, b.y2, xMid, a.y1, a.y1 - b.y2, "v");
    if (hOverlapEnd <= hOverlapStart) {
      dashed.push({ x1: xMid, y1: b.y2, x2: b.cx, y2: b.y2 });
    }
  }

  // Partially overlapping (both X and Y overlap, neither contains the other)
  if (lines.length === 0) {
    if (Math.abs(a.x1 - b.x1) > 0) {
      addSeg(Math.min(a.x1, b.x1), a.cy, Math.max(a.x1, b.x1), a.cy, a.x1 - b.x1, "h");
    }
    if (Math.abs(a.y1 - b.y1) > 0) {
      addSeg(a.cx, Math.min(a.y1, b.y1), a.cx, Math.max(a.y1, b.y1), a.y1 - b.y1, "v");
    }
  }

  return { lines, dashed, labels, targetRect: sameAsA ? null : bRaw };
}

/**
 * Finds meaningful UI components located inside (or strongly overlapping) a user-drawn region.
 */
export function findNodesInRegion(regionRect, elements, maxItems = 12) {
  if (!regionRect || !Array.isArray(elements) || elements.length === 0) return [];
  const rx1 = regionRect.x;
  const ry1 = regionRect.y;
  const rx2 = regionRect.x + regionRect.width;
  const ry2 = regionRect.y + regionRect.height;

  const hits = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (!el) continue;
    const b = getNodeBounds(el);
    if (b.width <= 0 || b.height <= 0) continue;
    const ix1 = Math.max(rx1, b.x);
    const iy1 = Math.max(ry1, b.y);
    const ix2 = Math.min(rx2, b.x + b.width);
    const iy2 = Math.min(ry2, b.y + b.height);
    if (ix2 <= ix1 || iy2 <= iy1) continue;

    const interArea = (ix2 - ix1) * (iy2 - iy1);
    const elArea = b.width * b.height;
    const centerInside = b.cx >= rx1 && b.cx <= rx2 && b.cy >= ry1 && b.cy <= ry2;
    const overlapRatio = interArea / Math.max(1, elArea);

    if (centerInside || overlapRatio >= 0.45) {
      const hasInfo = Boolean(el.text || el.label || el.id || el.shortId || el.testId || el.contentDesc || el.clickable);
      hits.push({ el, area: elArea, hasInfo, depth: el.depth || 0 });
    }
  }

  hits.sort((a, b) => {
    if (a.hasInfo !== b.hasInfo) return a.hasInfo ? -1 : 1;
    return a.area - b.area || b.depth - a.depth;
  });

  const dedup = new Set();
  const out = [];
  for (const h of hits) {
    const k = nodeKey(h.el);
    if (dedup.has(k)) continue;
    dedup.add(k);
    out.push(h.el);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Estimates dominant background/foreground luminance contrast directly from a cropped canvas data URL
 * (helpful as a lightweight heuristic when inspecting Native views without CSS).
 */
export function buildReviewPinMarkdown(pin, idx, { platform, display, deviceContext } = {}) {
  const platName = platform === "ios" ? "iOS Simulator" : "Android Emulator";
  const devBits = [
    deviceContext?.name,
    deviceContext?.runtime,
    display ? formatMobileDims(display.width, display.height, platform, display) : null,
    deviceContext?.theme ? `${deviceContext.theme} mode` : null,
  ].filter(Boolean);

  const lines = [];
  const tagBadge = pin.tags?.length ? ` ${pin.tags.map((t) => `[${t}]`).join(" ")}` : "";
  lines.push(`### Pin #${idx}: ${pin.title}${tagBadge}`);
  if (pin.comment) {
    lines.push(`> ${pin.comment.replace(/\n/g, "\n> ")}`);
  }
  if (devBits.length > 0) {
    lines.push(`- **Device / Theme**: ${platName} — ${devBits.join(" · ")}`);
  }
  const appBits = [deviceContext?.appName, deviceContext?.screenTitle].filter(Boolean);
  if (appBits.length > 0) {
    lines.push(`- **App / Screen**: ${appBits.join(" · ")}`);
  }

  const b = pin.bounds;
  if (pin.kind === "region") {
    lines.push(
      `- **Selected Region**: \`x=${b.x}, y=${b.y}, ${formatMobileDims(b.width, b.height, platform, display)}\``
    );
    if (Array.isArray(pin.enclosedNodes) && pin.enclosedNodes.length > 0) {
      lines.push(`- **Components Inside Region (${pin.enclosedNodes.length})**:`);
      for (const n of pin.enclosedNodes) {
        const nb = getNodeBounds(n);
        const role = shortNodeRole(n);
        const sid = shortNodeId(n);
        const txt = nodePrimaryText(n);
        const idStr = sid ? `#${sid}` : n.testId ? `[data-testid="${n.testId}"]` : "";
        const txtStr = txt ? ` "${truncateText(txt, 40)}"` : "";
        lines.push(`  - \`${role}${idStr}\`${txtStr} (${formatMobileDims(nb.width, nb.height, platform, display)} @ ${nb.cx},${nb.cy})`);
      }
    }
  } else if (pin.node) {
    const n = pin.node;
    const isWeb = n.source === "webview" && n.tagName;
    if (isWeb) {
      lines.push(`- **WebView Element**: \`<${n.tagName}>\`${n.id ? ` \`#${n.id}\`` : ""}${n.webClasses ? ` \`.${n.webClasses.trim().replace(/\s+/g, ".")}\`` : ""}`);
      if (n.testId) lines.push(`- **data-testid**: \`${n.testId}\``);
      if (n.webUrl) lines.push(`- **WebView URL**: ${n.webUrl}`);
      if (n.href) lines.push(`- **href**: ${n.href}`);
    } else {
      lines.push(`- **Element**: \`${n.className || n.role || "View"}\`${n.id ? ` · id: \`${n.id}\`` : ""}`);
      if (n.packageName) lines.push(`- **Package**: \`${n.packageName}\``);
    }
    const txt = nodePrimaryText(n);
    if (txt) lines.push(`- **Text / Label**: "${txt}"`);
    lines.push(
      `- **Bounds**: \`x=${b.x}, y=${b.y}, ${formatMobileDims(b.width, b.height, platform, display)}\` (center \`${b.cx}, ${b.cy}\`)`
    );
    if (n.css && Object.keys(n.css).length > 0) {
      const cssStr = Object.entries(n.css).map(([k, v]) => `${k}: ${v}`).join("; ");
      lines.push(`- **Computed CSS**: \`${cssStr}\``);
    }
    if (pin.wcag) {
      lines.push(`- **WCAG Contrast**: \`${pin.wcag.ratio}:1 (${pin.wcag.grade})\``);
    }
  }

  if (Array.isArray(pin.cssDiff) && pin.cssDiff.length > 0) {
    lines.push("- **Live CSS Tweak Diff**:");
    lines.push("```diff");
    for (const d of pin.cssDiff) {
      lines.push(`- ${d.cssProp}: ${d.before || "initial"};`);
      lines.push(`+ ${d.cssProp}: ${d.after};`);
    }
    lines.push("```");
  }

  if (pin.recentErrors) {
    const errs = pin.recentErrors;
    if (errs.network?.length > 0) {
      lines.push(`- **Recent Network Errors (${errs.network.length})**:`);
      for (const req of errs.network) {
        lines.push(`  - \`${req.method || "GET"} ${req.status || "ERR"}\` ${req.url || req.path || ""}${req.error ? ` — ${req.error}` : ""}`);
      }
    }
    if (errs.logs?.length > 0) {
      lines.push(`- **Recent Device Log Errors (${errs.logs.length})**:`);
      lines.push("```text");
      for (const lg of errs.logs) {
        lines.push(lg);
      }
      lines.push("```");
    }
  }

  if (pin.snapshotUri) {
    lines.push(`- **Cropped Screenshot**: \`${pin.snapshotUri}\``);
  }

  return lines.join("\n");
}

export function buildReviewBatchMarkdown(pins, ctx) {
  if (!Array.isArray(pins) || pins.length === 0) return "";
  const header = `## Mobile Visual Review (${pins.length} ${pins.length === 1 ? "pin" : "pins"})`;
  const body = pins.map((pin, i) => buildReviewPinMarkdown(pin, i + 1, ctx)).join("\n\n---\n\n");
  return `${header}\n\n${body}`;
}

export function createVisualReviewController({
  platform = "android",
  overlayEl,
  screenFrameEl,
  trayMountEl,
  btnMeasureToggle,
  btnRegionToggle,
  getDisplay,
  getDeviceContext,
  getElements,
  getSelectedNode,
  isInspectorOpen,
  isNodeAttached,
  getRecentErrors,
  cropRectFromCanvas,
  uploadSnapshot,
  onAttachNode,
  onTapNode,
  onSelectNode,
  onClearSelection,
  onPinsChanged,
  onSyncAllToChat,
  onCopyText,
  showToast,
  supportsLiveCss = false,
  getWebViewStyles = null,
  applyWebViewCss = null,
}) {
  const vrState = {
    pins: [], // { id, kind: "node"|"region", title, node, bounds, enclosedNodes, comment, tags, cssDiff, wcag, recentErrors, snapshotUri, snapshotId, thumbDataUrl, createdAt }
    nextPinId: 1,
    activeTarget: null, // { kind: "node"|"region", node?, bounds, enclosedNodes?, title }
    composerOpen: false,
    editingPinId: null,
    composerTags: new Set(),
    includeRecentErrors: false,
    pendingCssDiff: [], // for active node
    pendingWcag: null,
    cssPopoverOpen: false,
    cssNodeKey: null,
    cssData: null,
    cssDebounceTimer: null,
    activePinPopoverId: null,
    altHeld: false,
    measureLocked: false,
    regionLocked: false,
    hoveredNode: null,
    regionDrag: null, // { startX, startY, curX, curY, active }
    suppressNextClick: false,
  };

  // ── 1. Mount Overlay Layers inside overlayEl (SVG Measure, Region Box, Pins) ─
  const svgNS = "http://www.w3.org/2000/svg";
  const measureSvg = document.createElementNS(svgNS, "svg");
  measureSvg.setAttribute("class", "vr-measure-svg hidden");
  measureSvg.setAttribute("aria-hidden", "true");

  const regionBoxEl = document.createElement("div");
  regionBoxEl.className = "vr-region-box hidden";
  const regionBadgeEl = document.createElement("span");
  regionBadgeEl.className = "vr-region-badge";
  regionBoxEl.appendChild(regionBadgeEl);

  const pinsLayerEl = document.createElement("div");
  pinsLayerEl.className = "vr-pins-layer";

  if (overlayEl) {
    overlayEl.appendChild(measureSvg);
    overlayEl.appendChild(regionBoxEl);
    overlayEl.appendChild(pinsLayerEl);
  }

  // ── 2. Mount Viewport-Level Floating Portal on document.body (Never Clips!) ─
  const portalEl = document.createElement("div");
  portalEl.className = "vr-portal";
  document.body.appendChild(portalEl);

  const pillEl = document.createElement("div");
  pillEl.className = "vr-pill hidden";
  portalEl.appendChild(pillEl);

  const composerEl = document.createElement("div");
  composerEl.className = "vr-composer hidden";
  portalEl.appendChild(composerEl);

  const cssPopEl = document.createElement("div");
  cssPopEl.className = "vr-css-pop hidden";
  portalEl.appendChild(cssPopEl);

  const pinPopEl = document.createElement("div");
  pinPopEl.className = "vr-pin-pop hidden";
  portalEl.appendChild(pinPopEl);

  // ── Geometry & Viewport Coordinate Helpers ─────────────────────────────────

  function screenBoundsToViewportRect(b) {
    if (!b || !screenFrameEl) return null;
    const disp = getDisplay?.();
    if (!disp || !disp.width || !disp.height) return null;
    const fr = screenFrameEl.getBoundingClientRect();
    if (!fr.width || !fr.height) return null;
    const sx = fr.width / disp.width;
    const sy = fr.height / disp.height;
    return {
      left: fr.left + b.x * sx,
      top: fr.top + b.y * sy,
      width: Math.max(4, b.width * sx),
      height: Math.max(4, b.height * sy),
      right: fr.left + (b.x + b.width) * sx,
      bottom: fr.top + (b.y + b.height) * sy,
      frameRect: fr,
    };
  }

  function clientToScreenCoords(clientX, clientY) {
    if (!screenFrameEl) return { x: 0, y: 0 };
    const disp = getDisplay?.() || { width: 400, height: 800 };
    const fr = screenFrameEl.getBoundingClientRect();
    if (!fr.width || !fr.height) return { x: 0, y: 0 };
    const rx = clamp((clientX - fr.left) / fr.width, 0, 1);
    const ry = clamp((clientY - fr.top) / fr.height, 0, 1);
    return {
      x: Math.round(rx * disp.width),
      y: Math.round(ry * disp.height),
    };
  }

  function positionFloatingEl(el, anchorBounds, { preferBelow = true, gap = 8 } = {}) {
    if (!el || el.classList.contains("hidden")) return;
    const vr = screenBoundsToViewportRect(anchorBounds);
    if (!vr) {
      el.classList.add("hidden");
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const ew = el.offsetWidth || 260;
    const eh = el.offsetHeight || 40;

    let left = vr.left + vr.width / 2 - ew / 2;
    left = clamp(left, 8, Math.max(8, vw - ew - 8));

    let top;
    if (preferBelow) {
      if (vr.bottom + gap + eh <= vh - 8) {
        top = vr.bottom + gap;
      } else if (vr.top - gap - eh >= 8) {
        top = vr.top - gap - eh;
      } else {
        top = clamp(vr.bottom + gap, 8, Math.max(8, vh - eh - 8));
      }
    } else {
      if (vr.top - gap - eh >= 8) {
        top = vr.top - gap - eh;
      } else {
        top = clamp(vr.bottom + gap, 8, Math.max(8, vh - eh - 8));
      }
    }

    el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }

  function makeNodeTitle(node) {
    if (!node) return "Component";
    const role = shortNodeRole(node);
    const sid = shortNodeId(node);
    const txt = nodePrimaryText(node);
    if (sid) return `${role}#${truncateText(sid, 20)}`;
    if (txt) return `${role} "${truncateText(txt, 22)}"`;
    return role;
  }

  function canLiveCssNode(node) {
    return Boolean(
      supportsLiveCss &&
        node &&
        node.source === "webview" &&
        node.webTargetId &&
        typeof node.domRef === "number" &&
        node.domRef >= 0
    );
  }

  // ── 3. Floating Action Pill (Image 1) ──────────────────────────────────────

  function hideFloatingPill() {
    pillEl.classList.add("hidden");
  }

  function renderFloatingPill() {
    if (
      !isInspectorOpen?.() ||
      !vrState.activeTarget ||
      vrState.composerOpen ||
      vrState.cssPopoverOpen ||
      vrState.activePinPopoverId !== null
    ) {
      hideFloatingPill();
      return;
    }

    const target = vrState.activeTarget;
    const isNode = target.kind === "node" && target.node;
    const attached = isNode && isNodeAttached?.(target.node);
    const showCss = isNode && canLiveCssNode(target.node);

    pillEl.innerHTML = `
      <button type="button" class="vr-pill-btn" data-vr-act="comment" title="Leave a comment on this ${isNode ? "element" : "region"}">
        <span>Comment</span><kbd>C</kbd>
      </button>
      <span class="vr-pill-sep"></span>
      <button type="button" class="vr-pill-btn${attached ? " is-on" : ""}" data-vr-act="attach" title="${attached ? "Remove from chat context" : "Add to chat context"}">
        <span>${attached ? "✓ In chat" : "Add to chat"}</span><kbd>⌘L</kbd>
      </button>
      ${
        showCss
          ? `<span class="vr-pill-sep"></span>
      <button type="button" class="vr-pill-btn${vrState.pendingCssDiff.length ? " is-accent" : ""}" data-vr-act="css" title="Live CSS Tweak & Diff (WebView)">
        <span>CSS${vrState.pendingCssDiff.length ? ` (${vrState.pendingCssDiff.length})` : ""}</span><kbd>S</kbd>
      </button>`
          : ""
      }
      ${
        isNode
          ? `<span class="vr-pill-sep"></span>
      <button type="button" class="vr-pill-btn vr-pill-icon" data-vr-act="tap" title="Tap component center">Tap</button>`
          : ""
      }
    `;

    pillEl.classList.remove("hidden");
    positionFloatingEl(pillEl, target.bounds, { preferBelow: true, gap: 8 });
  }

  pillEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  pillEl.addEventListener("click", (e) => {
    e.stopPropagation();
    const btn = e.target.closest("[data-vr-act]");
    if (!btn || !vrState.activeTarget) return;
    const act = btn.dataset.vrAct;
    if (act === "comment") {
      openComposer();
    } else if (act === "attach") {
      if (vrState.activeTarget.kind === "node" && vrState.activeTarget.node) {
        Promise.resolve(onAttachNode?.(vrState.activeTarget.node)).finally(() => renderFloatingPill());
      } else if (vrState.activeTarget.kind === "region") {
        // Quick-add region directly as a pin with empty note and sync to chat
        void savePinFromComposer({ quickAttach: true });
      }
    } else if (act === "css" && vrState.activeTarget.node) {
      void openCssPopover(vrState.activeTarget.node);
    } else if (act === "tap" && vrState.activeTarget.node) {
      onTapNode?.(vrState.activeTarget.node);
    }
  });

  // ── 4. Inline Comment Composer (Image 2) ───────────────────────────────────

  function countRecentErrors() {
    const errs = getRecentErrors?.() || { logs: [], network: [] };
    return (errs.logs?.length || 0) + (errs.network?.length || 0);
  }

  function closeComposer({ reopenPill = true } = {}) {
    vrState.composerOpen = false;
    vrState.editingPinId = null;
    composerEl.classList.add("hidden");
    if (vrState.activeTarget?.kind === "region" && !reopenPill) {
      vrState.activeTarget = null;
      hideRegionPreview();
    }
    if (reopenPill) renderFloatingPill();
  }

  function openComposer({ editPin = null, prefillComment = "" } = {}) {
    if (!editPin && !vrState.activeTarget) return;

    closeCssPopover({ reopenPill: false });
    closePinPopover();
    hideFloatingPill();

    vrState.composerOpen = true;
    vrState.editingPinId = editPin ? editPin.id : null;
    vrState.composerTags = new Set(editPin?.tags || []);
    vrState.includeRecentErrors = Boolean(editPin?.recentErrors);

    const target = editPin
      ? {
          kind: editPin.kind,
          node: editPin.node,
          bounds: editPin.bounds,
          enclosedNodes: editPin.enclosedNodes,
          title: editPin.title,
        }
      : vrState.activeTarget;

    const disp = getDisplay?.();
    const errCount = countRecentErrors();
    const diffList = editPin ? editPin.cssDiff || [] : vrState.pendingCssDiff || [];
    const dimText = formatMobileDims(target.bounds.width, target.bounds.height, platform, disp);
    const subMeta =
      target.kind === "region"
        ? `Region · ${dimText}${target.enclosedNodes?.length ? ` · ${target.enclosedNodes.length} views` : ""}`
        : `${target.title} · ${dimText}`;

    composerEl.innerHTML = `
      <div class="vr-comp-head">
        <span class="vr-comp-target" title="${escHtml(subMeta)}">${
          editPin ? `<span class="vr-comp-pin-num">#${vrState.pins.indexOf(editPin) + 1}</span>` : ""
        }${escHtml(subMeta)}</span>
        ${diffList.length > 0 ? `<span class="vr-comp-diff-badge">+${diffList.length} CSS</span>` : ""}
      </div>
      <textarea class="vr-comp-input" rows="2" placeholder="Leave a comment…" spellcheck="true">${escHtml(
        editPin ? editPin.comment : prefillComment
      )}</textarea>
      <div class="vr-comp-tags">
        ${QUICK_TAGS.map(
          (t) =>
            `<button type="button" class="vr-tag-chip${vrState.composerTags.has(t) ? " on" : ""}" data-vr-tag="${escHtml(t)}">${escHtml(t)}</button>`
        ).join("")}
      </div>
      <div class="vr-comp-foot">
        <div class="vr-comp-foot-left">
          <button type="button" class="vr-comp-cancel" data-vr-comp="cancel">Cancel</button>
          ${editPin ? `<button type="button" class="vr-comp-del" data-vr-comp="delete">Delete</button>` : ""}
        </div>
        <div class="vr-comp-foot-right">
          <button type="button" class="vr-comp-err-btn${vrState.includeRecentErrors ? " on" : ""}" data-vr-comp="errors" title="Include recent device log errors and failed HTTP requests">
            <span>+ Errors${errCount > 0 ? ` (${errCount})` : ""}</span>
          </button>
          <button type="button" class="vr-comp-submit" data-vr-comp="submit">
            <span>${editPin ? "Save" : "Add Comment"}</span>
          </button>
        </div>
      </div>
    `;

    composerEl.classList.remove("hidden");
    positionFloatingEl(composerEl, target.bounds, { preferBelow: true, gap: 8 });

    const ta = composerEl.querySelector(".vr-comp-input");
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      const autoResize = () => {
        ta.style.height = "auto";
        ta.style.height = `${clamp(ta.scrollHeight, 38, 120)}px`;
        positionFloatingEl(composerEl, target.bounds, { preferBelow: true, gap: 8 });
      };
      ta.addEventListener("input", autoResize);
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeComposer({ reopenPill: !editPin && vrState.activeTarget?.kind === "node" });
        } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey || (!e.shiftKey && ta.value.trim().length > 0 && !ta.value.includes("\n")))) {
          // Cmd+Enter always submits; plain Enter submits quick single-line comments (Shift+Enter adds newline)
          e.preventDefault();
          e.stopPropagation();
          void savePinFromComposer();
        }
      });
    }
  }

  async function savePinFromComposer({ quickAttach = false } = {}) {
    const ta = composerEl.querySelector(".vr-comp-input");
    const commentText = quickAttach ? "" : String(ta?.value || "").trim();
    const tags = quickAttach ? [] : [...vrState.composerTags];

    if (!quickAttach && !commentText && tags.length === 0 && vrState.pendingCssDiff.length === 0) {
      ta?.focus();
      showToast?.("Enter a comment or pick a quick tag", 1500);
      return;
    }

    const recentErrors = vrState.includeRecentErrors ? getRecentErrors?.() || null : null;

    if (vrState.editingPinId !== null) {
      const existing = vrState.pins.find((p) => p.id === vrState.editingPinId);
      if (existing) {
        existing.comment = commentText;
        existing.tags = tags;
        existing.recentErrors = recentErrors;
      }
      closeComposer({ reopenPill: false });
      renderPins();
      renderReviewTray();
      onPinsChanged?.(vrState.pins);
      showToast?.("Updated review comment", 1400);
      return;
    }

    const target = vrState.activeTarget;
    if (!target) return;

    // Immediately capture & freeze cropped PNG snapshot at pin creation time!
    let thumbDataUrl = null;
    let snapshotUri = null;
    let snapshotId = null;
    try {
      const crop = cropRectFromCanvas?.(target.bounds);
      if (crop?.dataUrl) {
        thumbDataUrl = crop.dataUrl;
        const uploaded = await uploadSnapshot?.({
          dataUrl: crop.dataUrl,
          base64: crop.base64,
          label: `Pin #${vrState.pins.length + 1}: ${target.title}`,
        });
        if (uploaded?.uri) {
          snapshotUri = uploaded.uri;
          snapshotId = uploaded.id || null;
        }
      }
    } catch {
      // Non-fatal: still keep structured metadata
    }

    const pin = {
      id: vrState.nextPinId++,
      kind: target.kind,
      title: target.title,
      node: target.node || null,
      bounds: { ...target.bounds },
      enclosedNodes: target.enclosedNodes ? [...target.enclosedNodes] : null,
      comment: commentText,
      tags,
      cssDiff: vrState.pendingCssDiff.length > 0 ? vrState.pendingCssDiff.map((d) => ({ ...d })) : [],
      wcag: vrState.pendingWcag || null,
      recentErrors,
      snapshotUri,
      snapshotId,
      thumbDataUrl,
      createdAt: Date.now(),
    };

    vrState.pins.push(pin);
    vrState.pendingCssDiff = [];
    vrState.pendingWcag = null;
    if (target.kind === "region") {
      vrState.activeTarget = null;
      hideRegionPreview();
    }

    closeComposer({ reopenPill: false });
    renderPins();
    renderReviewTray();
    onPinsChanged?.(vrState.pins);
    showToast?.(`Added review pin #${vrState.pins.length} (${pin.title})`, 1700);
  }

  composerEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  composerEl.addEventListener("click", (e) => {
    e.stopPropagation();
    const tagBtn = e.target.closest("[data-vr-tag]");
    if (tagBtn) {
      const tag = tagBtn.dataset.vrTag;
      if (vrState.composerTags.has(tag)) vrState.composerTags.delete(tag);
      else vrState.composerTags.add(tag);
      tagBtn.classList.toggle("on", vrState.composerTags.has(tag));
      composerEl.querySelector(".vr-comp-input")?.focus();
      return;
    }
    const actBtn = e.target.closest("[data-vr-comp]");
    if (!actBtn) return;
    const act = actBtn.dataset.vrComp;
    if (act === "cancel") {
      closeComposer({ reopenPill: vrState.editingPinId === null && vrState.activeTarget?.kind === "node" });
    } else if (act === "delete" && vrState.editingPinId !== null) {
      deletePin(vrState.editingPinId);
      closeComposer({ reopenPill: false });
    } else if (act === "errors") {
      vrState.includeRecentErrors = !vrState.includeRecentErrors;
      actBtn.classList.toggle("on", vrState.includeRecentErrors);
      composerEl.querySelector(".vr-comp-input")?.focus();
    } else if (act === "submit") {
      void savePinFromComposer();
    }
  });

  // ── 5. Live WebView CSS Tweak -> Diff Popover (Android WebView CDP) ────────

  function closeCssPopover({ reopenPill = true } = {}) {
    vrState.cssPopoverOpen = false;
    if (vrState.cssDebounceTimer) {
      clearTimeout(vrState.cssDebounceTimer);
      vrState.cssDebounceTimer = null;
    }
    cssPopEl.classList.add("hidden");
    if (reopenPill) renderFloatingPill();
  }

  function renderCssPopoverBody(node, data, loading = false, errorMsg = "") {
    const title = makeNodeTitle(node);
    const wcag = data?.wcag || null;
    const wcagCls =
      wcag?.grade === "AAA" || wcag?.grade === "AA"
        ? "pass"
        : wcag?.grade === "AA Large"
          ? "warn"
          : wcag
            ? "fail"
            : "";
    const diff = data?.diff || [];

    cssPopEl.innerHTML = `
      <div class="vr-css-head">
        <span class="vr-css-title">Live CSS · ${escHtml(title)}</span>
        ${wcag ? `<span class="vr-wcag-badge ${wcagCls}" title="WCAG 2.1 text contrast ratio">${wcag.ratio}:1 ${escHtml(wcag.grade)}</span>` : ""}
        <button type="button" class="vr-pop-x" data-vr-css="close" aria-label="Close">×</button>
      </div>
      ${
        loading
          ? `<div class="vr-css-loading">Reading computed CSS from WebView…</div>`
          : errorMsg
            ? `<div class="vr-css-err">${escHtml(errorMsg)}</div>`
            : `
        <div class="vr-css-grid">
          ${CSS_TWEAK_FIELDS.map((f) => {
            const curVal = data?.overrides?.[f.key] ?? data?.computed?.[f.key] ?? "";
            const isChanged = Boolean(data?.overrides?.[f.key]);
            return `
              <label class="vr-css-field${isChanged ? " changed" : ""}">
                <span class="vr-css-k">${escHtml(f.label)}</span>
                <div class="vr-css-input-wrap">
                  ${f.isColor ? `<input type="color" class="vr-css-swatch" data-vr-color="${f.key}" value="${rgbToHex(curVal)}" />` : ""}
                  <input type="text" class="vr-css-val" data-vr-prop="${f.key}" value="${escHtml(curVal)}" placeholder="${escHtml(f.placeholder)}" spellcheck="false" autocomplete="off" />
                </div>
              </label>`;
          }).join("")}
        </div>
        ${
          diff.length > 0
            ? `<div class="vr-css-diff">
                ${diff
                  .map(
                    (d) =>
                      `<div class="vr-css-diff-row"><span class="vr-diff-k">${escHtml(d.cssProp)}:</span> <span class="vr-diff-old">${escHtml(d.before)}</span> → <span class="vr-diff-new">${escHtml(d.after)}</span></div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        <div class="vr-css-foot">
          <button type="button" class="vr-comp-cancel" data-vr-css="reset" ${diff.length === 0 ? "disabled" : ""}>Reset</button>
          <button type="button" class="vr-comp-submit" data-vr-css="comment">${
            diff.length > 0 ? `Comment with Diff (${diff.length})` : "Add Comment"
          }</button>
        </div>`
      }
    `;
    positionFloatingEl(cssPopEl, getNodeBounds(node), { preferBelow: true, gap: 8 });
  }

  async function openCssPopover(node) {
    if (!canLiveCssNode(node) || !getWebViewStyles) return;
    closeComposer({ reopenPill: false });
    closePinPopover();
    hideFloatingPill();

    vrState.cssPopoverOpen = true;
    vrState.cssNodeKey = nodeKey(node);
    cssPopEl.classList.remove("hidden");
    renderCssPopoverBody(node, null, true);

    try {
      const data = await getWebViewStyles(node);
      if (!vrState.cssPopoverOpen || vrState.cssNodeKey !== nodeKey(node)) return;
      vrState.cssData = data;
      vrState.pendingCssDiff = data?.diff || [];
      vrState.pendingWcag = data?.wcag || null;
      renderCssPopoverBody(node, data, false);
    } catch (err) {
      if (!vrState.cssPopoverOpen) return;
      renderCssPopoverBody(node, null, false, err?.message || "Failed to read WebView CSS");
    }
  }

  function scheduleCssApply(prop, val) {
    const node = vrState.activeTarget?.node;
    if (!node || !applyWebViewCss) return;
    if (vrState.cssDebounceTimer) clearTimeout(vrState.cssDebounceTimer);
    vrState.cssDebounceTimer = setTimeout(async () => {
      vrState.cssDebounceTimer = null;
      try {
        const res = await applyWebViewCss(node, { styles: { [prop]: val }, reset: false });
        if (!vrState.cssPopoverOpen || vrState.cssNodeKey !== nodeKey(node)) return;
        vrState.cssData = res;
        vrState.pendingCssDiff = res?.diff || [];
        vrState.pendingWcag = res?.wcag || null;
        // Update diff & WCAG badge in place without losing input focus!
        const diffHost = cssPopEl.querySelector(".vr-css-diff");
        const diff = res?.diff || [];
        const footSubmit = cssPopEl.querySelector('[data-vr-css="comment"]');
        const footReset = cssPopEl.querySelector('[data-vr-css="reset"]');
        if (footSubmit) footSubmit.textContent = diff.length > 0 ? `Comment with Diff (${diff.length})` : "Add Comment";
        if (footReset) footReset.disabled = diff.length === 0;
        const wcagEl = cssPopEl.querySelector(".vr-wcag-badge");
        if (wcagEl && res?.wcag) {
          wcagEl.textContent = `${res.wcag.ratio}:1 ${res.wcag.grade}`;
          wcagEl.className = `vr-wcag-badge ${res.wcag.grade === "AAA" || res.wcag.grade === "AA" ? "pass" : res.wcag.grade === "AA Large" ? "warn" : "fail"}`;
        }
        const diffHtml = diff
          .map(
            (d) =>
              `<div class="vr-css-diff-row"><span class="vr-diff-k">${escHtml(d.cssProp)}:</span> <span class="vr-diff-old">${escHtml(d.before)}</span> → <span class="vr-diff-new">${escHtml(d.after)}</span></div>`
          )
          .join("");
        if (diff.length > 0) {
          if (diffHost) {
            diffHost.innerHTML = diffHtml;
          } else {
            const box = document.createElement("div");
            box.className = "vr-css-diff";
            box.innerHTML = diffHtml;
            cssPopEl.querySelector(".vr-css-foot")?.before(box);
          }
        } else if (diffHost) {
          diffHost.remove();
        }
      } catch (err) {
        showToast?.(err?.message || "CSS tweak failed", 2200);
      }
    }, 110);
  }

  cssPopEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  cssPopEl.addEventListener("input", (e) => {
    const colorIn = e.target.closest("[data-vr-color]");
    if (colorIn) {
      const prop = colorIn.dataset.vrColor;
      const textIn = cssPopEl.querySelector(`[data-vr-prop="${prop}"]`);
      if (textIn) textIn.value = colorIn.value;
      textIn?.closest(".vr-css-field")?.classList.add("changed");
      scheduleCssApply(prop, colorIn.value);
      return;
    }
    const textIn = e.target.closest("[data-vr-prop]");
    if (textIn) {
      const prop = textIn.dataset.vrProp;
      textIn.closest(".vr-css-field")?.classList.add("changed");
      scheduleCssApply(prop, textIn.value);
    }
  });
  cssPopEl.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeCssPopover({ reopenPill: true });
    }
  });
  cssPopEl.addEventListener("click", async (e) => {
    e.stopPropagation();
    const btn = e.target.closest("[data-vr-css]");
    if (!btn) return;
    const act = btn.dataset.vrCss;
    const node = vrState.activeTarget?.node;
    if (act === "close") {
      closeCssPopover({ reopenPill: true });
    } else if (act === "reset" && node && applyWebViewCss) {
      try {
        const res = await applyWebViewCss(node, { reset: true });
        vrState.cssData = res;
        vrState.pendingCssDiff = [];
        vrState.pendingWcag = res?.wcag || null;
        renderCssPopoverBody(node, res, false);
        showToast?.("Reset live WebView CSS overrides", 1400);
      } catch (err) {
        showToast?.(err?.message || "Reset failed", 2200);
      }
    } else if (act === "comment") {
      closeCssPopover({ reopenPill: false });
      openComposer();
    }
  });

  // ── 6. Multi-Pin Overlay & Pin Popover ─────────────────────────────────────

  function closePinPopover() {
    vrState.activePinPopoverId = null;
    pinPopEl.classList.add("hidden");
  }

  function openPinPopover(pin) {
    if (!pin) return;
    closeComposer({ reopenPill: false });
    closeCssPopover({ reopenPill: false });
    hideFloatingPill();
    vrState.activePinPopoverId = pin.id;

    const idx = vrState.pins.indexOf(pin) + 1;
    const disp = getDisplay?.();
    const dimText = formatMobileDims(pin.bounds.width, pin.bounds.height, platform, disp);

    pinPopEl.innerHTML = `
      <div class="vr-pin-pop-head">
        <span class="vr-comp-pin-num">#${idx}</span>
        <span class="vr-pin-pop-title" title="${escHtml(pin.title)}">${escHtml(pin.title)}</span>
        <button type="button" class="vr-pop-x" data-vr-pp="close" aria-label="Close">×</button>
      </div>
      <div class="vr-pin-pop-meta">${escHtml(dimText)}${pin.recentErrors ? " · +errors" : ""}${pin.cssDiff?.length ? ` · +${pin.cssDiff.length} CSS` : ""}</div>
      ${pin.thumbDataUrl ? `<div class="vr-pin-pop-thumb-wrap"><img class="vr-pin-pop-thumb" src="${pin.thumbDataUrl}" alt="" /></div>` : ""}
      ${
        pin.tags?.length
          ? `<div class="vr-pin-pop-tags">${pin.tags.map((t) => `<span class="vr-tag-pill">${escHtml(t)}</span>`).join("")}</div>`
          : ""
      }
      ${pin.comment ? `<div class="vr-pin-pop-text">${escHtml(pin.comment)}</div>` : ""}
      ${
        pin.cssDiff?.length
          ? `<div class="vr-css-diff">${pin.cssDiff
              .map((d) => `<div class="vr-css-diff-row"><span class="vr-diff-k">${escHtml(d.cssProp)}:</span> <span class="vr-diff-old">${escHtml(d.before)}</span> → <span class="vr-diff-new">${escHtml(d.after)}</span></div>`)
              .join("")}</div>`
          : ""
      }
      <div class="vr-pin-pop-foot">
        <button type="button" class="vr-comp-cancel" data-vr-pp="edit">Edit</button>
        <button type="button" class="vr-comp-cancel" data-vr-pp="copy">Copy</button>
        <button type="button" class="vr-comp-del" data-vr-pp="delete">Delete</button>
      </div>
    `;

    pinPopEl.classList.remove("hidden");
    positionFloatingEl(pinPopEl, pin.bounds, { preferBelow: true, gap: 10 });
  }

  pinPopEl.addEventListener("pointerdown", (e) => e.stopPropagation());
  pinPopEl.addEventListener("click", (e) => {
    e.stopPropagation();
    const btn = e.target.closest("[data-vr-pp]");
    if (!btn) return;
    const pin = vrState.pins.find((p) => p.id === vrState.activePinPopoverId);
    const act = btn.dataset.vrPp;
    if (act === "close") {
      closePinPopover();
    } else if (act === "edit" && pin) {
      openComposer({ editPin: pin });
    } else if (act === "copy" && pin) {
      const idx = vrState.pins.indexOf(pin) + 1;
      const md = buildReviewPinMarkdown(pin, idx, {
        platform,
        display: getDisplay?.(),
        deviceContext: getDeviceContext?.(),
      });
      onCopyText?.(md, `Pin #${idx}`);
    } else if (act === "delete" && pin) {
      deletePin(pin.id);
      closePinPopover();
    }
  });

  function renderPins() {
    if (!pinsLayerEl) return;
    pinsLayerEl.innerHTML = "";
    const disp = getDisplay?.();
    if (!disp || !disp.width || !disp.height || !isInspectorOpen?.()) return;

    const frag = document.createDocumentFragment();
    vrState.pins.forEach((pin, i) => {
      const b = pin.bounds;
      if (pin.kind === "region") {
        const area = document.createElement("div");
        area.className = `vr-pin-region${vrState.activePinPopoverId === pin.id ? " active" : ""}`;
        area.style.left = `${(b.x / disp.width) * 100}%`;
        area.style.top = `${(b.y / disp.height) * 100}%`;
        area.style.width = `${(b.width / disp.width) * 100}%`;
        area.style.height = `${(b.height / disp.height) * 100}%`;
        frag.appendChild(area);
      }

      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = `vr-pin-dot${vrState.activePinPopoverId === pin.id ? " active" : ""}${pin.kind === "region" ? " region" : ""}`;
      dot.dataset.pinId = String(pin.id);
      dot.title = `#${i + 1} ${pin.title}${pin.comment ? `: ${truncateText(pin.comment, 48)}` : ""}`;
      dot.textContent = String(i + 1);
      // Anchor pin at top-right corner of element (clamped inside screen bounds)
      const pxPct = clamp(((b.x + b.width) / disp.width) * 100, 3, 96);
      const pyPct = clamp((b.y / disp.height) * 100, 2, 96);
      dot.style.left = `${pxPct}%`;
      dot.style.top = `${pyPct}%`;
      frag.appendChild(dot);
    });
    pinsLayerEl.appendChild(frag);
  }

  pinsLayerEl.addEventListener("pointerdown", (e) => {
    if (e.target.closest("[data-pin-id]")) e.stopPropagation();
  });
  pinsLayerEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pin-id]");
    if (!btn) return;
    e.stopPropagation();
    const id = Number(btn.dataset.pinId);
    const pin = vrState.pins.find((p) => p.id === id);
    if (!pin) return;
    if (pin.node) {
      onSelectNode?.(pin.node);
    }
    openPinPopover(pin);
    renderPins();
  });

  function deletePin(pinId) {
    const idx = vrState.pins.findIndex((p) => p.id === pinId);
    if (idx === -1) return;
    vrState.pins.splice(idx, 1);
    if (vrState.activePinPopoverId === pinId) closePinPopover();
    renderPins();
    renderReviewTray();
    onPinsChanged?.(vrState.pins);
  }

  function clearPins({ silent = false } = {}) {
    if (vrState.pins.length === 0) return;
    vrState.pins = [];
    closePinPopover();
    renderPins();
    renderReviewTray();
    onPinsChanged?.(vrState.pins);
    if (!silent) showToast?.("Cleared review pins", 1400);
  }

  // ── 7. Multi-Pin Review Tray (inside Inspector Panel) ──────────────────────

  function renderReviewTray() {
    if (!trayMountEl) return;
    if (vrState.pins.length === 0) {
      trayMountEl.classList.add("hidden");
      trayMountEl.innerHTML = "";
      return;
    }

    trayMountEl.classList.remove("hidden");
    trayMountEl.innerHTML = `
      <div class="vr-tray-head">
        <span class="vr-tray-label">Review Pins <strong>${vrState.pins.length}</strong></span>
        <div class="vr-tray-actions">
          <button type="button" class="vr-tray-btn" data-vr-tray="copy" title="Copy all pins as structured Markdown">Copy</button>
          <button type="button" class="vr-tray-btn" data-vr-tray="clear" title="Clear all review pins">Clear</button>
          <button type="button" class="vr-tray-btn primary" data-vr-tray="send" title="Attach all review pins & cropped screenshots to AI chat">Send all (${vrState.pins.length})</button>
        </div>
      </div>
      <div class="vr-tray-chips">
        ${vrState.pins
          .map(
            (p, i) => `
          <div class="vr-tray-chip" data-vr-chip="${p.id}" title="${escHtml(p.comment || p.title)}">
            <span class="vr-tray-num">${i + 1}</span>
            ${p.thumbDataUrl ? `<img class="vr-tray-thumb" src="${p.thumbDataUrl}" alt="" />` : ""}
            <span class="vr-tray-txt">${escHtml(truncateText(p.comment || p.title, 26))}</span>
            <button type="button" class="vr-tray-x" data-vr-rm="${p.id}" aria-label="Remove pin">×</button>
          </div>`
          )
          .join("")}
      </div>
    `;
  }

  trayMountEl?.addEventListener("click", (e) => {
    const rmBtn = e.target.closest("[data-vr-rm]");
    if (rmBtn) {
      e.stopPropagation();
      deletePin(Number(rmBtn.dataset.vrRm));
      return;
    }
    const chip = e.target.closest("[data-vr-chip]");
    if (chip) {
      const pin = vrState.pins.find((p) => p.id === Number(chip.dataset.vrChip));
      if (pin) {
        if (pin.node) onSelectNode?.(pin.node);
        openPinPopover(pin);
        renderPins();
      }
      return;
    }
    const actBtn = e.target.closest("[data-vr-tray]");
    if (!actBtn) return;
    const act = actBtn.dataset.vrTray;
    if (act === "clear") {
      clearPins();
    } else if (act === "copy") {
      const md = buildReviewBatchMarkdown(vrState.pins, {
        platform,
        display: getDisplay?.(),
        deviceContext: getDeviceContext?.(),
      });
      onCopyText?.(md, `${vrState.pins.length} review pins`);
    } else if (act === "send") {
      void onSyncAllToChat?.(vrState.pins);
    }
  });

  // ── 8. Figma-Style Distance Measure (Alt + Hover or Measure Toggle) ────────

  function clearMeasureGuides() {
    measureSvg.classList.add("hidden");
    measureSvg.innerHTML = "";
  }

  function renderMeasureGuides() {
    if (!isInspectorOpen?.() || (!vrState.altHeld && !vrState.measureLocked)) {
      clearMeasureGuides();
      return;
    }
    const sel = getSelectedNode?.();
    const disp = getDisplay?.();
    if (!sel || !disp || !disp.width || !disp.height || !screenFrameEl) {
      clearMeasureGuides();
      return;
    }
    const fr = screenFrameEl.getBoundingClientRect();
    if (!fr.width || !fr.height) {
      clearMeasureGuides();
      return;
    }

    const rectA = getNodeBounds(sel);
    const rectB = vrState.hoveredNode ? getNodeBounds(vrState.hoveredNode) : null;
    const { lines, dashed, labels, targetRect } = computeMeasureGuides(rectA, rectB, disp);

    const sx = fr.width / disp.width;
    const sy = fr.height / disp.height;

    measureSvg.setAttribute("viewBox", `0 0 ${Math.round(fr.width)} ${Math.round(fr.height)}`);
    const parts = [];

    if (targetRect) {
      parts.push(
        `<rect x="${(targetRect.x * sx).toFixed(1)}" y="${(targetRect.y * sy).toFixed(1)}" width="${(targetRect.width * sx).toFixed(1)}" height="${(targetRect.height * sy).toFixed(1)}" fill="rgba(255,77,109,0.06)" stroke="#ff4d6d" stroke-width="1" stroke-dasharray="3 2" />`
      );
    }

    for (const d of dashed) {
      parts.push(
        `<line x1="${(d.x1 * sx).toFixed(1)}" y1="${(d.y1 * sy).toFixed(1)}" x2="${(d.x2 * sx).toFixed(1)}" y2="${(d.y2 * sy).toFixed(1)}" stroke="#ff4d6d" stroke-width="1" stroke-dasharray="3 3" opacity="0.65" />`
      );
    }

    for (const l of lines) {
      const x1 = l.x1 * sx;
      const y1 = l.y1 * sy;
      const x2 = l.x2 * sx;
      const y2 = l.y2 * sy;
      parts.push(
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#ff4d6d" stroke-width="1.25" />`
      );
      if (l.orientation === "h") {
        parts.push(
          `<line x1="${x1.toFixed(1)}" y1="${(y1 - 3.5).toFixed(1)}" x2="${x1.toFixed(1)}" y2="${(y1 + 3.5).toFixed(1)}" stroke="#ff4d6d" stroke-width="1.25" />`,
          `<line x1="${x2.toFixed(1)}" y1="${(y2 - 3.5).toFixed(1)}" x2="${x2.toFixed(1)}" y2="${(y2 + 3.5).toFixed(1)}" stroke="#ff4d6d" stroke-width="1.25" />`
        );
      } else {
        parts.push(
          `<line x1="${(x1 - 3.5).toFixed(1)}" y1="${y1.toFixed(1)}" x2="${(x1 + 3.5).toFixed(1)}" y2="${y1.toFixed(1)}" stroke="#ff4d6d" stroke-width="1.25" />`,
          `<line x1="${(x2 - 3.5).toFixed(1)}" y1="${y2.toFixed(1)}" x2="${(x2 + 3.5).toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#ff4d6d" stroke-width="1.25" />`
        );
      }
    }

    for (const lbl of labels) {
      const text = formatMobileDistance(lbl.dist, platform, disp, { compact: true });
      const lx = clamp(lbl.x * sx, 22, fr.width - 22);
      const ly = clamp(lbl.y * sy, 11, fr.height - 11);
      const pillW = Math.max(26, text.length * 6.2 + 10);
      const pillH = 16;
      parts.push(
        `<rect x="${(lx - pillW / 2).toFixed(1)}" y="${(ly - pillH / 2).toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH}" rx="4" fill="#ff4d6d" />`,
        `<text x="${lx.toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-size="9.5" font-weight="600" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escHtml(text)}</text>`
      );
    }

    measureSvg.innerHTML = parts.join("");
    measureSvg.classList.remove("hidden");
  }

  // ── 9. Shift-Drag Region / Area Comment ────────────────────────────────────

  function hideRegionPreview() {
    regionBoxEl.classList.add("hidden");
  }

  function updateRegionPreviewBox(bounds) {
    const disp = getDisplay?.();
    if (!bounds || !disp || !disp.width || !disp.height) {
      hideRegionPreview();
      return;
    }
    regionBoxEl.style.left = `${(bounds.x / disp.width) * 100}%`;
    regionBoxEl.style.top = `${(bounds.y / disp.height) * 100}%`;
    regionBoxEl.style.width = `${(bounds.width / disp.width) * 100}%`;
    regionBoxEl.style.height = `${(bounds.height / disp.height) * 100}%`;
    regionBadgeEl.textContent = formatMobileDims(bounds.width, bounds.height, platform, disp);
    regionBoxEl.classList.remove("hidden");
  }

  if (overlayEl) {
    overlayEl.addEventListener(
      "pointerdown",
      (e) => {
        if (!isInspectorOpen?.() || e.button !== 0) return;
        if (e.target.closest(".vr-pin-dot")) return;
        if (!e.shiftKey && !vrState.regionLocked) return;

        e.preventDefault();
        e.stopPropagation();
        closeComposer({ reopenPill: false });
        closeCssPopover({ reopenPill: false });
        closePinPopover();
        hideFloatingPill();

        const pt = clientToScreenCoords(e.clientX, e.clientY);
        vrState.regionDrag = {
          pointerId: e.pointerId,
          startX: pt.x,
          startY: pt.y,
          curX: pt.x,
          curY: pt.y,
          active: true,
        };
        try {
          overlayEl.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        updateRegionPreviewBox({ x: pt.x, y: pt.y, width: 1, height: 1 });
      },
      true
    );

    overlayEl.addEventListener(
      "pointermove",
      (e) => {
        if (!vrState.regionDrag?.active) return;
        e.stopPropagation();
        const pt = clientToScreenCoords(e.clientX, e.clientY);
        vrState.regionDrag.curX = pt.x;
        vrState.regionDrag.curY = pt.y;
        const x = Math.min(vrState.regionDrag.startX, pt.x);
        const y = Math.min(vrState.regionDrag.startY, pt.y);
        const width = Math.abs(pt.x - vrState.regionDrag.startX);
        const height = Math.abs(pt.y - vrState.regionDrag.startY);
        updateRegionPreviewBox({ x, y, width, height });
      },
      true
    );

    const finishRegionDrag = (e) => {
      if (!vrState.regionDrag?.active) return;
      const drag = vrState.regionDrag;
      vrState.regionDrag = null;
      vrState.suppressNextClick = true;
      setTimeout(() => {
        vrState.suppressNextClick = false;
      }, 60);

      try {
        overlayEl.releasePointerCapture(drag.pointerId);
      } catch {
        // ignore
      }

      const x = Math.min(drag.startX, drag.curX);
      const y = Math.min(drag.startY, drag.curY);
      const width = Math.abs(drag.curX - drag.startX);
      const height = Math.abs(drag.curY - drag.startY);

      if (width < 12 || height < 12) {
        hideRegionPreview();
        return;
      }

      const bounds = {
        x,
        y,
        width,
        height,
        cx: Math.round(x + width / 2),
        cy: Math.round(y + height / 2),
      };
      const enclosedNodes = findNodesInRegion(bounds, getElements?.() || [], 12);
      vrState.activeTarget = {
        kind: "region",
        node: null,
        bounds,
        enclosedNodes,
        title: `Region (${enclosedNodes.length} views)`,
      };
      vrState.pendingCssDiff = [];
      vrState.pendingWcag = null;
      updateRegionPreviewBox(bounds);
      // Turn off one-shot region lock after drawing so user can click normally
      if (vrState.regionLocked) {
        setRegionMode(false);
      }
      openComposer();
    };

    overlayEl.addEventListener("pointerup", finishRegionDrag, true);
    overlayEl.addEventListener("pointercancel", () => {
      if (!vrState.regionDrag?.active) return;
      vrState.regionDrag = null;
      hideRegionPreview();
    });
  }

  // ── 10. Toolbar Toggles & Global Keyboard Shortcuts ────────────────────────

  function setMeasureMode(on) {
    vrState.measureLocked = Boolean(on);
    if (vrState.measureLocked) setRegionMode(false);
    btnMeasureToggle?.classList.toggle("active", vrState.measureLocked);
    btnMeasureToggle?.setAttribute("aria-pressed", String(vrState.measureLocked));
    if (vrState.measureLocked) {
      renderMeasureGuides();
      showToast?.("Measure mode ON — select an element & hover another to measure distance", 2000);
    } else {
      clearMeasureGuides();
    }
  }

  function setRegionMode(on) {
    vrState.regionLocked = Boolean(on);
    if (vrState.regionLocked) setMeasureMode(false);
    btnRegionToggle?.classList.toggle("active", vrState.regionLocked);
    btnRegionToggle?.setAttribute("aria-pressed", String(vrState.regionLocked));
    overlayEl?.classList.toggle("vr-region-cursor", vrState.regionLocked);
    if (vrState.regionLocked) {
      showToast?.("Region mode ON — drag across the screen to comment on any area", 2000);
    }
  }

  btnMeasureToggle?.addEventListener("click", () => setMeasureMode(!vrState.measureLocked));
  btnRegionToggle?.addEventListener("click", () => setRegionMode(!vrState.regionLocked));

  window.addEventListener("keydown", (e) => {
    if (!isInspectorOpen?.()) return;

    if (e.key === "Alt") {
      if (!vrState.altHeld) {
        vrState.altHeld = true;
        renderMeasureGuides();
      }
      return;
    }

    if (e.key === "Shift" && !vrState.regionLocked) {
      overlayEl?.classList.add("vr-region-cursor");
    }

    const activeTag = document.activeElement?.tagName;
    const inInput = activeTag === "INPUT" || activeTag === "TEXTAREA" || activeTag === "SELECT";
    if (inInput) return;

    // Escape hierarchy: Composer / CSS Popover / Pin Popover -> Floating Pill / Selection -> let drawer close
    if (e.key === "Escape") {
      if (vrState.composerOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeComposer({ reopenPill: false });
        return;
      }
      if (vrState.cssPopoverOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeCssPopover({ reopenPill: true });
        return;
      }
      if (vrState.activePinPopoverId !== null) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closePinPopover();
        return;
      }
      if (vrState.activeTarget) {
        e.preventDefault();
        e.stopImmediatePropagation();
        vrState.activeTarget = null;
        hideFloatingPill();
        hideRegionPreview();
        onClearSelection?.();
        return;
      }
      return;
    }

    if (!vrState.activeTarget) return;

    // Cmd/Ctrl + L -> Add selected component / region to chat (matches Image 1)
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "l" || e.code === "KeyL")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (vrState.activeTarget.kind === "node" && vrState.activeTarget.node) {
        Promise.resolve(onAttachNode?.(vrState.activeTarget.node)).finally(() => renderFloatingPill());
      } else if (vrState.activeTarget.kind === "region") {
        void savePinFromComposer({ quickAttach: true });
      }
      return;
    }

    // Plain 'C' -> Open Inline Comment Composer (matches Image 1 & 2)
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "c" || e.code === "KeyC")) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openComposer();
      return;
    }

    // Plain 'S' -> Open Live WebView CSS Tweak (Android WebView only)
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key.toLowerCase() === "s" || e.code === "KeyS") &&
      vrState.activeTarget.kind === "node" &&
      canLiveCssNode(vrState.activeTarget.node)
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void openCssPopover(vrState.activeTarget.node);
    }
  }, true);

  window.addEventListener("keyup", (e) => {
    if (e.key === "Alt" && vrState.altHeld) {
      vrState.altHeld = false;
      renderMeasureGuides();
    }
    if (e.key === "Shift" && !vrState.regionLocked) {
      overlayEl?.classList.remove("vr-region-cursor");
    }
  });

  window.addEventListener("blur", () => {
    if (vrState.altHeld) {
      vrState.altHeld = false;
      clearMeasureGuides();
    }
    if (!vrState.regionLocked) {
      overlayEl?.classList.remove("vr-region-cursor");
    }
  });

  // Reposition floating popovers on resize / scroll
  const repositionAll = () => {
    if (!isInspectorOpen?.()) return;
    if (!pillEl.classList.contains("hidden") && vrState.activeTarget) {
      positionFloatingEl(pillEl, vrState.activeTarget.bounds, { preferBelow: true, gap: 8 });
    }
    if (!composerEl.classList.contains("hidden")) {
      const pin = vrState.editingPinId !== null ? vrState.pins.find((p) => p.id === vrState.editingPinId) : null;
      const bounds = pin ? pin.bounds : vrState.activeTarget?.bounds;
      if (bounds) positionFloatingEl(composerEl, bounds, { preferBelow: true, gap: 8 });
    }
    if (!cssPopEl.classList.contains("hidden") && vrState.activeTarget?.node) {
      positionFloatingEl(cssPopEl, getNodeBounds(vrState.activeTarget.node), { preferBelow: true, gap: 8 });
    }
    if (!pinPopEl.classList.contains("hidden") && vrState.activePinPopoverId !== null) {
      const pin = vrState.pins.find((p) => p.id === vrState.activePinPopoverId);
      if (pin) positionFloatingEl(pinPopEl, pin.bounds, { preferBelow: true, gap: 10 });
    }
    if (vrState.altHeld || vrState.measureLocked) {
      renderMeasureGuides();
    }
  };

  window.addEventListener("resize", repositionAll, { passive: true });
  if (screenFrameEl && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(repositionAll);
    ro.observe(screenFrameEl);
  }

  // Close floating popovers when clicking completely outside portal & overlay
  document.addEventListener("pointerdown", (e) => {
    if (portalEl.contains(e.target)) return;
    if (overlayEl?.contains(e.target)) return;
    if (vrState.activePinPopoverId !== null) closePinPopover();
  });

  // ── Public Controller Methods ──────────────────────────────────────────────

  function setSelectedNode(node) {
    closeComposer({ reopenPill: false });
    closeCssPopover({ reopenPill: false });
    closePinPopover();
    hideRegionPreview();

    if (!node) {
      vrState.activeTarget = null;
      vrState.pendingCssDiff = [];
      vrState.pendingWcag = null;
      hideFloatingPill();
      clearMeasureGuides();
      return;
    }

    const prevKey = vrState.activeTarget?.node ? nodeKey(vrState.activeTarget.node) : null;
    if (prevKey !== nodeKey(node)) {
      vrState.pendingCssDiff = [];
      vrState.pendingWcag = null;
    }

    vrState.activeTarget = {
      kind: "node",
      node,
      bounds: getNodeBounds(node),
      title: makeNodeTitle(node),
    };
    renderFloatingPill();
    if (vrState.altHeld || vrState.measureLocked) {
      renderMeasureGuides();
    }
  }

  function setHoveredNode(node) {
    vrState.hoveredNode = node || null;
    if (vrState.altHeld || vrState.measureLocked) {
      renderMeasureGuides();
    }
  }

  function onOverlayOpen() {
    renderPins();
    renderReviewTray();
    renderFloatingPill();
  }

  function onOverlayClose() {
    vrState.altHeld = false;
    setMeasureMode(false);
    setRegionMode(false);
    closeComposer({ reopenPill: false });
    closeCssPopover({ reopenPill: false });
    closePinPopover();
    hideFloatingPill();
    hideRegionPreview();
    clearMeasureGuides();
    pinsLayerEl.innerHTML = "";
  }

  function shouldSuppressClick() {
    return vrState.suppressNextClick;
  }

  function getPins() {
    return vrState.pins;
  }

  function buildChatBlocks() {
    const ctx = {
      platform,
      display: getDisplay?.(),
      deviceContext: getDeviceContext?.(),
    };
    const groupLabel =
      vrState.pins.length === 1
        ? `Pin #1: ${vrState.pins[0].title}`
        : `${platform === "ios" ? "iOS" : "Android"} Visual Review (${vrState.pins.length} pins)`;

    const blocks = [];
    vrState.pins.forEach((pin, idx) => {
      const md = buildReviewPinMarkdown(pin, idx + 1, ctx);
      const label = `Pin #${idx + 1}: ${truncateText(pin.comment || pin.title, 28)}`;
      blocks.push({
        type: "text",
        text: md,
        _meta: {
          "com.google.antigravity/ui": {
            label,
            description: pin.title,
            group: { label: groupLabel },
          },
        },
      });
      if (pin.snapshotUri) {
        blocks.push({
          type: "resource_link",
          uri: pin.snapshotUri,
          name: `${platform}-review-pin-${idx + 1}.png`,
          title: `Preview Pin #${idx + 1}: ${pin.title}`,
          mimeType: "image/png",
          _meta: {
            "com.google.antigravity/ui": {
              label: `Preview #${idx + 1}`,
              group: { label: groupLabel },
            },
          },
        });
      }
    });
    return blocks;
  }

  return {
    setSelectedNode,
    setHoveredNode,
    onOverlayOpen,
    onOverlayClose,
    repositionAll,
    renderFloatingPill,
    renderPins,
    renderReviewTray,
    shouldSuppressClick,
    openComposer,
    clearPins,
    getPins,
    buildChatBlocks,
  };
}
