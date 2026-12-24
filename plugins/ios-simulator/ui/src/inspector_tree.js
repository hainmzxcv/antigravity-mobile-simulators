// Shared Layout Inspector UI Tree & Properties Engine (AGY Minimal)
// Used identically by both Android Emulator and iOS Simulator MCP App UIs.

const ANDROID_MEANINGFUL_ROLE_RE =
  /EditText|Button|ImageButton|Switch|CheckBox|RadioButton|Tab|WebView|ImageView|ProgressBar|SeekBar|Spinner|RecyclerView|ListView|ScrollView|HorizontalScrollView|NestedScrollView|ViewPager|Toolbar|ActionBar|NavigationBar|BottomNavigation|CardView|Dialog|DrawerLayout|Chip|FloatingActionButton/i;

const INTERACTIVE_ROLE_RE =
  /Button|ImageButton|EditText|TextField|SecureTextField|SearchField|TextArea|Switch|CheckBox|RadioButton|Slider|SeekBar|Link|Tab|Chip|FloatingActionButton|Stepper|Picker|PopUpButton|MenuButton|SegmentedControl/i;

const LEAF_TEXT_ROLE_RE = /TextView|StaticText|Heading|Label/i;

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

export function nodePrimaryText(node) {
  if (!node) return "";
  return String(node.text || node.label || node.contentDesc || node.value || "").trim();
}

export function nodeKey(node) {
  if (!node) return "";
  const b = getNodeBounds(node);
  return `${node.role || ""}|${node.id || ""}|${nodePrimaryText(node)}|${b.x},${b.y},${b.width},${b.height}`;
}

function isAndroidNodeDirectlyMeaningful(n) {
  if (!n) return false;
  const b = getNodeBounds(n);
  if (b.width <= 0 || b.height <= 0) return false;
  if (n.text || n.contentDesc || n.id) return true;
  if (n.clickable || n.longClickable || n.scrollable || n.checkable || n.focused || n.selected) return true;
  if (ANDROID_MEANINGFUL_ROLE_RE.test(n.role || "")) return true;
  return false;
}

function buildTreeIndex(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const byIndex = new Map();
  const childrenMap = new Map();
  const roots = [];

  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    const idx = typeof n.index === "number" ? n.index : i;
    byIndex.set(idx, n);
    childrenMap.set(idx, []);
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

  // Compute clean tree depths via DFS
  const depthMap = new Map();
  const parentMap = new Map();
  const visit = (idx, depth, parent) => {
    if (depthMap.has(idx)) return;
    depthMap.set(idx, depth);
    parentMap.set(idx, parent);
    const kids = childrenMap.get(idx) || [];
    for (const k of kids) visit(k, depth + 1, idx);
  };
  for (const r of roots) visit(r, 0, null);
  for (const idx of byIndex.keys()) {
    if (!depthMap.has(idx)) {
      roots.push(idx);
      visit(idx, 0, null);
    }
  }

  return {
    nodes: list,
    byIndex,
    childrenMap,
    parentMap,
    depthMap,
    roots,
  };
}

function buildSmartAndroidNodes(rawNodes) {
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) return [];
  const full = buildTreeIndex(rawNodes);

  // Bottom-up pass: keep node if directly meaningful OR if it branches >= 2 kept subtrees
  const keepSet = new Set();
  const keptDescCount = new Map();

  const walkCount = (idx) => {
    const node = full.byIndex.get(idx);
    const kids = full.childrenMap.get(idx) || [];
    let branchCount = 0;
    for (const k of kids) {
      const sub = walkCount(k);
      if (sub > 0) branchCount++;
    }
    const direct = isAndroidNodeDirectlyMeaningful(node);
    const isVisibleBranch = branchCount >= 2 && getNodeBounds(node).width > 0 && getNodeBounds(node).height > 0;
    if (direct || isVisibleBranch) {
      keepSet.add(idx);
      keptDescCount.set(idx, Math.max(1, branchCount));
      return 1;
    }
    keptDescCount.set(idx, branchCount);
    return branchCount;
  };

  for (const r of full.roots) walkCount(r);

  if (keepSet.size === 0) return rawNodes;

  // Preserve original order, remap parentIndex to nearest kept ancestor
  const smartNodes = [];
  for (const node of rawNodes) {
    if (!keepSet.has(node.index)) continue;
    let p = node.parentIndex;
    while (p !== null && p !== undefined && !keepSet.has(p)) {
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
  const fullList = Array.isArray(rawNodes) && rawNodes.length > 0 ? rawNodes : Array.isArray(smartNodes) ? smartNodes : [];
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

function getNodeSearchHaystack(node) {
  return [
    node.role,
    node.className,
    node.subrole,
    node.id,
    node.shortId,
    node.text,
    node.label,
    node.contentDesc,
    node.value,
    node.help,
    node.packageName,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function pickNodeFlagBadge(node) {
  if (node.clickable || node.longClickable) return { label: "click", cls: "clk" };
  if (node.scrollable) return { label: "scroll", cls: "" };
  if (node.checkable) return { label: node.checked ? "checked" : "check", cls: "" };
  if (Array.isArray(node.traits)) {
    if (node.traits.some((t) => /button|link/i.test(t))) return { label: "btn", cls: "clk" };
    if (node.traits.some((t) => /header/i.test(t))) return { label: "hdr", cls: "" };
    if (node.traits.some((t) => /selected/i.test(t))) return { label: "sel", cls: "" };
  }
  if (/EditText|TextField|SecureTextField|SearchField/i.test(node.role || "")) {
    return { label: "input", cls: "clk" };
  }
  return null;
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
    visibleOrder: [], // ordered list of visible node indices for keyboard navigation
    appLabel: "",
    screenTitle: "",
    display: null,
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
    if (typeof raw?.index === "number" && model.byIndex.has(raw.index)) {
      const cand = model.byIndex.get(raw.index);
      if (cand === raw || cand._origNode === raw || nodeKey(cand) === nodeKey(raw)) {
        return raw.index;
      }
    }
    // Fallback match by key
    const k = nodeKey(raw);
    for (const [idx, cand] of model.byIndex.entries()) {
      if (cand === raw || cand._origNode === raw || nodeKey(cand) === k) return idx;
    }
    return null;
  }

  function expandDefaultDepth(model, maxDepth = 3) {
    ctrlState.expanded.clear();
    for (const [idx, depth] of model.depthMap.entries()) {
      const kids = model.childrenMap.get(idx) || [];
      if (kids.length > 0 && depth < maxDepth) {
        ctrlState.expanded.add(idx);
      }
    }
  }

  function expandAncestors(model, idx) {
    let cur = model.parentMap.get(idx);
    let guard = 0;
    while (cur !== null && cur !== undefined && guard++ < 64) {
      ctrlState.expanded.add(cur);
      cur = model.parentMap.get(cur);
    }
  }

  function getAncestorChain(model, idx) {
    const chain = [];
    let cur = idx;
    let guard = 0;
    while (cur !== null && cur !== undefined && guard++ < 64) {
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
      } else if (ctrlState.mode === "smart" && fullCnt > smartCnt) {
        els.treeMeta.textContent = `${smartCnt} smart · ${fullCnt - smartCnt} wrappers hidden`;
      } else {
        els.treeMeta.textContent = `${fullCnt} total nodes`;
      }
    }
    if (els.searchClear) {
      els.searchClear.classList.toggle("hidden", !ctrlState.searchQuery);
    }
  }

  function renderTree({ scrollToSelected = false, focusSelected = false } = {}) {
    if (!els.treeList) return;
    syncToolbarCounts();
    const model = activeModel();
    ctrlState.visibleOrder = [];

    if (ctrlState.loading && model.nodes.length === 0) {
      els.treeList.innerHTML = `<div class="insp-empty">Capturing UI hierarchy…</div>`;
      return;
    }
    if (ctrlState.error && model.nodes.length === 0) {
      els.treeList.innerHTML = `<div class="insp-empty">${escHtml(ctrlState.error)}</div>`;
      return;
    }
    if (model.nodes.length === 0) {
      els.treeList.innerHTML = `<div class="insp-empty">Click <strong>Refresh</strong> to inspect the current screen hierarchy.</div>`;
      return;
    }

    const q = ctrlState.searchQuery.trim().toLowerCase();
    let matchedSet = null;
    let visibleByFilter = null;

    if (q) {
      matchedSet = new Set();
      visibleByFilter = new Set();
      for (const [idx, node] of model.byIndex.entries()) {
        if (getNodeSearchHaystack(node).includes(q)) {
          matchedSet.add(idx);
          visibleByFilter.add(idx);
          let p = model.parentMap.get(idx);
          let g = 0;
          while (p !== null && p !== undefined && g++ < 64) {
            visibleByFilter.add(p);
            p = model.parentMap.get(p);
          }
        }
      }
      if (matchedSet.size === 0) {
        els.treeList.innerHTML = `<div class="insp-empty">No UI nodes match "${escHtml(ctrlState.searchQuery)}".</div>`;
        return;
      }
    }

    const frag = document.createDocumentFragment();
    const rendered = new Set();

    const appendNode = (idx, visualDepth) => {
      if (rendered.has(idx)) return;
      if (visibleByFilter && !visibleByFilter.has(idx)) return;
      rendered.add(idx);

      const node = model.byIndex.get(idx);
      if (!node) return;
      const allKids = model.childrenMap.get(idx) || [];
      const kids = visibleByFilter ? allKids.filter((k) => visibleByFilter.has(k)) : allKids;
      const hasKids = kids.length > 0;
      const isExpanded = hasKids && (Boolean(q) || ctrlState.expanded.has(idx));
      const isSelected = ctrlState.selectedIdx === idx;
      const isHovered = ctrlState.hoveredIdx === idx;
      const orig = unwrapNode(node);
      const attachedIdx = typeof getAttachedIndex === "function" ? getAttachedIndex(orig) : -1;

      ctrlState.visibleOrder.push(idx);

      const row = document.createElement("div");
      row.className = "insp-tree-row";
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-level", String(visualDepth + 1));
      row.setAttribute("aria-selected", String(isSelected));
      if (hasKids) row.setAttribute("aria-expanded", String(isExpanded));
      row.tabIndex = isSelected ? 0 : -1;
      row.dataset.nodeIdx = String(idx);

      if (isSelected) row.classList.add("selected");
      if (isHovered) row.classList.add("hovered");
      if (attachedIdx !== -1) row.classList.add("attached");
      if (matchedSet && !matchedSet.has(idx)) row.classList.add("ancestor-dim");

      // Indent guides (cap visual indent gently past depth 9 so deep Flutter/Compose trees never clip)
      const capDepth = Math.min(visualDepth, 10);
      if (capDepth > 0) {
        const guides = document.createElement("span");
        guides.className = "insp-guides";
        for (let d = 0; d < capDepth; d++) {
          const g = document.createElement("span");
          g.className = "insp-guide";
          if (visualDepth > 10 && d === capDepth - 1) g.classList.add("compact");
          guides.appendChild(g);
        }
        row.appendChild(guides);
      }

      // Chevron toggle (or empty spacer for leaves so labels align cleanly)
      if (hasKids) {
        const chev = document.createElement("button");
        chev.type = "button";
        chev.className = `insp-chev${isExpanded ? " open" : ""}`;
        chev.tabIndex = -1;
        chev.setAttribute("aria-label", isExpanded ? "Collapse" : "Expand");
        chev.innerHTML = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4.2 2.8L7.8 6l-3.6 3.2"/></svg>`;
        chev.addEventListener("click", (e) => {
          e.stopPropagation();
          if (ctrlState.expanded.has(idx)) ctrlState.expanded.delete(idx);
          else ctrlState.expanded.add(idx);
          renderTree();
        });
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

      // Resource ID / Accessibility Identifier
      const sid = shortNodeId(node);
      if (sid) {
        const idSpan = document.createElement("span");
        idSpan.className = "insp-id-tag";
        idSpan.innerHTML = `#${highlightMatch(truncateMid(sid, 28), q)}`;
        row.appendChild(idSpan);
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
        cntSpan.textContent = `${kids.length}`;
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

      row.addEventListener("pointerenter", () => {
        if (ctrlState.hoveredIdx === idx) return;
        ctrlState.hoveredIdx = idx;
        updateRowHoverClasses();
        onHoverNode?.(orig);
      });

      row.addEventListener("click", () => {
        ctrlState.selectedIdx = idx;
        expandAncestors(model, idx);
        renderTree({ focusSelected: false });
        renderProperties();
        onSelectNode?.(orig);
      });

      row.addEventListener("dblclick", () => {
        if (hasKids) {
          if (ctrlState.expanded.has(idx)) ctrlState.expanded.delete(idx);
          else ctrlState.expanded.add(idx);
          renderTree();
        } else {
          onAttachNode?.(orig);
        }
      });

      frag.appendChild(row);

      if (isExpanded) {
        for (const k of kids) appendNode(k, visualDepth + 1);
      }
    };

    for (const r of model.roots) appendNode(r, 0);

    // Ensure at least first row is keyboard-focusable when nothing selected
    if (ctrlState.selectedIdx === null && frag.firstChild) {
      frag.firstChild.tabIndex = 0;
    }

    els.treeList.innerHTML = "";
    els.treeList.appendChild(frag);

    if ((scrollToSelected || focusSelected) && ctrlState.selectedIdx !== null) {
      const selEl = els.treeList.querySelector(`.insp-tree-row[data-node-idx="${ctrlState.selectedIdx}"]`);
      if (selEl) {
        if (scrollToSelected) selEl.scrollIntoView({ block: "nearest" });
        if (focusSelected) selEl.focus({ preventScroll: true });
      }
    }
  }

  function updateRowHoverClasses() {
    if (!els.treeList) return;
    els.treeList.querySelectorAll(".insp-tree-row.hovered").forEach((el) => el.classList.remove("hovered"));
    if (ctrlState.hoveredIdx !== null) {
      const row = els.treeList.querySelector(`.insp-tree-row[data-node-idx="${ctrlState.hoveredIdx}"]`);
      if (row) row.classList.add("hovered");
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
    if (platform === "android") {
      if (node.className) idRows.push({ k: "class", v: node.className, cls: "" });
      if (node.id) idRows.push({ k: "resource-id", v: node.id, cls: "id" });
      if (node.text) idRows.push({ k: "text", v: `"${node.text}"`, raw: node.text, cls: "str" });
      if (node.contentDesc) idRows.push({ k: "content-desc", v: `"${node.contentDesc}"`, raw: node.contentDesc, cls: "str" });
      if (node.packageName) idRows.push({ k: "package", v: node.packageName, cls: "" });
    } else {
      idRows.push({ k: "role", v: node.role || roleShort, cls: "" });
      if (node.subrole) idRows.push({ k: "subrole", v: node.subrole, cls: "" });
      if (node.id) idRows.push({ k: "identifier", v: node.id, cls: "id" });
      if (node.label) idRows.push({ k: "label", v: `"${node.label}"`, raw: node.label, cls: "str" });
      if (node.value) idRows.push({ k: "value", v: `"${node.value}"`, raw: node.value, cls: "str" });
      if (node.help) idRows.push({ k: "help", v: node.help, cls: "" });
    }

    // Build state flags / traits
    const flags = [];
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
        <div class="insp-prop-sec">Identity</div>
        <div class="insp-prop-grid">
          ${idRows
            .map(
              (r, i) =>
                `<span class="insp-pk">${escHtml(r.k)}</span><button type="button" class="insp-pv ${r.cls}" data-copy-idx="${i}" title="Click to copy: ${escHtml(r.raw ?? r.v)}">${escHtml(r.v)}</button>`
            )
            .join("")}
        </div>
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
        ctrlState.selectedIdx = targetIdx;
        expandAncestors(activeModel(), targetIdx);
        renderTree({ scrollToSelected: true });
        renderProperties();
        onSelectNode?.(unwrapNode(targetNode));
      });
    });

    // Wire click-to-copy on any property value
    els.propsPane.querySelectorAll("[data-copy-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = idRows[Number(btn.dataset.copyIdx)];
        if (!item) return;
        onCopyText?.(item.raw ?? item.v, item.k);
      });
    });
  }

  // Wire toolbar controls
  const clearSearchFilter = () => {
    if (els.searchInput) els.searchInput.value = "";
    ctrlState.searchQuery = "";
    if (ctrlState.selectedIdx !== null) {
      expandAncestors(activeModel(), ctrlState.selectedIdx);
    }
    renderTree({ scrollToSelected: ctrlState.selectedIdx !== null });
  };
  els.searchInput?.addEventListener("input", () => {
    const prev = ctrlState.searchQuery;
    ctrlState.searchQuery = els.searchInput.value;
    if (prev && !ctrlState.searchQuery && ctrlState.selectedIdx !== null) {
      expandAncestors(activeModel(), ctrlState.selectedIdx);
      renderTree({ scrollToSelected: true });
    } else {
      renderTree();
    }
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
    const expandableCount = Array.from(model.childrenMap.values()).filter((k) => k.length > 0).length;
    if (ctrlState.expanded.size >= Math.max(1, Math.floor(expandableCount * 0.7))) {
      ctrlState.expanded.clear();
      // Keep top roots visible
      for (const r of model.roots) ctrlState.expanded.add(r);
    } else {
      for (const [idx, kids] of model.childrenMap.entries()) {
        if (kids.length > 0) ctrlState.expanded.add(idx);
      }
    }
    renderTree();
  });

  els.btnRefresh?.addEventListener("click", () => onRefresh?.());

  els.treeList?.addEventListener("pointerleave", () => {
    if (ctrlState.hoveredIdx !== null) {
      ctrlState.hoveredIdx = null;
      updateRowHoverClasses();
      onHoverNode?.(null);
    }
  });

  // WAI-ARIA Tree Keyboard Navigation (↑ ↓ ← → Enter)
  els.treeList?.addEventListener("keydown", (e) => {
    const order = ctrlState.visibleOrder;
    if (!order.length) return;
    const model = activeModel();
    const curPos = ctrlState.selectedIdx !== null ? order.indexOf(ctrlState.selectedIdx) : -1;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIdx = order[Math.min(order.length - 1, curPos + 1)];
      ctrlState.selectedIdx = nextIdx;
      renderTree({ scrollToSelected: true, focusSelected: true });
      renderProperties();
      onSelectNode?.(unwrapNode(model.byIndex.get(nextIdx)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevIdx = order[Math.max(0, curPos <= 0 ? 0 : curPos - 1)];
      ctrlState.selectedIdx = prevIdx;
      renderTree({ scrollToSelected: true, focusSelected: true });
      renderProperties();
      onSelectNode?.(unwrapNode(model.byIndex.get(prevIdx)));
    } else if (e.key === "ArrowRight" && ctrlState.selectedIdx !== null) {
      e.preventDefault();
      const kids = model.childrenMap.get(ctrlState.selectedIdx) || [];
      if (kids.length > 0) {
        if (!ctrlState.expanded.has(ctrlState.selectedIdx)) {
          ctrlState.expanded.add(ctrlState.selectedIdx);
          renderTree({ focusSelected: true });
        } else {
          ctrlState.selectedIdx = kids[0];
          renderTree({ scrollToSelected: true, focusSelected: true });
          renderProperties();
          onSelectNode?.(unwrapNode(model.byIndex.get(kids[0])));
        }
      }
    } else if (e.key === "ArrowLeft" && ctrlState.selectedIdx !== null) {
      e.preventDefault();
      const kids = model.childrenMap.get(ctrlState.selectedIdx) || [];
      if (kids.length > 0 && ctrlState.expanded.has(ctrlState.selectedIdx)) {
        ctrlState.expanded.delete(ctrlState.selectedIdx);
        renderTree({ focusSelected: true });
      } else {
        const parentIdx = model.parentMap.get(ctrlState.selectedIdx);
        if (parentIdx !== null && parentIdx !== undefined) {
          ctrlState.selectedIdx = parentIdx;
          renderTree({ scrollToSelected: true, focusSelected: true });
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
    const prevNode = ctrlState.selectedIdx !== null ? unwrapNode(activeModel().byIndex.get(ctrlState.selectedIdx)) : null;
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

  function setData({ rawNodes = [], smartNodes = null, display = null, appLabel = "", screenTitle = "" } = {}) {
    const prevSelected = ctrlState.selectedIdx !== null ? unwrapNode(activeModel().byIndex.get(ctrlState.selectedIdx)) : null;
    ctrlState.loading = false;
    ctrlState.error = null;
    ctrlState.display = display;
    ctrlState.appLabel = appLabel || "";
    ctrlState.screenTitle = screenTitle || "";
    ctrlState.models = buildInspectorModels({ platform, rawNodes, smartNodes });

    const model = activeModel();
    expandDefaultDepth(model, ctrlState.mode === "full" ? 4 : 3);
    ctrlState.selectedIdx = findIndexInModel(model, prevSelected);
    if (ctrlState.selectedIdx !== null) expandAncestors(model, ctrlState.selectedIdx);
    ctrlState.hoveredIdx = null;

    if (els.btnRefresh) els.btnRefresh.classList.remove("spinning");
    renderTree({ scrollToSelected: ctrlState.selectedIdx !== null });
    renderProperties();
    return getActiveElements();
  }

  function selectExternalNode(origNode, { scrollTree = true } = {}) {
    const model = activeModel();
    let idx = findIndexInModel(model, origNode);
    // If user selected a raw node that was hidden in Smart mode, find nearest kept ancestor or keep null
    if (idx === null && origNode && ctrlState.mode === "smart" && typeof origNode.parentIndex === "number") {
      let p = origNode.parentIndex;
      let g = 0;
      while (p !== null && p !== undefined && g++ < 64) {
        if (model.byIndex.has(p)) {
          idx = p;
          break;
        }
        p = ctrlState.models.full.byIndex.get(p)?.parentIndex ?? null;
      }
    }
    ctrlState.selectedIdx = idx;
    if (idx !== null) expandAncestors(model, idx);
    renderTree({ scrollToSelected: scrollTree && idx !== null });
    renderProperties();
  }

  function hoverExternalNode(origNode) {
    const model = activeModel();
    const nextIdx = findIndexInModel(model, origNode);
    if (nextIdx === ctrlState.hoveredIdx) return;
    ctrlState.hoveredIdx = nextIdx;
    updateRowHoverClasses();
  }

  function syncAttached() {
    renderTree();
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
