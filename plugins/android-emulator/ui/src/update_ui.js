// ============================================================================
// Shared AGY Minimal Update Checker & Installer UI (Android & iOS)
// ============================================================================
// Mirrors agy-powertools's clean About & Updates card + subtle topbar update
// pill + Settings dock dot. Works seamlessly inside both Antigravity IDE and
// Orca Desktop via the host bridge (`callServer`, `openExternalUrl`).

const PROGRESS_LABELS = {
  preparing: "Preparing…",
  downloading: "Downloading…",
  verifying: "Verifying…",
  installing: "Installing…",
  completed: "Updated",
  failed: "Update failed",
  "rolled-back": "Rolled back",
};

const IN_PROGRESS_STATES = new Set(["preparing", "downloading", "verifying", "installing"]);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

function formatRelativeAge(ts) {
  if (!ts || !Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay}d ago`;
}

function renderInlineMarkdown(text) {
  const escaped = escapeHtml(text);
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, (_, label, url) => {
      if (!isSafeHttpsUrl(url)) return label;
      return `<a href="${escapeHtml(url)}" class="upd-md-link" data-upd-link="${escapeHtml(url)}">${label}</a>`;
    });
}

function renderReleaseNotesHtml(markdown) {
  const src = String(markdown || "").replace(/\r\n?/g, "\n").trim();
  if (!src) return "";
  const lines = src.split("\n");
  const out = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    const hMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (hMatch) {
      closeList();
      out.push(`<div class="upd-md-h">${renderInlineMarkdown(hMatch[1])}</div>`);
      continue;
    }
    const liMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (liMatch) {
      if (!inList) {
        out.push('<ul class="upd-md-list">');
        inList = true;
      }
      out.push(`<li>${renderInlineMarkdown(liMatch[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p class="upd-md-p">${renderInlineMarkdown(line)}</p>`);
  }
  closeList();
  return out.join("");
}

const ICONS = {
  refresh:
    '<svg class="upd-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.2 8a5.2 5.2 0 1 1-1.4-3.5L13.2 6"/><path d="M13.2 3v3h-3"/></svg>',
  spinner:
    '<svg class="upd-ico upd-spin" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" aria-hidden="true"><path d="M8 2.2a5.8 5.8 0 1 1-4.1 1.7"/></svg>',
  download:
    '<svg class="upd-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.6"/><path d="M5.2 7.5L8 10.3l2.8-2.8"/><path d="M3 12.8h10"/></svg>',
  check:
    '<svg class="upd-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.4 8.3l3 3 6.2-6.4"/></svg>',
  checkCircle:
    '<svg class="upd-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.8"/><path d="M5.4 8.2l1.8 1.8 3.5-3.8"/></svg>',
  external:
    '<svg class="upd-ico-xs" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 3.5H3.8A1.3 1.3 0 0 0 2.5 4.8v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5"/><path d="M9.5 2.5h4v4"/><path d="M8 8l5.3-5.3"/></svg>',
  copy:
    '<svg class="upd-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.6"/><path d="M10.5 5.5V4.1A1.6 1.6 0 0 0 8.9 2.5H4.1A1.6 1.6 0 0 0 2.5 4.1v4.8a1.6 1.6 0 0 0 1.6 1.6h1.4"/></svg>',
  github:
    '<svg class="upd-ico" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8 1.5a6.5 6.5 0 0 0-2.05 12.67c.32.06.44-.14.44-.31v-1.1c-1.8.39-2.18-.76-2.18-.76-.3-.75-.72-.95-.72-.95-.59-.4.04-.4.04-.4.65.05 1 .67 1 .67.58 1 1.52.71 1.9.54.06-.42.22-.71.41-.87-1.44-.16-2.96-.72-2.96-3.2 0-.71.25-1.29.67-1.74-.07-.16-.29-.82.06-1.72 0 0 .55-.18 1.79.67a6.2 6.2 0 0 1 3.26 0c1.24-.85 1.79-.67 1.79-.67.35.9.13 1.56.06 1.72.42.45.67 1.03.67 1.74 0 2.49-1.52 3.04-2.97 3.2.23.2.44.6.44 1.21v1.8c0 .17.12.37.44.31A6.5 6.5 0 0 0 8 1.5Z"/></svg>',
  chev:
    '<svg class="upd-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 4l4 4-4 4"/></svg>',
};

function unwrap(res) {
  if (!res || typeof res !== "object") return {};
  return res.result && typeof res.result === "object" ? res.result : res;
}

export function createUpdateController({
  displayName,
  mountEl,
  pillEl,
  tabDotEl,
  callServer,
  openSettingsTab,
  openExternalUrl,
  copyText,
  showToast,
}) {
  const model = {
    info: {
      displayName,
      currentVersion: "",
      repoUrl: "https://github.com/hainmzxcv/antigravity-mobile-simulators",
      releasesUrl: "https://github.com/hainmzxcv/antigravity-mobile-simulators/releases",
      canInstall: true,
      installMode: "antigravity-copy",
      updateCommand: "",
    },
    settings: {
      updateChannel: "stable",
      autoCheckUpdates: true,
      dismissedUpdateVersion: null,
    },
    result: null,
    installStatus: { status: "idle" },
    checking: false,
    notesOpen: false,
    pollTimer: null,
    bootstrapped: false,
  };

  const stopPolling = () => {
    if (model.pollTimer) {
      clearInterval(model.pollTimer);
      model.pollTimer = null;
    }
  };

  const startPolling = () => {
    if (model.pollTimer) return;
    model.pollTimer = setInterval(() => {
      void pollInstallStatus();
    }, 900);
  };

  function hasVisibleUpdate() {
    const r = model.result;
    if (!r || r.status !== "available" || !r.latestVersion) return false;
    if (r.channel && r.channel !== model.settings.updateChannel) return false;
    if (model.installStatus?.status === "completed") return false;
    return true;
  }

  function updateIndicators() {
    const visible = hasVisibleUpdate();
    const version = model.result?.latestVersion || "";
    const dismissed = Boolean(version && model.settings.dismissedUpdateVersion === version);

    if (pillEl) {
      if (visible && !dismissed) {
        pillEl.textContent = `New v${version}`;
        pillEl.dataset.tip = `Update v${version} available — click to view details`;
        pillEl.classList.remove("hidden");
      } else {
        pillEl.classList.add("hidden");
      }
    }

    if (tabDotEl) {
      tabDotEl.classList.toggle("hidden", !visible);
    }
  }

  function render() {
    updateIndicators();
    if (!mountEl) return;

    const info = model.info;
    const st = model.installStatus || { status: "idle" };
    const r = model.result && (!model.result.channel || model.result.channel === model.settings.updateChannel)
      ? model.result
      : null;

    const updating = IN_PROGRESS_STATES.has(st.status);
    const hasInstallBanner = st.status && st.status !== "idle";
    const currentVer = info.currentVersion || r?.currentVersion || "—";
    const repoUrl = r?.repoUrl || info.repoUrl;
    const releaseUrl = r?.releaseUrl || info.releasesUrl;
    const canInstall = r ? Boolean(r.canInstall) : Boolean(info.canInstall);
    const updateCommand = r?.updateCommand || info.updateCommand || "";

    // Status subtitle + tone
    let subHtml = "";
    let subTone = "";
    if (hasInstallBanner) {
      const label = st.detail || PROGRESS_LABELS[st.status] || "";
      if (st.status === "completed") {
        subTone = "ok";
        subHtml = `<span>${escapeHtml(label || `Updated to v${st.version || ""}. Reopen panel to load the new version.`)}</span>`;
      } else if (st.status === "failed" || st.status === "rolled-back") {
        subTone = "error";
        const base = PROGRESS_LABELS[st.status] || "Update failed";
        subHtml = `<span>${escapeHtml(st.error ? `${base}: ${st.error}` : base)}</span>`;
      } else {
        subHtml = `<span>${escapeHtml(label)}</span>`;
      }
    } else if (model.checking) {
      subHtml = "<span>Checking GitHub Releases…</span>";
    } else if (r?.status === "available") {
      const betaChip = r.prerelease ? '<span class="upd-beta-chip">Beta</span>' : "";
      const linkHtml = isSafeHttpsUrl(releaseUrl)
        ? `<button type="button" class="upd-sub-link" data-upd-action="open-release">Release notes ${ICONS.external}</button>`
        : "";
      subHtml = `<span>v${escapeHtml(r.latestVersion)} available</span>${betaChip}${linkHtml}`;
    } else if (r?.status === "current") {
      const age = formatRelativeAge(r.checkedAt);
      subTone = "muted";
      subHtml = `<span>Up to date${age ? ` · Checked ${escapeHtml(age)}` : ""}</span>`;
    } else if (r?.status === "rate-limited") {
      subTone = "warn";
      subHtml = `<span>${escapeHtml(r.error || "GitHub rate limit reached. Try again shortly.")}</span>`;
    } else if (r?.status === "error") {
      subTone = "error";
      subHtml = `<span>${escapeHtml(r.error || "Unable to reach GitHub")}</span>`;
    } else {
      subTone = "muted";
      const modeHint =
        info.installMode === "git-dev"
          ? "Local git dev install"
          : info.installMode === "orca-installed"
            ? "Orca managed plugin"
            : "GitHub Releases";
      subHtml = `<span>${escapeHtml(modeHint)}</span>`;
    }

    // Right-side action button(s)
    let actionHtml = "";
    if (updating) {
      actionHtml = `
        <button type="button" class="upd-btn upd-btn-primary" disabled>
          ${ICONS.spinner}<span>${escapeHtml(PROGRESS_LABELS[st.status] || "Updating…")}</span>
        </button>`;
    } else if (st.status === "completed") {
      actionHtml = `
        <button type="button" class="upd-btn upd-btn-ok" disabled>
          ${ICONS.checkCircle}<span>Updated</span>
        </button>`;
    } else if (r?.status === "available") {
      if (canInstall) {
        const retry = st.status === "failed" || st.status === "rolled-back";
        actionHtml = `
          ${
            retry
              ? `<button type="button" class="upd-btn upd-btn-ghost" data-upd-action="check" ${model.checking ? "disabled" : ""}>${ICONS.refresh}<span>Check again</span></button>`
              : ""
          }
          <button type="button" class="upd-btn upd-btn-primary" data-upd-action="install" ${model.checking ? "disabled" : ""}>
            ${retry ? ICONS.refresh : ICONS.download}<span>${retry ? "Retry update" : `Update to v${escapeHtml(r.latestVersion)}`}</span>
          </button>`;
      } else {
        actionHtml = `
          ${
            updateCommand
              ? `<button type="button" class="upd-btn upd-btn-ghost" data-upd-action="copy-cmd" data-tip="Copy update command">${ICONS.copy}<span>Copy cmd</span></button>`
              : ""
          }
          <button type="button" class="upd-btn upd-btn-primary" data-upd-action="open-release">
            <span>Release page</span>${ICONS.external}
          </button>`;
      }
    } else if (model.checking) {
      actionHtml = `
        <button type="button" class="upd-btn upd-btn-secondary" disabled>
          ${ICONS.spinner}<span>Checking…</span>
        </button>`;
    } else if (r?.status === "current") {
      actionHtml = `
        <button type="button" class="upd-btn upd-btn-ok" data-upd-action="check" data-tip="Up to date — click to check again">
          ${ICONS.check}<span>Up to date</span>
        </button>`;
    } else {
      actionHtml = `
        <button type="button" class="upd-btn upd-btn-secondary" data-upd-action="check">
          ${ICONS.refresh}<span>${r || hasInstallBanner ? "Check again" : "Check for updates"}</span>
        </button>`;
    }

    // Release notes disclosure
    const showNotes = Boolean(r?.status === "available" && r.notes);
    const notesHtml = showNotes
      ? `
        <div class="settings-divider"></div>
        <details class="upd-notes" ${model.notesOpen ? "open" : ""}>
          <summary class="upd-notes-summary">
            ${ICONS.chev}
            <span>Release notes · v${escapeHtml(r.latestVersion)}</span>
            ${
              model.settings.dismissedUpdateVersion !== r.latestVersion
                ? `<button type="button" class="upd-dismiss-link" data-upd-action="dismiss">Dismiss badge</button>`
                : ""
            }
          </summary>
          <div class="upd-notes-body">${renderReleaseNotesHtml(r.notes)}</div>
        </details>`
      : "";

    const ch = model.settings.updateChannel === "beta" ? "beta" : "stable";
    const autoOn = model.settings.autoCheckUpdates !== false;

    mountEl.innerHTML = `
      <div class="settings-card upd-card">
        <div class="upd-row upd-row-main">
          <div class="upd-meta">
            <div class="upd-title-line">
              <span class="upd-name">${escapeHtml(info.displayName || displayName)}</span>
              <span class="upd-ver-chip mono">v${escapeHtml(currentVer)}</span>
              ${
                isSafeHttpsUrl(repoUrl)
                  ? `<button type="button" class="upd-repo-btn" data-upd-action="open-repo" data-tip="Open GitHub repository" aria-label="Open GitHub repository">${ICONS.github}</button>`
                  : ""
              }
            </div>
            <div class="upd-sub" data-tone="${escapeHtml(subTone)}" role="status">${subHtml}</div>
          </div>
          <div class="upd-actions">${actionHtml}</div>
        </div>
        ${notesHtml}
        <div class="settings-divider"></div>
        <div class="upd-row">
          <div class="upd-setting-copy">
            <div class="upd-setting-label">Update channel</div>
            <div class="upd-setting-desc">Stable receives official releases; Beta includes pre-releases.</div>
          </div>
          <div class="upd-seg" role="radiogroup" aria-label="Update channel">
            <button type="button" class="upd-seg-btn ${ch === "stable" ? "active" : ""}" role="radio" aria-checked="${ch === "stable"}" data-upd-channel="stable" ${updating ? "disabled" : ""}>Stable</button>
            <button type="button" class="upd-seg-btn ${ch === "beta" ? "active" : ""}" role="radio" aria-checked="${ch === "beta"}" data-upd-channel="beta" ${updating ? "disabled" : ""}>Beta</button>
          </div>
        </div>
        <div class="settings-divider"></div>
        <div class="upd-row">
          <div class="upd-setting-copy">
            <div class="upd-setting-label">Automatically check for updates</div>
            <div class="upd-setting-desc">Silently checks GitHub Releases every 12 hours in the background.</div>
          </div>
          <button
            type="button"
            class="upd-switch ${autoOn ? "on" : ""}"
            role="switch"
            aria-checked="${autoOn}"
            aria-label="Automatically check for updates"
            data-upd-action="toggle-auto"
          >
            <span class="upd-switch-thumb"></span>
          </button>
        </div>
      </div>`;
  }

  async function pollInstallStatus() {
    try {
      const res = unwrap(await callServer("app_interact", { action: "get_update_status" }));
      if (res.installStatus) {
        model.installStatus = res.installStatus;
        if (!IN_PROGRESS_STATES.has(res.installStatus.status)) {
          stopPolling();
          if (res.installStatus.status === "completed") {
            showToast?.(`Updated to v${res.installStatus.version || "latest"} — reopen panel to apply`, 4200);
          } else if (res.installStatus.status === "failed" || res.installStatus.status === "rolled-back") {
            showToast?.(res.installStatus.error || "Update failed", 4000);
          }
        }
        render();
      }
    } catch {
      stopPolling();
    }
  }

  async function checkUpdates({ force = false, silent = false } = {}) {
    if (model.checking || IN_PROGRESS_STATES.has(model.installStatus?.status)) return;
    model.checking = true;
    render();
    try {
      const res = unwrap(
        await callServer("app_interact", {
          action: "check_update",
          payload: { channel: model.settings.updateChannel, force },
        })
      );
      if (res.update) model.result = res.update;
      if (res.installStatus) {
        model.installStatus = res.installStatus;
        if (IN_PROGRESS_STATES.has(res.installStatus.status)) startPolling();
      }
      if (!silent && res.update) {
        if (res.update.status === "available") {
          showToast?.(`Update v${res.update.latestVersion} available`, 2800);
        } else if (res.update.status === "current") {
          showToast?.(`Up to date (v${res.update.currentVersion})`, 2000);
        } else if (res.update.status === "rate-limited" || res.update.status === "error") {
          showToast?.(res.update.error || "Could not check for updates", 3200);
        }
      }
    } catch (err) {
      model.result = {
        status: "error",
        channel: model.settings.updateChannel,
        currentVersion: model.info.currentVersion,
        error: err?.message || "Failed to check for updates",
      };
      if (!silent) showToast?.(model.result.error, 3200);
    } finally {
      model.checking = false;
      render();
    }
  }

  async function installUpdate() {
    if (model.checking || IN_PROGRESS_STATES.has(model.installStatus?.status)) return;
    model.installStatus = {
      status: "preparing",
      version: model.result?.latestVersion || null,
      detail: "Starting update…",
    };
    render();
    try {
      const res = unwrap(
        await callServer("app_interact", {
          action: "install_update",
          payload: { channel: model.settings.updateChannel },
        })
      );
      if (res.installStatus) {
        model.installStatus = res.installStatus;
        if (IN_PROGRESS_STATES.has(res.installStatus.status)) {
          startPolling();
        }
      }
      render();
    } catch (err) {
      model.installStatus = {
        status: "failed",
        version: model.result?.latestVersion || null,
        error: err?.message || "Failed to start update",
      };
      render();
      showToast?.(model.installStatus.error, 3600);
    }
  }

  async function saveSettingPatch(patch) {
    try {
      const res = unwrap(
        await callServer("app_interact", {
          action: "save_settings",
          payload: patch,
        })
      );
      if (res.settings) {
        applySettings(res.settings);
      }
    } catch (err) {
      showToast?.(err?.message || "Failed to save update setting", 2600);
    }
  }

  function applySettings(settings) {
    if (!settings || typeof settings !== "object") return;
    if (settings.updateChannel) {
      model.settings.updateChannel = settings.updateChannel === "beta" ? "beta" : "stable";
    }
    if (typeof settings.autoCheckUpdates === "boolean") {
      model.settings.autoCheckUpdates = settings.autoCheckUpdates;
    }
    if ("dismissedUpdateVersion" in settings) {
      model.settings.dismissedUpdateVersion = settings.dismissedUpdateVersion || null;
    }
    render();
  }

  async function bootstrap() {
    if (model.bootstrapped) return;
    model.bootstrapped = true;
    try {
      const res = unwrap(await callServer("app_interact", { action: "get_update_info" }));
      if (res.info) model.info = { ...model.info, ...res.info };
      if (res.settings) applySettings(res.settings);
      if (res.installStatus) {
        model.installStatus = res.installStatus;
        if (IN_PROGRESS_STATES.has(res.installStatus.status)) startPolling();
      }
      render();

      // Silent 12h cached background check after initial video frame settles
      if (model.settings.autoCheckUpdates !== false) {
        setTimeout(() => {
          void checkUpdates({ force: false, silent: true });
        }, 2500);
      }
    } catch {
      render();
    }
  }

  // Event delegation on mount element
  mountEl?.addEventListener("click", (e) => {
    const linkEl = e.target.closest("[data-upd-link]");
    if (linkEl) {
      e.preventDefault();
      const url = linkEl.getAttribute("data-upd-link");
      if (isSafeHttpsUrl(url)) void openExternalUrl?.(url);
      return;
    }

    const chBtn = e.target.closest("[data-upd-channel]");
    if (chBtn) {
      const nextCh = chBtn.getAttribute("data-upd-channel") === "beta" ? "beta" : "stable";
      if (nextCh === model.settings.updateChannel) return;
      model.settings.updateChannel = nextCh;
      model.result = null;
      render();
      void saveSettingPatch({ updateChannel: nextCh }).then(() => {
        void checkUpdates({ force: true, silent: true });
      });
      return;
    }

    const actionEl = e.target.closest("[data-upd-action]");
    if (!actionEl) return;
    const action = actionEl.getAttribute("data-upd-action");
    if (action === "check") {
      void checkUpdates({ force: true, silent: false });
    } else if (action === "install") {
      void installUpdate();
    } else if (action === "open-repo") {
      const url = model.result?.repoUrl || model.info.repoUrl;
      if (isSafeHttpsUrl(url)) void openExternalUrl?.(url);
    } else if (action === "open-release") {
      const url = model.result?.releaseUrl || model.info.releasesUrl;
      if (isSafeHttpsUrl(url)) void openExternalUrl?.(url);
    } else if (action === "copy-cmd") {
      const cmd = model.result?.updateCommand || model.info.updateCommand;
      if (cmd) {
        void Promise.resolve(copyText?.(cmd)).then(() => {
          showToast?.("Update command copied to clipboard", 2200);
        });
      }
    } else if (action === "dismiss") {
      e.preventDefault();
      e.stopPropagation();
      const ver = model.result?.latestVersion;
      if (ver) {
        model.settings.dismissedUpdateVersion = ver;
        render();
        void saveSettingPatch({ dismissedUpdateVersion: ver });
      }
    } else if (action === "toggle-auto") {
      const next = model.settings.autoCheckUpdates === false;
      model.settings.autoCheckUpdates = next;
      render();
      void saveSettingPatch({ autoCheckUpdates: next });
    }
  });

  mountEl?.addEventListener(
    "toggle",
    (e) => {
      const details = e.target;
      if (details && details.matches?.(".upd-notes")) {
        model.notesOpen = Boolean(details.open);
      }
    },
    true
  );

  // Clicking topbar update pill opens Settings tab with release notes expanded
  pillEl?.addEventListener("click", () => {
    model.notesOpen = true;
    render();
    openSettingsTab?.();
    setTimeout(() => {
      const scrollTarget = mountEl?.closest?.(".settings-section") || mountEl;
      scrollTarget?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      tabDotEl?.closest?.(".dock-tab")?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "end" });
    }, 40);
  });

  render();

  return {
    bootstrap,
    applySettings,
    checkUpdates,
    render,
    dispose: stopPolling,
  };
}
