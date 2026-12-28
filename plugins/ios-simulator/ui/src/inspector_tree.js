// Shared Layout Inspector UI Tree & Properties Engine (AGY Minimal)
// Used identically by both Android Emulator and iOS Simulator MCP App UIs.
// Features fixed-height row virtualization (O(visible) DOM), single event delegation,
// O(1) hover/selection & node lookup, WebView DOM + CSS inspection, and seamless
// Stage 2 background enrichment preservation.

const ROW_HEIGHT = 25;
const VIRTUAL_OVERSCAN = 12;
const SEARCH_DEBOUNCE_MS = 70;

const ANDROID_MEANINGFUL_ROLE_RE =
  /EditText|Button|ImageButton|Switch|CheckBox|RadioButton|Tab|WebView|ImageView|ProgressBar|SeekBar|Spinner|RecyclerView|ListView|ScrollView|HorizontalScrollView|NestedScrollView|ViewPager|Toolbar|ActionBar|NavigationBar|BottomNavigation|CardView|Dialog|DrawerLayout|Chip|FloatingActionButton/i;

const WEB_MEANINGFUL_TAG_RE =
  /^(a|button|input|select|textarea|img|svg|h1|h2|h3|h4|h5|h6|label|form|iframe|video|audio|canvas|nav|header|footer|main|dialog|summary|table|th|td|li)$/i;

const INTERACTIVE_ROLE_RE =
  /Button|ImageButton|EditText|TextField|SecureTextField|SearchField|TextArea|Switch|CheckBox|RadioButton|Slider|SeekBar|Link|Tab|Chip|FloatingActionButton|Stepper|Picker|PopUpButton|MenuButton|SegmentedControl|<a>|<button>|<input>|<select>|<textarea>/i;

const LEAF_TEXT_ROLE_RE = /TextView|StaticText|Heading|Label|<p>|<span>|<h[1-6]>|<label>/i;

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlightMatch(text, query) {
  const s = String(text ?? "");
  if (!query) return escHtml(s);
  const lower = s.toLowerCase();
  const q = query.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx === -1) return escHtml(s);
  return (
    escHtml(s.slice(0, idx)) +
    "<mark>" +
    escHtml(s.slice(idx, idx + q.length)) +
    "</mark>" +
    escHtml(s.slice(idx + q.length))
  );
}

function truncateMid(str, maxLen = 42) {
  const s = String(str ?? "");
  if (s.length <= maxLen) return s;
  const keep = Math.max(8, Math.floor((maxLen - 1) / 2));
  return `${s.slice(0, keep)}…${s.slice(s.length - (maxLen - keep - 1))}`;
}

export function getNodeBounds(node) {
  if (!node) return { x: 0, y: 0, width: 0, height: 0, cx: 0, cy: 0 };
  if (node.frame) {
    const x = Math.round(node.frame.x || 0);
    const y = Math.round(node.frame.y || 0);
    const width = Math.round(node.frame.width || 0);
    const height = Math.round(node.frame.height || 0);
    return {
      x,
      y,
      width,
      height,
      cx: node.cx ?? Math.round(x + width / 2),
      cy: node.cy ?? Math.round(y + height / 2),
    };
  }
  const x = Math.round(node.x || 0);
  const y = Math.round(node.y || 0);
  const width = Math.round(node.width || 0);
  const height = Math.round(node.height || 0);
  return {
    x,
    y,
    width,
    height,
    cx: node.cx ?? Math.round(x + width / 2),
    cy: node.cy ?? Math.round(y + height / 2),
  };
}

export function shortNodeRole(node) {
  if (node?.source === "webview" && node?.tagName) {
    return `<${node.tagName}>`;
  }
  const raw = String(node?.role || node?.className || "View");
  const clean = raw.replace(/^AX/, "");
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot + 1) : clean;
}

export function shortNodeId(node) {
  if (!node) return "";
  if (node.shortId) return String(node.shortId);
  const raw = String(node.id || "");
  if (!raw) return "";
  return raw.includes(":id/") ? raw.split(":id/")[1] : raw;
}

function shortWebClassHint(node) {
  if (!node?.webClasses) return "";
  const tokens = String(node.webClasses)
    .trim()
    .split(/\s+/)
    .filter((t) => t && t.length <= 26 && !/^\[/.test(t));
  if (tokens.length === 0) return "";
  return `.${tokens.slice(0, 2).join(".")}`;
}

export function nodePrimaryText(node) {
  if (!node) return "";
  return String(
    node.text || node.label || node.contentDesc || node.placeholder || node.value || ""
  ).trim();
}

export function nodeKey(node) {
  if (!node) return "";
  const b = getNodeBounds(node);
  return `${node.source || "n"}|${node.role || ""}|${node.id || ""}|${node.testId || ""}|${nodePrimaryText(node)}|${b.x},${b.y},${b.width},${b.height}`;
}

function computeSearchHaystack(node) {
  return [
    node.role,
    node.tagName,
    node.className,
    node.webClasses,
    node.subrole,
    node.ariaRole,
    node.id,
    node.shortId,
    node.testId,
    node.text,
    node.label,
    node.contentDesc,
    node.placeholder,
    node.value,
    node.href,
    node.help,
    node.packageName,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function isAndroidNodeDirectlyMeaningful(n) {
  if (!n) return false;
  const b = getNodeBounds(n);
  if (b.width <= 0 || b.height <= 0) return false;
  if (n.hasWebViewDom) return true;
  if (n.source === "webview") {
    if (
      n.text ||
      n.contentDesc ||
      n.id ||
      n.testId ||
      n.href ||
      n.placeholder ||
      n.value ||
      n.clickable ||
      n.scrollable ||
      n.focused ||
      n.selected ||
      n.checked
    ) {
      return true;
    }
    if (WEB_MEANINGFUL_TAG_RE.test(n.tagName || "")) return true;
    return false;
  }
  if (n.text || n.contentDesc || n.id) return true;
  if (n.clickable || n.longClickable || n.scrollable || n.checkable || n.focused || n.selected) return true;
  if (ANDROID_MEANINGFUL_ROLE_RE.test(n.role || "")) return true;
  return false;
}

function buildTreeIndex(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const byIndex = new Map();
  const childrenMap = new Map();
  const origToIdx = new Map();
  const keyToIdx = new Map();
  const haystackMap = new Map();
  const roots = [];

  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    const idx = typeof n.index === "number" ? n.index : i;
    byIndex.set(idx, n);
    childrenMap.set(idx, []);
    const orig = n._origNode || n;
    origToIdx.set(orig, idx);
    origToIdx.set(n, idx);
    const k = nodeKey(orig);
    if (!keyToIdx.has(k)) keyToIdx.set(k, idx);
    haystackMap.set(idx, computeSearchHaystack(n));
  }

  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    const idx = typeof n.index === "number" ? n.index : i;
    const pIdx = n.parentIndex;
    if (pIdx !== null && pIdx !== undefined && pIdx !== idx && childrenMap.has(pIdx)) {
      childrenMap.get(pIdx).push(idx);
    } else {
      roots.push(idx);
    }
  }

  // Compute clean tree depths via iterative DFS (safe for arbitrarily deep WebView DOMs)
  const depthMap = new Map();
  const parentMap = new Map();
  const stack = [];
  for (let i = roots.length - 1; i >= 0; i--) {
    stack.push([roots[i], 0, null]);
  }
  const runDfs = () => {
    while (stack.length > 0) {
      const [idx, depth, parent] = stack.pop();
      if (depthMap.has(idx)) continue;
      depthMap.set(idx, depth);
      parentMap.set(idx, parent);
      const kids = childrenMap.get(idx);
      if (kids && kids.length > 0) {
        for (let j = kids.length - 1; j >= 0; j--) {
          stack.push([kids[j], depth + 1, idx]);
        }
      }
    }
  };
  runDfs();
  for (const idx of byIndex.keys()) {
    if (!depthMap.has(idx)) {
      roots.push(idx);
      stack.push([idx, 0, null]);
      runDfs();
    }
  }

  return {
    nodes: list,
    byIndex,
    childrenMap,
    parentMap,
    depthMap,
    origToIdx,
    keyToIdx,
    haystackMap,
    roots,
  };
}

function buildSmartAndroidNodes(rawNodes) {
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) return [];
  const full = buildTreeIndex(rawNodes);

  // Iterative post-order bottom-up pass (stack-safe for deep DOM trees):
  // keep node if directly meaningful OR if it branches >= 2 kept subtrees.
  const keepSet = new Set();
  const subCount = new Map();

  const order = [];
  const visited = new Set();
  const stk = [...full.roots];
  while (stk.length > 0) {
    const idx = stk.pop();
    if (visited.has(idx)) continue;
    visited.add(idx);
    order.push(idx);
    const kids = full.childrenMap.get(idx) || [];
    for (let i = 0; i < kids.length; i++) {
      stk.push(kids[i]);
    }
  }

  for (let i = order.length - 1; i >= 0; i--) {
    const idx = order[i];
    const node = full.byIndex.get(idx);
    const kids = full.childrenMap.get(idx) || [];
    let branchCount = 0;
    for (let j = 0; j < kids.length; j++) {
      if ((subCount.get(kids[j]) || 0) > 0) branchCount++;
    }
    const direct = isAndroidNodeDirectlyMeaningful(node);
    const b = getNodeBounds(node);
    const isVisibleBranch = branchCount >= 2 && b.width > 0 && b.height > 0;
    if (direct || isVisibleBranch) {
      keepSet.add(idx);
      subCount.set(idx, Math.max(1, branchCount));
    } else {
      subCount.set(idx, branchCount);
    }
  }

  if (keepSet.size === 0) return rawNodes;

  // Preserve original order, remap parentIndex to nearest kept ancestor
  const smartNodes = [];
  for (let i = 0; i < rawNodes.length; i++) {
    const node = rawNodes[i];
    if (!keepSet.has(node.index)) continue;
    let p = node.parentIndex;
    let guard = 0;
    while (p !== null && p !== undefined && !keepSet.has(p) && guard++ < 128) {
      p = full.byIndex.get(p)?.parentIndex ?? null;
    }
    smartNodes.push({
      ...node,
      parentIndex: p !== null && p !== undefined && keepSet.has(p) ? p : null,
      _origNode: node,
    });
  }
  return smartNodes;
}

export function buildInspectorModels({ platform = "android", rawNodes = [], smartNodes = null } = {}) {
  const fullList =
    Array.isArray(rawNodes) && rawNodes.length > 0
      ? rawNodes
      : Array.isArray(smartNodes)
        ? smartNodes
        : [];
  let smartList;
  if (platform === "ios" && Array.isArray(smartNodes) && smartNodes.length > 0) {
    smartList = smartNodes;
  } else if (platform === "android") {
    smartList = buildSmartAndroidNodes(fullList);
  } else {
    smartList = fullList;
  }

  return {
    smart: buildTreeIndex(smartList),
    full: buildTreeIndex(fullList),
  };
}

function pickNodeFlagBadge(node) {
  if (node.hasWebViewDom) return { label: "WEB", cls: "web" };
  if (node.clickable || node.longClickable) return { label: "click", cls: "clk" };
  if (node.scrollable) return { label: "scroll", cls: "" };
  if (node.checkable) return { label: node.checked ? "checked" : "check", cls: "" };
  if (Array.isArray(node.traits)) {
    if (node.traits.some((t) => /button|link/i.test(t))) return { label: "btn", cls: "clk" };
    if (node.traits.some((t) => /header/i.test(t))) return { label: "hdr", cls: "" };
    if (node.traits.some((t) => /selected/i.test(t))) return { label: "sel", cls: "" };
  }
  if (/EditText|TextField|SecureTextField|SearchField|<input>|<textarea>/i.test(node.role || "")) {
    return { label: "input", cls: "clk" };
  }
  if (node.source === "webview") return { label: "dom", cls: "web" };
  return null;
}

function formatInspectMetaChip(meta, mode, smartCnt, fullCnt) {
  const parts = [];
  if (meta?.source) {
    const srcLabelMap = {
      "hybrid-cdp": "Hybrid CDP",
      "hybrid-enriched": "Hybrid",
      "hybrid-enriched-cache": "Hybrid",
      "ax-cached": "Native AX",
      "native-fast": "Fast Native",
      "dumpsys": "Fast Native",
      "uiautomator": "Native AX",
      "ios-hybrid-ax": "iOS Hybrid",
      "ios-ax": "iOS AX",
    };
    const label = srcLabelMap[meta.source] || meta.source;
    if (typeof meta.elapsedMs === "number" && meta.elapsedMs >= 0) {
      parts.push(`${label} · ${meta.elapsedMs}ms`);
    } else {
      parts.push(label);
    }
  }

  if (mode === "smart" && fullCnt > smartCnt) {
    parts.push(`${smartCnt}/${fullCnt}`);
  } else {
    parts.push(`${fullCnt} nodes`);
  }

  if (meta?.webNodeCount > 0) {
    parts.push(`${meta.webNodeCount} web`);
  }
  if (meta?.enrichmentPending) {
    parts.push("enriching…");
  }
  return parts.join(" · ");
}

export function createInspectorTreeController({
  platform = "android",
  els,
  onHoverNode,
  onSelectNode,
  onTapNode,
  onAttachNode,
  onCopyJson,
  onCopyText,
  onRefresh,
  onModeChange,
  getAttachedIndex,
}) {
  const ctrlState = {
    mode: "smart", // "smart" | "full"
    models: buildInspectorModels({ platform, rawNodes: [], smartNodes: [] }),
    expanded: new Set(),
    searchQuery: "",
    selectedIdx: null,
    hoveredIdx: null,
    flatRows: [], // [{ idx, depth, hasKids, isExpanded, kidsCount, ancestorDim }]
    visibleOrder: [],
    rowPosByIdx: new Map(), // nodeIdx -> index in flatRows
    renderedRowByIdx: new Map(), // nodeIdx -> mounted DOM row
    renderedStart: -1,
    renderedEnd: -1,
    spacerEl: null,
    viewportEl: null,
    scrollRaf: 0,
    searchDebounceTimer: null,
    appLabel: "",
    screenTitle: "",
    display: null,
    inspectMeta: null,
    loading: false,
    error: null,
    propsHeight: 224,
    propsWidth: 270,
  };

  function activeModel() {
    return ctrlState.mode === "full" ? ctrlState.models.full : ctrlState.models.smart;
  }

  function unwrapNode(node) {
    return node?._origNode || node || null;
  }

  function findIndexInModel(model, targetNode) {
    if (!targetNode || !model) return null;
    const raw = unwrapNode(targetNode);
    if (model.origToIdx.has(raw)) return model.origToIdx.get(raw);
    if (model.origToIdx.has(targetNode)) return model.origToIdx.get(targetNode);
    const k = nodeKey(raw);
    if (model.keyToIdx.has(k)) return model.keyToIdx.get(k);
    return null;
  }

  function expandDefaultDepth(model, maxDepth = 3) {
    ctrlState.expanded.clear();
    for (const [idx, depth] of model.depthMap.entries()) {
      const kids = model.childrenMap.get(idx);
      if (kids && kids.length > 0 && depth < maxDepth) {
        ctrlState.expanded.add(idx);
      }
    }
    // Always auto-expand native WebView host + its immediate <body> root so WebView DOM is immediately visible!
    for (const [idx, node] of model.byIndex.entries()) {
      if (node.hasWebViewDom) {
        expandAncestors(model, idx);
        ctrlState.expanded.add(idx);
        const kids = model.childrenMap.get(idx) || [];
        for (const k of kids) {
          ctrlState.expanded.add(k);
        }
      }
    }
  }

  function expandAncestors(model, idx) {
    let cur = model.parentMap.get(idx);
    let guard = 0;
    let changed = false;
    while (cur !== null && cur !== undefined && guard++ < 128) {
      if (!ctrlState.expanded.has(cur)) {
        ctrlState.expanded.add(cur);
        changed = true;
      }
      cur = model.parentMap.get(cur);
    }
    return changed;
  }

  function getAncestorChain(model, idx) {
    const chain = [];
    let cur = idx;
    let guard = 0;
    while (cur !== null && cur !== undefined && guard++ < 128) {
      const n = model.byIndex.get(cur);
      if (n) chain.unshift({ idx: cur, node: n });
      cur = model.parentMap.get(cur);
    }
    return chain;
  }

  function syncToolbarCounts() {
    const smartCnt = ctrlState.models.smart.nodes.length;
    const fullCnt = ctrlState.models.full.nodes.length;
    const activeCnt = activeModel().nodes.length;
    if (els.countBadge) {
      els.countBadge.textContent = String(activeCnt);
    }
    if (els.modeSeg) {
      els.modeSeg.querySelectorAll("[data-insp-mode]").forEach((btn) => {
        const isOn = btn.dataset.inspMode === ctrlState.mode;
        btn.classList.toggle("active", isOn);
        btn.setAttribute("aria-selected", String(isOn));
      });
    }
    if (els.treeMeta) {
      if (ctrlState.loading) {
        els.treeMeta.textContent = "Inspecting…";
      } else if (fullCnt === 0) {
        els.treeMeta.textContent = "0 nodes";
      } else {
        els.treeMeta.textContent = formatInspectMetaChip(
          ctrlState.inspectMeta,
          ctrlState.mode,
          smartCnt,
          fullCnt
        );
      }
    }
    if (els.searchClear) {
      els.searchClear.classList.toggle("hidden", !ctrlState.searchQuery);
    }
  }

  function ensureVirtualScaffold() {
    if (!els.treeList) return;
    if (ctrlState.spacerEl && ctrlState.spacerEl.parentElement === els.treeList) return;
    els.treeList.innerHTML = "";
    const spacer = document.createElement("div");
    spacer.className = "insp-tree-spacer";
    const viewport = document.createElement("div");
    viewport.className = "insp-tree-viewport";
    spacer.appendChild(viewport);
    els.treeList.appendChild(spacer);
    ctrlState.spacerEl = spacer;
    ctrlState.viewportEl = viewport;
  }

  function buildRowElement(item, model, q) {
    const { idx, depth, hasKids, isExpanded, kidsCount, ancestorDim } = item;
    const node = model.byIndex.get(idx);
    const isSelected = ctrlState.selectedIdx === idx;
    const isHovered = ctrlState.hoveredIdx === idx;
    const orig = unwrapNode(node);
    const attachedIdx = typeof getAttachedIndex === "function" ? getAttachedIndex(orig) : -1;

    const row = document.createElement("div");
    row.className = "insp-tree-row";
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", String(depth + 1));
    row.setAttribute("aria-selected", String(isSelected));
    if (hasKids) row.setAttribute("aria-expanded", String(isExpanded));
    row.tabIndex = isSelected || (ctrlState.selectedIdx === null && item.rowPos === 0) ? 0 : -1;
    row.dataset.nodeIdx = String(idx);

    if (isSelected) row.classList.add("selected");
    if (isHovered) row.classList.add("hovered");
    if (attachedIdx !== -1) row.classList.add("attached");
    if (ancestorDim) row.classList.add("ancestor-dim");
    if (node.source === "webview") row.classList.add("webview-node");

    // Indent guides (cap visual indent gently past depth 10 so deep Flutter/Compose/DOM trees never clip)
    const capDepth = Math.min(depth, 10);
    if (capDepth > 0) {
      const guides = document.createElement("span");
      guides.className = "insp-guides";
      for (let d = 0; d < capDepth; d++) {
        const g = document.createElement("span");
        g.className = "insp-guide";
        if (depth > 10 && d === capDepth - 1) g.classList.add("compact");
        guides.appendChild(g);
      }
      row.appendChild(guides);
    }

    // Chevron toggle (or empty spacer for leaves)
    if (hasKids) {
      const chev = document.createElement("button");
      chev.type = "button";
      chev.className = `insp-chev${isExpanded ? " open" : ""}`;
      chev.dataset.inspToggle = String(idx);
      chev.tabIndex = -1;
      chev.setAttribute("aria-label", isExpanded ? "Collapse" : "Expand");
      chev.innerHTML = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.8L7.8 6l-3.6 3.2"/></svg>`;
      row.appendChild(chev);
    } else {
      const spacer = document.createElement("span");
      spacer.className = "insp-chev-spacer";
      row.appendChild(spacer);
    }

    // Node tag / class name
    const roleShort = shortNodeRole(node);
    const roleSpan = document.createElement("span");
    const isInteractive = INTERACTIVE_ROLE_RE.test(roleShort) || node.clickable;
    const isLeafText = LEAF_TEXT_ROLE_RE.test(roleShort);
    roleSpan.className = `insp-role-tag${isInteractive ? " interactive" : isLeafText ? " leaf" : !hasKids ? " leaf" : ""}`;
    roleSpan.innerHTML = highlightMatch(roleShort, q);
    row.appendChild(roleSpan);

    // Resource ID / DOM #id / data-testid / .class hint
    const sid = shortNodeId(node);
    if (sid) {
      const idSpan = document.createElement("span");
      idSpan.className = "insp-id-tag";
      idSpan.innerHTML = `#${highlightMatch(truncateMid(sid, 28), q)}`;
      row.appendChild(idSpan);
    } else if (node.testId) {
      const idSpan = document.createElement("span");
      idSpan.className = "insp-id-tag";
      idSpan.innerHTML = `[${highlightMatch(truncateMid(node.testId, 24), q)}]`;
      row.appendChild(idSpan);
    } else if (node.source === "webview") {
      const clsHint = shortWebClassHint(node);
      if (clsHint) {
        const clsSpan = document.createElement("span");
        clsSpan.className = "insp-cls-tag";
        clsSpan.innerHTML = highlightMatch(truncateMid(clsHint, 26), q);
        row.appendChild(clsSpan);
      }
    }

    // Text / Label preview
    const txt = nodePrimaryText(node);
    if (txt) {
      const txtSpan = document.createElement("span");
      txtSpan.className = "insp-txt-tag";
      txtSpan.innerHTML = `"${highlightMatch(truncateMid(txt.replace(/\s+/g, " "), 36), q)}"`;
      row.appendChild(txtSpan);
    } else if (hasKids && !isExpanded) {
      const cntSpan = document.createElement("span");
      cntSpan.className = "insp-kid-hint";
      cntSpan.textContent = String(kidsCount);
      row.appendChild(cntSpan);
    }

    // Attached chat index pill or primary flag pill
    if (attachedIdx !== -1) {
      const att = document.createElement("span");
      att.className = "insp-att-pill";
      att.textContent = `#${attachedIdx + 1}`;
      row.appendChild(att);
    } else {
      const flag = pickNodeFlagBadge(node);
      if (flag) {
        const fl = document.createElement("span");
        fl.className = `insp-flag-pill${flag.cls ? ` ${flag.cls}` : ""}`;
        fl.textContent = flag.label;
        row.appendChild(fl);
      }
    }

    return row;
  }

  function renderVirtualWindow({ force = false, focusSelected = false } = {}) {
    if (!els.treeList || !ctrlState.viewportEl || !ctrlState.spacerEl) return;
    const total = ctrlState.flatRows.length;
    if (total === 0) return;

    const scrollTop = els.treeList.scrollTop || 0;
    const viewHeight = els.treeList.clientHeight || 360;
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - VIRTUAL_OVERSCAN);
    const visibleCount = Math.ceil(viewHeight / ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2;
    const end = Math.min(total, start + visibleCount);

    if (!force && start === ctrlState.renderedStart && end === ctrlState.renderedEnd) {
      if (focusSelected && ctrlState.selectedIdx !== null) {
        ctrlState.renderedRowByIdx.get(ctrlState.selectedIdx)?.focus({ preventScroll: true });
      }
      return;
    }

    ctrlState.renderedStart = start;
    ctrlState.renderedEnd = end;
    ctrlState.renderedRowByIdx.clear();

    const model = activeModel();
    const q = ctrlState.searchQuery.trim().toLowerCase();
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      const item = ctrlState.flatRows[i];
      const row = buildRowElement(item, model, q);
      ctrlState.renderedRowByIdx.set(item.idx, row);
      frag.appendChild(row);
    }

    ctrlState.viewportEl.style.transform = `translate3d(0, ${start * ROW_HEIGHT}px, 0)`;
    ctrlState.viewportEl.innerHTML = "";
    ctrlState.viewportEl.appendChild(frag);

    if (focusSelected && ctrlState.selectedIdx !== null) {
      ctrlState.renderedRowByIdx.get(ctrlState.selectedIdx)?.focus({ preventScroll: true });
    }
  }

  function scrollNodeIntoView(idx) {
    if (!els.treeList || idx === null || idx === undefined) return;
    const pos = ctrlState.rowPosByIdx.get(idx);
    if (pos === undefined) return;
    const rowTop = pos * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    const curTop = els.treeList.scrollTop;
    const viewH = els.treeList.clientHeight || 360;
    if (rowTop < curTop) {
      els.treeList.scrollTop = Math.max(0, rowTop - ROW_HEIGHT);
    } else if (rowBottom > curTop + viewH) {
      els.treeList.scrollTop = Math.max(0, rowBottom - viewH + ROW_HEIGHT);
    }
  }

  function renderTree({ scrollToSelected = false, focusSelected = false, preserveScrollTop = null } = {}) {
    if (!els.treeList) return;
    syncToolbarCounts();
    const model = activeModel();
    ctrlState.flatRows = [];
    ctrlState.visibleOrder = [];
    ctrlState.rowPosByIdx.clear();
    ctrlState.renderedRowByIdx.clear();
    ctrlState.renderedStart = -1;
    ctrlState.renderedEnd = -1;

    if (ctrlState.loading && model.nodes.length === 0) {
      ctrlState.spacerEl = null;
      ctrlState.viewportEl = null;
      els.treeList.innerHTML = `<div class="insp-empty">Capturing UI hierarchy…</div>`;
      return;
    }
    if (ctrlState.error && model.nodes.length === 0) {
      ctrlState.spacerEl = null;
      ctrlState.viewportEl = null;
      els.treeList.innerHTML = `<div class="insp-empty">${escHtml(ctrlState.error)}</div>`;
      return;
    }
    if (model.nodes.length === 0) {
      ctrlState.spacerEl = null;
      ctrlState.viewportEl = null;
      els.treeList.innerHTML = `<div class="insp-empty">Click <strong>Refresh</strong> to inspect the current screen hierarchy.</div>`;
      return;
    }

    const q = ctrlState.searchQuery.trim().toLowerCase();
    let matchedSet = null;
    let visibleByFilter = null;

    if (q) {
      matchedSet = new Set();
      visibleByFilter = new Set();
      for (const [idx, hay] of model.haystackMap.entries()) {
        if (hay.includes(q)) {
          matchedSet.add(idx);
          visibleByFilter.add(idx);
          let p = model.parentMap.get(idx);
          let g = 0;
          while (p !== null && p !== undefined && g++ < 128) {
            visibleByFilter.add(p);
            p = model.parentMap.get(p);
          }
        }
      }
      if (matchedSet.size === 0) {
        ctrlState.spacerEl = null;
        ctrlState.viewportEl = null;
        els.treeList.innerHTML = `<div class="insp-empty">No UI nodes match "${escHtml(ctrlState.searchQuery)}".</div>`;
        return;
      }
    }

    // Iterative flatten of expanded visible rows (stack-safe on deep WebView DOMs)
    const rendered = new Set();
    const stack = [];
    for (let i = model.roots.length - 1; i >= 0; i--) {
      stack.push([model.roots[i], 0]);
    }
    while (stack.length > 0) {
      const [idx, visualDepth] = stack.pop();
      if (rendered.has(idx)) continue;
      if (visibleByFilter && !visibleByFilter.has(idx)) continue;
      rendered.add(idx);

      const allKids = model.childrenMap.get(idx) || [];
      const kids = visibleByFilter ? allKids.filter((k) => visibleByFilter.has(k)) : allKids;
      const hasKids = kids.length > 0;
      const isExpanded = hasKids && (Boolean(q) || ctrlState.expanded.has(idx));

      const rowPos = ctrlState.flatRows.length;
      ctrlState.rowPosByIdx.set(idx, rowPos);
      ctrlState.visibleOrder.push(idx);
      ctrlState.flatRows.push({
        rowPos,
        idx,
        depth: visualDepth,
        hasKids,
        isExpanded,
        kidsCount: kids.length,
        ancestorDim: Boolean(matchedSet && !matchedSet.has(idx)),
      });

      if (isExpanded) {
        for (let j = kids.length - 1; j >= 0; j--) {
          stack.push([kids[j], visualDepth + 1]);
        }
      }
    }

    ensureVirtualScaffold();
    ctrlState.spacerEl.style.height = `${ctrlState.flatRows.length * ROW_HEIGHT}px`;

    if (preserveScrollTop !== null && preserveScrollTop !== undefined) {
      els.treeList.scrollTop = preserveScrollTop;
    } else if (scrollToSelected && ctrlState.selectedIdx !== null) {
      scrollNodeIntoView(ctrlState.selectedIdx);
    }

    renderVirtualWindow({ force: true, focusSelected });
  }

  /**
   * O(1) hover class toggle — zero DOM rebuild, zero querySelectorAll.
   */
  function updateRowHoverClasses(prevIdx, nextIdx) {
    if (prevIdx !== null && prevIdx !== undefined) {
      ctrlState.renderedRowByIdx.get(prevIdx)?.classList.remove("hovered");
    }
    if (nextIdx !== null && nextIdx !== undefined) {
      ctrlState.renderedRowByIdx.get(nextIdx)?.classList.add("hovered");
    }
  }

  /**
   * O(1) selection class toggle when tree structure did not change.
   */
  function updateSelectionInPlace(prevIdx, nextIdx, { scrollToSelected = false, focusSelected = false } = {}) {
    if (prevIdx !== null && prevIdx !== undefined) {
      const prevRow = ctrlState.renderedRowByIdx.get(prevIdx);
      if (prevRow) {
        prevRow.classList.remove("selected");
        prevRow.setAttribute("aria-selected", "false");
        prevRow.tabIndex = -1;
      }
    }
    if (scrollToSelected && nextIdx !== null && nextIdx !== undefined) {
      scrollNodeIntoView(nextIdx);
      renderVirtualWindow({ force: false });
    }
    if (nextIdx !== null && nextIdx !== undefined) {
      const nextRow = ctrlState.renderedRowByIdx.get(nextIdx);
      if (nextRow) {
        nextRow.classList.add("selected");
        nextRow.setAttribute("aria-selected", "true");
        nextRow.tabIndex = 0;
        if (focusSelected) nextRow.focus({ preventScroll: true });
      }
    }
  }

  function renderProperties() {
    if (!els.propsPane) return;
    const model = activeModel();
    const node = ctrlState.selectedIdx !== null ? model.byIndex.get(ctrlState.selectedIdx) : null;

    if (!node) {
      const smartCnt = ctrlState.models.smart.nodes.length;
      const fullCnt = ctrlState.models.full.nodes.length;
      const scope = ctrlState.appLabel ? ` · ${escHtml(ctrlState.appLabel)}` : "";
      els.propsPane.innerHTML = `
        <div class="insp-props-empty">
          <div class="insp-props-empty-title">Select a UI component</div>
          <div class="insp-props-empty-sub">Click any element on the live screen or in the UI tree above to inspect bounds, attributes, and attach to chat.</div>
          ${fullCnt > 0 ? `<div class="insp-props-empty-meta">${smartCnt} smart / ${fullCnt} total nodes${scope}</div>` : ""}
        </div>`;
      return;
    }

    const orig = unwrapNode(node);
    const b = getNodeBounds(node);
    const roleShort = shortNodeRole(node);
    const sid = shortNodeId(node);
    const title = sid ? `${roleShort}#${sid}` : roleShort;
    const unit = platform === "ios" ? "pt" : "px";
    const attachedIdx = typeof getAttachedIndex === "function" ? getAttachedIndex(orig) : -1;
    const attachLabel = attachedIdx !== -1 ? `✓ #${attachedIdx + 1}` : "+ Chat";
    const chain = getAncestorChain(model, ctrlState.selectedIdx);
    const tailChain = chain.length > 5 ? chain.slice(chain.length - 5) : chain;

    // Build identity rows
    const idRows = [];
    if (node.source === "webview" && node.tagName) {
      idRows.push({ k: "tag", v: `<${node.tagName}>`, raw: node.tagName, cls: "" });
      if (node.id) idRows.push({ k: "id", v: `#${node.id}`, raw: node.id, cls: "id" });
      if (node.webClasses) idRows.push({ k: "class", v: node.webClasses, raw: node.webClasses, cls: "" });
      if (node.testId) idRows.push({ k: "data-testid", v: node.testId, raw: node.testId, cls: "id" });
      if (node.ariaRole) idRows.push({ k: "role", v: node.ariaRole, cls: "" });
      if (node.text) idRows.push({ k: "text", v: `"${node.text}"`, raw: node.text, cls: "str" });
      if (node.contentDesc) idRows.push({ k: "aria-label", v: `"${node.contentDesc}"`, raw: node.contentDesc, cls: "str" });
      if (node.placeholder) idRows.push({ k: "placeholder", v: `"${node.placeholder}"`, raw: node.placeholder, cls: "str" });
      if (node.value) idRows.push({ k: "value", v: `"${node.value}"`, raw: node.value, cls: "str" });
      if (node.href) idRows.push({ k: "href", v: node.href, raw: node.href, cls: "str" });
      if (node.src) idRows.push({ k: "src", v: node.src, raw: node.src, cls: "str" });
      if (node.webUrl) idRows.push({ k: "page", v: node.webUrl, raw: node.webUrl, cls: "" });
    } else if (platform === "android") {
      if (node.className) idRows.push({ k: "class", v: node.className, cls: "" });
      if (node.id) idRows.push({ k: "resource-id", v: node.id, cls: "id" });
      if (node.text) idRows.push({ k: "text", v: `"${node.text}"`, raw: node.text, cls: "str" });
      if (node.contentDesc) idRows.push({ k: "content-desc", v: `"${node.contentDesc}"`, raw: node.contentDesc, cls: "str" });
      if (node.webUrl) idRows.push({ k: "url", v: node.webUrl, raw: node.webUrl, cls: "str" });
      if (node.packageName) idRows.push({ k: "package", v: node.packageName, cls: "" });
    } else {
      idRows.push({ k: "role", v: node.role || roleShort, cls: "" });
      if (node.source === "webview") idRows.push({ k: "layer", v: "WKWebView DOM", cls: "id" });
      if (node.subrole) idRows.push({ k: "subrole", v: node.subrole, cls: "" });
      if (node.id) idRows.push({ k: "identifier", v: node.id, cls: "id" });
      if (node.label) idRows.push({ k: "label", v: `"${node.label}"`, raw: node.label, cls: "str" });
      if (node.value) idRows.push({ k: "value", v: `"${node.value}"`, raw: node.value, cls: "str" });
      if (node.help) idRows.push({ k: "help", v: node.help, cls: "" });
    }

    // Optional CSS section for WebView DOM nodes
    const cssRows = [];
    if (node.css && typeof node.css === "object") {
      if (node.css.display) cssRows.push({ k: "display", v: node.css.display });
      if (node.css.fontSize) cssRows.push({ k: "font-size", v: node.css.fontSize });
      if (node.css.color) cssRows.push({ k: "color", v: node.css.color });
      if (node.css.backgroundColor) cssRows.push({ k: "background", v: node.css.backgroundColor });
    }

    // Build state flags / traits
    const flags = [];
    if (node.source === "webview") flags.push({ label: "webview", on: true });
    if (platform === "android") {
      flags.push(
        { label: "clickable", on: Boolean(node.clickable) },
        { label: "enabled", on: node.enabled !== false },
        { label: "scrollable", on: Boolean(node.scrollable) },
        { label: "checkable", on: Boolean(node.checkable) },
        { label: "checked", on: Boolean(node.checked) },
        { label: "focused", on: Boolean(node.focused) },
        { label: "selected", on: Boolean(node.selected) }
      );
      if (node.longClickable) flags.push({ label: "long-click", on: true });
    } else {
      flags.push({ label: node.enabled !== false ? "enabled" : "disabled", on: node.enabled !== false });
      if (Array.isArray(node.traits)) {
        for (const t of node.traits) flags.push({ label: t, on: true });
      }
      if (Array.isArray(node.customActions)) {
        for (const a of node.customActions) flags.push({ label: `action:${a}`, on: true });
      }
    }

    const allCopyRows = [...idRows, ...cssRows];

    els.propsPane.innerHTML = `
      <div class="insp-props-head">
        <span class="insp-props-title" title="${escHtml(title)}">${escHtml(title)}</span>
        <div class="insp-props-actions">
          <button type="button" class="insp-act-btn" data-insp-act="tap" data-tip="Tap component center (${b.cx}, ${b.cy})">Tap</button>
          <button type="button" class="insp-act-btn" data-insp-act="json" data-tip="Copy node JSON">JSON</button>
          <button type="button" class="insp-act-btn ${attachedIdx !== -1 ? "attached" : "accent"}" data-insp-act="attach" data-tip="${attachedIdx !== -1 ? "Attached in chat" : "Attach component + cropped preview to chat"}">${escHtml(attachLabel)}</button>
        </div>
      </div>
      ${
        tailChain.length > 1
          ? `<div class="insp-props-crumbs">${
              chain.length > 5 ? `<span class="insp-crumb-sep">… ›</span>` : ""
            }${tailChain
              .map((c, i) => {
                const isLast = i === tailChain.length - 1;
                const lbl = shortNodeRole(c.node) + (shortNodeId(c.node) ? `#${shortNodeId(c.node)}` : "");
                return `${i > 0 ? `<span class="insp-crumb-sep">›</span>` : ""}<button type="button" class="insp-crumb-btn${isLast ? " cur" : ""}" data-crumb-idx="${c.idx}">${escHtml(lbl)}</button>`;
              })
              .join("")}</div>`
          : ""
      }
      <div class="insp-props-body">
        <div class="insp-bounds-card">
          <div class="insp-bounds-rect">${b.width} × ${b.height}</div>
          <div class="insp-bounds-meta">
            <span>pos: <strong>${b.x}, ${b.y}</strong> ${unit}</span>
            <span>center: <strong>(${b.cx}, ${b.cy})</strong></span>
            <span class="insp-bounds-raw">[${b.x},${b.y}][${b.x + b.width},${b.y + b.height}]</span>
          </div>
        </div>
        <div class="insp-prop-sec">${node.source === "webview" ? "DOM Identity" : "Identity"}</div>
        <div class="insp-prop-grid">
          ${idRows
            .map(
              (r, i) =>
                `<span class="insp-pk">${escHtml(r.k)}</span><button type="button" class="insp-pv ${r.cls || ""}" data-copy-idx="${i}" title="Click to copy: ${escHtml(r.raw ?? r.v)}">${escHtml(r.v)}</button>`
            )
            .join("")}
        </div>
        ${
          cssRows.length > 0
            ? `<div class="insp-prop-sec">Computed CSS</div>
        <div class="insp-prop-grid">
          ${cssRows
            .map(
              (r, i) =>
                `<span class="insp-pk">${escHtml(r.k)}</span><button type="button" class="insp-pv" data-copy-idx="${idRows.length + i}" title="Click to copy: ${escHtml(r.v)}">${escHtml(r.v)}</button>`
            )
            .join("")}
        </div>`
            : ""
        }
        <div class="insp-prop-sec">${platform === "ios" ? "State & Traits" : "State Flags"}</div>
        <div class="insp-flags-row">
          ${flags.map((f) => `<span class="insp-flag-chip${f.on ? " on" : ""}">${escHtml(f.label)}</span>`).join("")}
        </div>
      </div>
    `;

    // Wire action buttons
    els.propsPane.querySelector('[data-insp-act="tap"]')?.addEventListener("click", () => onTapNode?.(orig));
    els.propsPane.querySelector('[data-insp-act="json"]')?.addEventListener("click", () => onCopyJson?.(orig));
    els.propsPane.querySelector('[data-insp-act="attach"]')?.addEventListener("click", () => onAttachNode?.(orig));

    // Wire clickable breadcrumb ancestors
    els.propsPane.querySelectorAll("[data-crumb-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const targetIdx = Number(btn.dataset.crumbIdx);
        const targetNode = activeModel().byIndex.get(targetIdx);
        if (!targetNode) return;
        const prevIdx = ctrlState.selectedIdx;
        ctrlState.selectedIdx = targetIdx;
        const expandedChanged = expandAncestors(activeModel(), targetIdx);
        if (expandedChanged) {
          renderTree({ scrollToSelected: true });
        } else {
          updateSelectionInPlace(prevIdx, targetIdx, { scrollToSelected: true });
        }
        renderProperties();
        onSelectNode?.(unwrapNode(targetNode));
      });
    });

    // Wire click-to-copy on any property value
    els.propsPane.querySelectorAll("[data-copy-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = allCopyRows[Number(btn.dataset.copyIdx)];
        if (!item) return;
        onCopyText?.(item.raw ?? item.v, item.k);
      });
    });
  }

  // ── Virtualized Scroll & Delegated Tree Interactions ───────────────────────

  els.treeList?.addEventListener(
    "scroll",
    () => {
      if (ctrlState.scrollRaf) return;
      ctrlState.scrollRaf = requestAnimationFrame(() => {
        ctrlState.scrollRaf = 0;
        renderVirtualWindow({ force: false });
      });
    },
    { passive: true }
  );

  // Recompute virtual window when tree pane is resized (dock switch or split drag)
  if (els.treeList && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (ctrlState.flatRows.length > 0) {
        renderVirtualWindow({ force: false });
      }
    });
    ro.observe(els.treeList);
  }

  els.treeList?.addEventListener("pointermove", (e) => {
    const row = e.target.closest(".insp-tree-row");
    if (!row) return;
    const idx = Number(row.dataset.nodeIdx);
    if (!Number.isFinite(idx) || ctrlState.hoveredIdx === idx) return;
    const prevIdx = ctrlState.hoveredIdx;
    ctrlState.hoveredIdx = idx;
    updateRowHoverClasses(prevIdx, idx);
    const node = activeModel().byIndex.get(idx);
    if (node) onHoverNode?.(unwrapNode(node));
  });

  els.treeList?.addEventListener("pointerleave", () => {
    if (ctrlState.hoveredIdx !== null) {
      const prevIdx = ctrlState.hoveredIdx;
      ctrlState.hoveredIdx = null;
      updateRowHoverClasses(prevIdx, null);
      onHoverNode?.(null);
    }
  });

  els.treeList?.addEventListener("click", (e) => {
    const toggleBtn = e.target.closest("[data-insp-toggle]");
    if (toggleBtn) {
      e.stopPropagation();
      const idx = Number(toggleBtn.dataset.inspToggle);
      if (!Number.isFinite(idx)) return;
      const keepTop = els.treeList.scrollTop;
      if (ctrlState.expanded.has(idx)) ctrlState.expanded.delete(idx);
      else ctrlState.expanded.add(idx);
      renderTree({ preserveScrollTop: keepTop });
      return;
    }

    const row = e.target.closest(".insp-tree-row");
    if (!row) return;
    const idx = Number(row.dataset.nodeIdx);
    if (!Number.isFinite(idx)) return;
    const model = activeModel();
    const node = model.byIndex.get(idx);
    if (!node) return;
    const prevIdx = ctrlState.selectedIdx;
    ctrlState.selectedIdx = idx;
    const expandedChanged = expandAncestors(model, idx);
    if (expandedChanged) {
      renderTree({ preserveScrollTop: els.treeList.scrollTop });
    } else {
      updateSelectionInPlace(prevIdx, idx);
    }
    renderProperties();
    onSelectNode?.(unwrapNode(node));
  });

  els.treeList?.addEventListener("dblclick", (e) => {
    if (e.target.closest("[data-insp-toggle]")) return;
    const row = e.target.closest(".insp-tree-row");
    if (!row) return;
    const idx = Number(row.dataset.nodeIdx);
    if (!Number.isFinite(idx)) return;
    const model = activeModel();
    const kids = model.childrenMap.get(idx) || [];
    if (kids.length > 0) {
      const keepTop = els.treeList.scrollTop;
      if (ctrlState.expanded.has(idx)) ctrlState.expanded.delete(idx);
      else ctrlState.expanded.add(idx);
      renderTree({ preserveScrollTop: keepTop });
    } else {
      const node = model.byIndex.get(idx);
      if (node) onAttachNode?.(unwrapNode(node));
    }
  });

  // ── Toolbar Controls ───────────────────────────────────────────────────────

  const clearSearchFilter = () => {
    if (ctrlState.searchDebounceTimer) {
      clearTimeout(ctrlState.searchDebounceTimer);
      ctrlState.searchDebounceTimer = null;
    }
    if (els.searchInput) els.searchInput.value = "";
    ctrlState.searchQuery = "";
    if (ctrlState.selectedIdx !== null) {
      expandAncestors(activeModel(), ctrlState.selectedIdx);
    }
    renderTree({ scrollToSelected: ctrlState.selectedIdx !== null });
  };

  els.searchInput?.addEventListener("input", () => {
    const prev = ctrlState.searchQuery;
    const next = els.searchInput.value;
    if (els.searchClear) els.searchClear.classList.toggle("hidden", !next);
    if (ctrlState.searchDebounceTimer) clearTimeout(ctrlState.searchDebounceTimer);
    ctrlState.searchDebounceTimer = setTimeout(() => {
      ctrlState.searchDebounceTimer = null;
      ctrlState.searchQuery = next;
      if (prev && !next && ctrlState.selectedIdx !== null) {
        expandAncestors(activeModel(), ctrlState.selectedIdx);
        renderTree({ scrollToSelected: true });
      } else {
        renderTree();
      }
    }, next ? SEARCH_DEBOUNCE_MS : 0);
  });

  els.searchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      clearSearchFilter();
    }
  });
  els.searchClear?.addEventListener("click", () => {
    clearSearchFilter();
    els.searchInput?.focus();
  });

  els.modeSeg?.querySelectorAll("[data-insp-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.inspMode === "full" ? "full" : "smart";
      setMode(next);
    });
  });

  els.btnExpandToggle?.addEventListener("click", () => {
    const model = activeModel();
    let expandableCount = 0;
    for (const kids of model.childrenMap.values()) {
      if (kids.length > 0) expandableCount++;
    }
    if (ctrlState.expanded.size >= Math.max(1, Math.floor(expandableCount * 0.7))) {
      ctrlState.expanded.clear();
      for (const r of model.roots) ctrlState.expanded.add(r);
    } else {
      for (const [idx, kids] of model.childrenMap.entries()) {
        if (kids.length > 0) ctrlState.expanded.add(idx);
      }
    }
    renderTree();
  });

  els.btnRefresh?.addEventListener("click", () => onRefresh?.());

  // WAI-ARIA Tree Keyboard Navigation (↑ ↓ ← → Enter)
  els.treeList?.addEventListener("keydown", (e) => {
    const order = ctrlState.visibleOrder;
    if (!order.length) return;
    const model = activeModel();
    const curPos = ctrlState.selectedIdx !== null ? ctrlState.rowPosByIdx.get(ctrlState.selectedIdx) ?? -1 : -1;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const prevIdx = ctrlState.selectedIdx;
      const nextIdx = order[Math.min(order.length - 1, curPos + 1)];
      ctrlState.selectedIdx = nextIdx;
      updateSelectionInPlace(prevIdx, nextIdx, { scrollToSelected: true, focusSelected: true });
      renderProperties();
      onSelectNode?.(unwrapNode(model.byIndex.get(nextIdx)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIdx = ctrlState.selectedIdx;
      const prevNodeIdx = order[Math.max(0, curPos <= 0 ? 0 : curPos - 1)];
      ctrlState.selectedIdx = prevNodeIdx;
      updateSelectionInPlace(prevIdx, prevNodeIdx, { scrollToSelected: true, focusSelected: true });
      renderProperties();
      onSelectNode?.(unwrapNode(model.byIndex.get(prevNodeIdx)));
    } else if (e.key === "ArrowRight" && ctrlState.selectedIdx !== null) {
      e.preventDefault();
      const kids = model.childrenMap.get(ctrlState.selectedIdx) || [];
      if (kids.length > 0) {
        if (!ctrlState.expanded.has(ctrlState.selectedIdx)) {
          ctrlState.expanded.add(ctrlState.selectedIdx);
          renderTree({ preserveScrollTop: els.treeList.scrollTop, focusSelected: true });
        } else {
          const prevIdx = ctrlState.selectedIdx;
          ctrlState.selectedIdx = kids[0];
          updateSelectionInPlace(prevIdx, kids[0], { scrollToSelected: true, focusSelected: true });
          renderProperties();
          onSelectNode?.(unwrapNode(model.byIndex.get(kids[0])));
        }
      }
    } else if (e.key === "ArrowLeft" && ctrlState.selectedIdx !== null) {
      e.preventDefault();
      const kids = model.childrenMap.get(ctrlState.selectedIdx) || [];
      if (kids.length > 0 && ctrlState.expanded.has(ctrlState.selectedIdx)) {
        ctrlState.expanded.delete(ctrlState.selectedIdx);
        renderTree({ preserveScrollTop: els.treeList.scrollTop, focusSelected: true });
      } else {
        const parentIdx = model.parentMap.get(ctrlState.selectedIdx);
        if (parentIdx !== null && parentIdx !== undefined) {
          const prevIdx = ctrlState.selectedIdx;
          ctrlState.selectedIdx = parentIdx;
          updateSelectionInPlace(prevIdx, parentIdx, { scrollToSelected: true, focusSelected: true });
          renderProperties();
          onSelectNode?.(unwrapNode(model.byIndex.get(parentIdx)));
        }
      }
    } else if ((e.key === "Enter" || e.key === " ") && ctrlState.selectedIdx !== null) {
      e.preventDefault();
      onAttachNode?.(unwrapNode(model.byIndex.get(ctrlState.selectedIdx)));
    }
  });

  // Option A Draggable Split Resizer (Vertical in Side Dock, Horizontal in Bottom Dock)
  if (els.splitResizer && els.splitContainer && els.propsPane) {
    let dragging = false;
    let isHoriz = false;
    let startPos = 0;
    let startSize = 224;

    const isHorizontalSplit = () => {
      const style = getComputedStyle(els.splitContainer);
      return style.flexDirection === "row";
    };

    els.splitResizer.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragging = true;
      isHoriz = isHorizontalSplit();
      startPos = isHoriz ? e.clientX : e.clientY;
      const rect = els.propsPane.getBoundingClientRect();
      startSize = isHoriz ? rect.width : rect.height;
      els.splitResizer.classList.add("active");
      try {
        els.splitResizer.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    });

    els.splitResizer.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const hostRect = els.splitContainer.getBoundingClientRect();
      if (isHoriz) {
        const maxW = Math.max(200, Math.round(hostRect.width - 180));
        const nextW = Math.max(190, Math.min(maxW, Math.round(startSize + (startPos - e.clientX))));
        ctrlState.propsWidth = nextW;
        els.splitContainer.style.setProperty("--insp-props-w", `${nextW}px`);
      } else {
        const maxH = Math.max(140, Math.round(hostRect.height - 120));
        const nextH = Math.max(130, Math.min(maxH, Math.round(startSize + (startPos - e.clientY))));
        ctrlState.propsHeight = nextH;
        els.splitContainer.style.setProperty("--insp-props-h", `${nextH}px`);
      }
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      els.splitResizer.classList.remove("active");
    };
    els.splitResizer.addEventListener("pointerup", endDrag);
    els.splitResizer.addEventListener("pointercancel", endDrag);
    els.splitResizer.addEventListener("dblclick", () => {
      els.splitContainer.style.removeProperty("--insp-props-h");
      els.splitContainer.style.removeProperty("--insp-props-w");
    });
  }

  function setMode(nextMode) {
    const normalized = nextMode === "full" ? "full" : "smart";
    if (ctrlState.mode === normalized) return;
    const prevNode =
      ctrlState.selectedIdx !== null ? unwrapNode(activeModel().byIndex.get(ctrlState.selectedIdx)) : null;
    ctrlState.mode = normalized;
    const model = activeModel();
    expandDefaultDepth(model, normalized === "full" ? 4 : 3);
    ctrlState.selectedIdx = findIndexInModel(model, prevNode);
    if (ctrlState.selectedIdx !== null) expandAncestors(model, ctrlState.selectedIdx);
    ctrlState.hoveredIdx = null;
    renderTree({ scrollToSelected: true });
    renderProperties();
    onModeChange?.(ctrlState.mode, getActiveElements());
  }

  function getActiveElements() {
    return activeModel().nodes.map((n) => unwrapNode(n));
  }

  function setLoading(flag) {
    ctrlState.loading = Boolean(flag);
    if (flag) ctrlState.error = null;
    if (els.btnRefresh) els.btnRefresh.classList.toggle("spinning", ctrlState.loading);
    renderTree();
  }

  function setError(message) {
    ctrlState.loading = false;
    ctrlState.error = message || "Failed to inspect UI hierarchy";
    if (els.btnRefresh) els.btnRefresh.classList.remove("spinning");
    renderTree();
    renderProperties();
  }

  function setData({
    rawNodes = [],
    smartNodes = null,
    display = null,
    appLabel = "",
    screenTitle = "",
    inspectMeta = null,
    preserveView = false,
  } = {}) {
    const prevModel = activeModel();
    const prevSelected =
      ctrlState.selectedIdx !== null ? unwrapNode(prevModel.byIndex.get(ctrlState.selectedIdx)) : null;
    const prevScrollTop = preserveView && els.treeList ? els.treeList.scrollTop : null;

    // Remember expanded node keys when preserving view (e.g. seamless Stage 2 background enrichment)
    let prevExpandedKeys = null;
    if (preserveView && ctrlState.expanded.size > 0) {
      prevExpandedKeys = new Set();
      for (const idx of ctrlState.expanded) {
        const n = prevModel.byIndex.get(idx);
        if (n) prevExpandedKeys.add(nodeKey(unwrapNode(n)));
      }
    }

    ctrlState.loading = false;
    ctrlState.error = null;
    ctrlState.display = display;
    ctrlState.appLabel = appLabel || "";
    ctrlState.screenTitle = screenTitle || "";
    ctrlState.inspectMeta = inspectMeta || null;
    ctrlState.models = buildInspectorModels({ platform, rawNodes, smartNodes });

    const model = activeModel();
    if (preserveView && prevExpandedKeys && prevExpandedKeys.size > 0) {
      ctrlState.expanded.clear();
      let restored = 0;
      for (const [k, idx] of model.keyToIdx.entries()) {
        if (prevExpandedKeys.has(k)) {
          ctrlState.expanded.add(idx);
          restored++;
        }
      }
      if (restored === 0) {
        expandDefaultDepth(model, ctrlState.mode === "full" ? 4 : 3);
      } else {
        // Still keep WebView hosts expanded
        for (const [idx, node] of model.byIndex.entries()) {
          if (node.hasWebViewDom) {
            expandAncestors(model, idx);
            ctrlState.expanded.add(idx);
          }
        }
      }
    } else {
      expandDefaultDepth(model, ctrlState.mode === "full" ? 4 : 3);
    }

    ctrlState.selectedIdx = findIndexInModel(model, prevSelected);
    if (ctrlState.selectedIdx !== null) expandAncestors(model, ctrlState.selectedIdx);
    ctrlState.hoveredIdx = null;

    if (els.btnRefresh) els.btnRefresh.classList.remove("spinning");
    renderTree({
      scrollToSelected: !preserveView && ctrlState.selectedIdx !== null,
      preserveScrollTop: preserveView ? prevScrollTop : null,
    });
    renderProperties();
    return getActiveElements();
  }

  function selectExternalNode(origNode, { scrollTree = true } = {}) {
    const model = activeModel();
    let idx = findIndexInModel(model, origNode);
    // If user selected a raw node hidden in Smart mode, walk up to nearest kept ancestor
    if (idx === null && origNode && ctrlState.mode === "smart" && typeof origNode.parentIndex === "number") {
      let p = origNode.parentIndex;
      let g = 0;
      while (p !== null && p !== undefined && g++ < 128) {
        if (model.byIndex.has(p)) {
          idx = p;
          break;
        }
        p = ctrlState.models.full.byIndex.get(p)?.parentIndex ?? null;
      }
    }
    const prevIdx = ctrlState.selectedIdx;
    ctrlState.selectedIdx = idx;
    const expandedChanged = idx !== null ? expandAncestors(model, idx) : false;
    if (expandedChanged) {
      renderTree({ scrollToSelected: scrollTree && idx !== null });
    } else {
      updateSelectionInPlace(prevIdx, idx, { scrollToSelected: scrollTree && idx !== null });
    }
    renderProperties();
  }

  function hoverExternalNode(origNode) {
    const model = activeModel();
    const nextIdx = findIndexInModel(model, origNode);
    if (nextIdx === ctrlState.hoveredIdx) return;
    const prevIdx = ctrlState.hoveredIdx;
    ctrlState.hoveredIdx = nextIdx;
    updateRowHoverClasses(prevIdx, nextIdx);
  }

  function syncAttached() {
    renderVirtualWindow({ force: true });
    renderProperties();
  }

  return {
    setData,
    setLoading,
    setError,
    setMode,
    getMode: () => ctrlState.mode,
    getActiveElements,
    selectExternalNode,
    hoverExternalNode,
    syncAttached,
    renderProperties,
  };
}
