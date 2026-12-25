import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ============================================================================
// Shared Plugin Update Manager (Antigravity IDE + Orca Desktop)
// ============================================================================
// Inspired by agy-powertools's release checker & atomic updater:
// - Strictly allowlisted GitHub HTTPS endpoints (api.github.com, github.com,
//   raw.githubusercontent.com, codeload.github.com, *.githubusercontent.com)
// - Exact semver comparison supporting Stable & Beta (prerelease) channels
// - Automatic Atom feed fallback when GitHub API hits 403/429 rate limits
// - Graceful `main` manifest fallback when no GitHub Release tag exists yet
// - 12-hour cached auto-check + manual force-check (3s anti-spam guard)
// - Safe one-click in-app update with live progress phases, SHA-256 checksum
//   verification (when SHA256SUMS.txt is attached), and atomic rollback;
//   strictly respects Orca's immutability rule for managed Orca bundles.

export const REPO_OWNER = "hainmzxcv";
export const REPO_NAME = "antigravity-mobile-simulators";
export const REPO_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
export const RELEASES_URL = `${REPO_URL}/releases`;

const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const MANUAL_CHECK_MIN_GAP_MS = 3_000;
const CHECK_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 90_000;
const MAX_TARBALL_BYTES = 55 * 1024 * 1024; // 55 MB safety cap
const MAX_TEXT_BYTES = 512 * 1024; // 512 KB cap for API / Atom / checksums
const USER_AGENT = "antigravity-mobile-simulators-updater";

const ALLOWED_GITHUB_HOSTS = new Set([
  "api.github.com",
  "github.com",
  "raw.githubusercontent.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);

function isAllowedGitHubUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ""));
    if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (ALLOWED_GITHUB_HOSTS.has(host)) return true;
    return host.endsWith(".githubusercontent.com") && host.length > ".githubusercontent.com".length;
  } catch {
    return false;
  }
}

export function normalizeUpdateChannel(channel) {
  return channel === "beta" ? "beta" : "stable";
}

// ============================================================================
// Strict Semver Parser & Comparator
// ============================================================================
export function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match =
    /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      trimmed
    );
  if (!match) return null;
  if (match[4]?.split(".").some((id) => /^0\d+$/.test(id))) return null;
  return {
    raw: trimmed,
    version: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ""}`,
    major: match[1],
    minor: match[2],
    patch: match[3],
    prerelease: match[4] || "",
  };
}

function compareNumericStr(a, b) {
  if (a.length !== b.length) return a.length > b.length ? 1 : -1;
  return a === b ? 0 : a > b ? 1 : -1;
}

export function compareVersions(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return null;
  for (const field of ["major", "minor", "patch"]) {
    const c = compareNumericStr(x[field], y[field]);
    if (c !== 0) return c;
  }
  if (!x.prerelease && !y.prerelease) return 0;
  if (!x.prerelease) return 1;
  if (!y.prerelease) return -1;
  const lx = x.prerelease.split(".");
  const ly = y.prerelease.split(".");
  for (let i = 0; i < Math.max(lx.length, ly.length); i++) {
    if (lx[i] === undefined) return -1;
    if (ly[i] === undefined) return 1;
    if (lx[i] === ly[i]) continue;
    const xn = /^\d+$/.test(lx[i]);
    const yn = /^\d+$/.test(ly[i]);
    if (xn && yn) return compareNumericStr(lx[i], ly[i]);
    if (xn !== yn) return xn ? -1 : 1;
    return lx[i] > ly[i] ? 1 : -1;
  }
  return 0;
}

// ============================================================================
// HTTP Helpers (Allowlisted HTTPS + Redirect Validation + Size Caps)
// ============================================================================
async function safeFetch(url, { headers = {}, timeoutMs = CHECK_TIMEOUT_MS, maxRedirects = 4 } = {}) {
  let currentUrl = String(url);
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isAllowedGitHubUrl(currentUrl)) {
      throw new Error(`Blocked non-GitHub URL: ${currentUrl}`);
    }
    const res = await fetch(currentUrl, {
      method: "GET",
      headers: {
        "User-Agent": USER_AGENT,
        ...headers,
      },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("location");
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
      if (!loc) throw new Error("Empty redirect location");
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error("Too many redirects while contacting GitHub");
}

async function readTextCapped(res, maxBytes = MAX_TEXT_BYTES) {
  const rawLen = Number(res.headers.get("content-length") || "");
  if (Number.isFinite(rawLen) && rawLen > maxBytes) {
    try {
      await res.body?.cancel?.();
    } catch {
      // ignore
    }
    throw new Error("Response too large");
  }
  const chunks = [];
  let total = 0;
  if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) throw new Error("Response exceeded size cap");
      chunks.push(buf);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  const text = await res.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("Response exceeded size cap");
  return text;
}

async function downloadFileCapped(url, destPath, { maxBytes = MAX_TARBALL_BYTES, timeoutMs = DOWNLOAD_TIMEOUT_MS } = {}) {
  const res = await safeFetch(url, {
    headers: { Accept: "application/octet-stream,*/*" },
    timeoutMs,
  });
  if (!res.ok) {
    try {
      await res.body?.cancel?.();
    } catch {
      // ignore
    }
    throw new Error(`Download failed (HTTP ${res.status})`);
  }
  const rawLen = Number(res.headers.get("content-length") || "");
  if (Number.isFinite(rawLen) && rawLen > maxBytes) {
    try {
      await res.body?.cancel?.();
    } catch {
      // ignore
    }
    throw new Error("Archive exceeded safety size cap");
  }

  const hash = crypto.createHash("sha256");
  const chunks = [];
  let total = 0;
  if (res.body && typeof res.body[Symbol.asyncIterator] === "function") {
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) throw new Error("Archive exceeded safety size cap");
      hash.update(buf);
      chunks.push(buf);
    }
  } else {
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length > maxBytes) throw new Error("Archive exceeded safety size cap");
    total = buf.length;
    hash.update(buf);
    chunks.push(buf);
  }
  await fs.writeFile(destPath, Buffer.concat(chunks));
  return { bytes: total, sha256: hash.digest("hex") };
}

function parseRateLimitRetryMs(res) {
  const retryAfter = Number(res.headers.get("retry-after") || "");
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 15 * 60 * 1000);
  }
  const resetEpoch = Number(res.headers.get("x-ratelimit-reset") || "");
  if (Number.isFinite(resetEpoch) && resetEpoch > 0) {
    const diff = resetEpoch * 1000 - Date.now();
    if (diff > 0) return Math.min(diff, 15 * 60 * 1000);
  }
  return 60_000;
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripHtmlTags(html) {
  return decodeXmlEntities(
    String(html || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|h[1-6])>/gi, "\n")
      .replace(/<li[^>]*>/gi, "- ")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseReleasesAtomFeed(xml) {
  const entries = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/gi;
  let match;
  while ((match = entryRe.exec(xml)) !== null) {
    const block = match[1];
    const linkMatch = /<link[^>]+href="([^"]+)"/i.exec(block);
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    const updatedMatch = /<updated>([\s\S]*?)<\/updated>/i.exec(block);
    const contentMatch = /<content[^>]*>([\s\S]*?)<\/content>/i.exec(block);
    const releaseUrl = decodeXmlEntities(linkMatch?.[1] || "");
    const tagMatch = /\/releases\/tag\/([^/?#]+)/i.exec(releaseUrl);
    const tagName = tagMatch ? decodeURIComponent(tagMatch[1]) : decodeXmlEntities(titleMatch?.[1] || "").trim();
    const sem = parseSemver(tagName);
    if (!sem) continue;
    entries.push({
      tagName,
      version: sem.version,
      prerelease: Boolean(sem.prerelease),
      releaseUrl: releaseUrl || `${REPO_URL}/releases/tag/${encodeURIComponent(tagName)}`,
      publishedAt: updatedMatch?.[1]?.trim() || null,
      notes: stripHtmlTags(contentMatch?.[1] || "").slice(0, 12_000),
      tarballUrl: `https://codeload.github.com/${REPO_OWNER}/${REPO_NAME}/tar.gz/refs/tags/${encodeURIComponent(tagName)}`,
      checksumUrl: null,
      source: "github-atom",
    });
  }
  return entries;
}

function pickLatestCandidate(candidates, channel) {
  const normChannel = normalizeUpdateChannel(channel);
  let best = null;
  for (const item of candidates) {
    if (!item?.version) continue;
    if (normChannel === "stable" && item.prerelease) continue;
    if (!best) {
      best = item;
      continue;
    }
    const cmp = compareVersions(item.version, best.version);
    if (cmp !== null && cmp > 0) best = item;
  }
  return best;
}

// ============================================================================
// Plugin Update Manager Factory
// ============================================================================
export function createPluginUpdateManager({
  pluginId,
  displayName,
  pluginRootDir = path.resolve(__dirname, ".."),
  getDataDir,
  isOrcaWorker = () => process.env.ORCA_PLUGIN_WORKER === "1",
  log = () => {},
}) {
  let activeInstallPromise = null;
  let lastManualCheckAt = 0;

  const getCachePath = () => path.join(getDataDir(), "update-cache.json");
  const getInstallStatePath = () => path.join(getDataDir(), "update-install.json");

  function readCurrentVersion() {
    for (const rel of ["plugin.json", "package.json", "orca-plugin.json"]) {
      const fp = path.join(pluginRootDir, rel);
      try {
        if (!existsSync(fp)) continue;
        const parsed = JSON.parse(readFileSync(fp, "utf8"));
        if (typeof parsed?.version === "string" && parseSemver(parsed.version)) {
          return parseSemver(parsed.version).version;
        }
      } catch {
        // try next manifest
      }
    }
    return "1.0.0";
  }

  function detectInstallContext() {
    const repoCandidate = path.resolve(pluginRootDir, "../..");
    const hasGitRepo =
      existsSync(path.join(repoCandidate, ".git")) &&
      existsSync(path.join(repoCandidate, "scripts", "install.sh")) &&
      existsSync(path.join(repoCandidate, "plugins", pluginId));

    const orcaMode = Boolean(isOrcaWorker());

    if (hasGitRepo) {
      return {
        installMode: "git-dev",
        repoRoot: repoCandidate,
        pluginsParentDir: null,
        canInstall: true,
        updateCommand: `cd "${repoCandidate}" && git pull --ff-only && npm run build && ./scripts/install.sh --all -y${orcaMode ? " && orca plugin dev reload" : ""}`,
      };
    }

    if (orcaMode) {
      // Orca security rule: installed non-dev Orca bundles must never mutate their own folder.
      return {
        installMode: "orca-installed",
        repoRoot: null,
        pluginsParentDir: null,
        canInstall: false,
        updateCommand: `git clone --depth 1 ${REPO_URL}.git /tmp/agy-sim && cd /tmp/agy-sim && ./scripts/install.sh --all --orca`,
      };
    }

    const parentDir = path.dirname(pluginRootDir);
    const inPluginsDir =
      path.basename(pluginRootDir) === pluginId &&
      existsSync(path.join(pluginRootDir, "plugin.json"));

    return {
      installMode: "antigravity-copy",
      repoRoot: null,
      pluginsParentDir: inPluginsDir ? parentDir : path.join(os.homedir(), ".gemini", "config", "plugins"),
      canInstall: inPluginsDir,
      updateCommand: `curl -fsSL ${REPO_URL}/archive/refs/heads/main.tar.gz | tar -xz -C /tmp && /tmp/${REPO_NAME}-main/scripts/install.sh --all -y`,
    };
  }

  async function readJsonFile(fp) {
    try {
      const raw = await fs.readFile(fp, "utf8");
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  async function writeJsonFile(fp, value) {
    await fs.mkdir(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value, null, 2), "utf8");
    await fs.rename(tmp, fp);
  }

  async function readCache(channel) {
    const norm = normalizeUpdateChannel(channel);
    const cache = await readJsonFile(getCachePath());
    if (!cache || typeof cache !== "object") return null;
    const entry = cache[norm];
    if (!entry || typeof entry !== "object") return null;
    return entry;
  }

  async function writeCache(channel, entry) {
    const norm = normalizeUpdateChannel(channel);
    const cache = (await readJsonFile(getCachePath())) || {};
    cache[norm] = entry;
    await writeJsonFile(getCachePath(), cache).catch(() => {});
  }

  async function writeInstallState(state) {
    const payload = { ...state, updatedAt: Date.now() };
    await writeJsonFile(getInstallStatePath(), payload).catch(() => {});
    return payload;
  }

  async function getInstallStatus() {
    const currentVersion = readCurrentVersion();
    const saved = await readJsonFile(getInstallStatePath());
    if (!saved || !saved.status) {
      return { status: "idle", currentVersion };
    }

    const inFlight = ["preparing", "downloading", "verifying", "installing"].includes(saved.status);
    if (inFlight && !activeInstallPromise) {
      // Stale state from a previous process exit or timeout
      if (Date.now() - (saved.updatedAt || 0) > 120_000) {
        const failed = {
          status: "failed",
          version: saved.version || null,
          currentVersion,
          error: "Previous update process was interrupted. Click Retry to try again.",
        };
        await writeInstallState(failed);
        return failed;
      }
    }

    // Clear completed banner once running version already reached target
    if (saved.status === "completed" && saved.version) {
      const cmp = compareVersions(currentVersion, saved.version);
      if (cmp !== null && cmp >= 0) {
        await fs.unlink(getInstallStatePath()).catch(() => {});
        return { status: "idle", currentVersion };
      }
    }

    // Auto-expire old error banners after 15 minutes
    if ((saved.status === "failed" || saved.status === "rolled-back") && Date.now() - (saved.updatedAt || 0) > 900_000) {
      await fs.unlink(getInstallStatePath()).catch(() => {});
      return { status: "idle", currentVersion };
    }

    return { ...saved, currentVersion };
  }

  async function fetchReleasesFromApi() {
    const apiUrl = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases?per_page=15`;
    const res = await safeFetch(apiUrl, {
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      timeoutMs: CHECK_TIMEOUT_MS,
    });

    if (res.status === 403 || res.status === 429) {
      const retryAfterMs = parseRateLimitRetryMs(res);
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
      return { rateLimited: true, retryAfterMs, releases: [] };
    }

    if (res.status === 404) {
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
      return { rateLimited: false, releases: [] };
    }

    if (!res.ok) {
      const status = res.status;
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
      throw new Error(`GitHub API returned HTTP ${status}`);
    }

    const text = await readTextCapped(res, MAX_TEXT_BYTES);
    const raw = JSON.parse(text);
    if (!Array.isArray(raw)) return { rateLimited: false, releases: [] };

    const releases = [];
    for (const rel of raw) {
      if (!rel || rel.draft) continue;
      const tagName = String(rel.tag_name || "").trim();
      const sem = parseSemver(tagName);
      if (!sem) continue;
      const assets = Array.isArray(rel.assets) ? rel.assets : [];
      const checksumAsset = assets.find((a) =>
        /^(sha256sums|checksums)\.txt$/i.test(String(a?.name || ""))
      );
      const tarballAsset = assets.find((a) =>
        /\.(tar\.gz|tgz)$/i.test(String(a?.name || "")) &&
        isAllowedGitHubUrl(a?.browser_download_url)
      );
      releases.push({
        tagName,
        version: sem.version,
        prerelease: Boolean(rel.prerelease || sem.prerelease),
        releaseUrl:
          typeof rel.html_url === "string" && isAllowedGitHubUrl(rel.html_url)
            ? rel.html_url
            : `${REPO_URL}/releases/tag/${encodeURIComponent(tagName)}`,
        publishedAt: typeof rel.published_at === "string" ? rel.published_at : null,
        notes: String(rel.body || "").replace(/\r\n?/g, "\n").trim().slice(0, 12_000),
        tarballUrl:
          tarballAsset?.browser_download_url ||
          `https://codeload.github.com/${REPO_OWNER}/${REPO_NAME}/tar.gz/refs/tags/${encodeURIComponent(tagName)}`,
        tarballAssetName: tarballAsset?.name || null,
        checksumUrl:
          checksumAsset?.browser_download_url && isAllowedGitHubUrl(checksumAsset.browser_download_url)
            ? checksumAsset.browser_download_url
            : null,
        source: "github-release",
      });
    }
    return { rateLimited: false, releases };
  }

  async function fetchReleasesFromAtom() {
    const atomUrl = `${REPO_URL}/releases.atom`;
    const res = await safeFetch(atomUrl, {
      headers: { Accept: "application/atom+xml,application/xml,text/xml" },
      timeoutMs: CHECK_TIMEOUT_MS,
    });
    if (!res.ok) {
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
      return [];
    }
    const xml = await readTextCapped(res, MAX_TEXT_BYTES);
    return parseReleasesAtomFeed(xml);
  }

  async function fetchMainBranchFallback() {
    const manifestUrl = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/plugins/${pluginId}/plugin.json`;
    const res = await safeFetch(manifestUrl, {
      headers: { Accept: "application/json,text/plain" },
      timeoutMs: CHECK_TIMEOUT_MS,
    });
    if (!res.ok) {
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore
      }
      return null;
    }
    const text = await readTextCapped(res, 64 * 1024);
    const parsed = JSON.parse(text);
    const sem = parseSemver(String(parsed?.version || ""));
    if (!sem) return null;

    let notes = "";
    let publishedAt = null;
    try {
      const commitRes = await safeFetch(
        `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/commits/main`,
        {
          headers: { Accept: "application/vnd.github+json" },
          timeoutMs: 5_000,
        }
      );
      if (commitRes.ok) {
        const commitData = JSON.parse(await readTextCapped(commitRes, 128 * 1024));
        const sha = String(commitData?.sha || "").slice(0, 7);
        const msg = String(commitData?.commit?.message || "").trim();
        publishedAt = commitData?.commit?.committer?.date || null;
        if (msg) notes = `Latest on \`main\` (${sha}):\n- ${msg.split("\n")[0]}`;
      } else {
        await commitRes.body?.cancel?.().catch?.(() => {});
      }
    } catch {
      // optional commit summary
    }

    return {
      tagName: `v${sem.version}`,
      version: sem.version,
      prerelease: Boolean(sem.prerelease),
      releaseUrl: `${REPO_URL}/commits/main`,
      publishedAt,
      notes,
      tarballUrl: `https://codeload.github.com/${REPO_OWNER}/${REPO_NAME}/tar.gz/refs/heads/main`,
      tarballAssetName: null,
      checksumUrl: null,
      source: "github-main",
    };
  }

  async function checkForUpdates({ channel = "stable", force = false } = {}) {
    const normChannel = normalizeUpdateChannel(channel);
    const currentVersion = readCurrentVersion();
    const ctx = detectInstallContext();
    const now = Date.now();

    const cached = await readCache(normChannel);
    if (!force && cached && typeof cached.checkedAt === "number" && now - cached.checkedAt < AUTO_CHECK_INTERVAL_MS) {
      // Re-evaluate comparison against current running version in case plugin was upgraded locally
      const cmp = cached.latestVersion ? compareVersions(cached.latestVersion, currentVersion) : 0;
      const reEvaluatedStatus =
        cached.status === "available" || cached.status === "current"
          ? cmp !== null && cmp > 0
            ? "available"
            : "current"
          : cached.status;
      return {
        ...cached,
        status: reEvaluatedStatus,
        currentVersion,
        canInstall: ctx.canInstall,
        installMode: ctx.installMode,
        updateCommand: ctx.updateCommand,
        repoUrl: REPO_URL,
        releasesUrl: RELEASES_URL,
        cached: true,
      };
    }

    if (force && now - lastManualCheckAt < MANUAL_CHECK_MIN_GAP_MS && cached) {
      return {
        ...cached,
        currentVersion,
        canInstall: ctx.canInstall,
        installMode: ctx.installMode,
        updateCommand: ctx.updateCommand,
        repoUrl: REPO_URL,
        releasesUrl: RELEASES_URL,
        cached: true,
      };
    }
    if (force) lastManualCheckAt = now;

    try {
      let candidates = [];
      let rateLimited = false;
      let retryAfterMs = null;

      try {
        const apiRes = await fetchReleasesFromApi();
        rateLimited = apiRes.rateLimited;
        retryAfterMs = apiRes.retryAfterMs || null;
        candidates = apiRes.releases;
      } catch (apiErr) {
        log(`GitHub Releases API check error: ${apiErr?.message || apiErr}`);
      }

      // Fallback 1: GitHub Releases Atom feed (not subject to GitHub JSON API 60/hr IP limit!)
      if (candidates.length === 0) {
        try {
          candidates = await fetchReleasesFromAtom();
        } catch {
          // ignore
        }
      }

      let best = pickLatestCandidate(candidates, normChannel);

      // Fallback 2: If no GitHub Releases have been published yet, check main branch plugin.json
      if (!best) {
        try {
          const mainCandidate = await fetchMainBranchFallback();
          if (mainCandidate && (normChannel === "beta" || !mainCandidate.prerelease)) {
            best = mainCandidate;
          }
        } catch {
          // ignore
        }
      }

      if (!best && rateLimited) {
        return {
          status: "rate-limited",
          currentVersion,
          latestVersion: null,
          channel: normChannel,
          prerelease: false,
          source: "github-release",
          releaseUrl: RELEASES_URL,
          repoUrl: REPO_URL,
          releasesUrl: RELEASES_URL,
          publishedAt: null,
          notes: "",
          canInstall: ctx.canInstall,
          installMode: ctx.installMode,
          updateCommand: ctx.updateCommand,
          checkedAt: now,
          retryAfterMs: retryAfterMs || 60_000,
          error: "GitHub API rate limit reached. Try again in a minute.",
          cached: false,
        };
      }

      if (!best) {
        const result = {
          status: "current",
          currentVersion,
          latestVersion: currentVersion,
          tagName: `v${currentVersion}`,
          channel: normChannel,
          prerelease: false,
          source: "github-release",
          releaseUrl: RELEASES_URL,
          repoUrl: REPO_URL,
          releasesUrl: RELEASES_URL,
          publishedAt: null,
          notes: "",
          tarballUrl: null,
          checksumUrl: null,
          canInstall: ctx.canInstall,
          installMode: ctx.installMode,
          updateCommand: ctx.updateCommand,
          checkedAt: now,
          retryAfterMs: null,
          error: null,
          cached: false,
        };
        await writeCache(normChannel, result);
        return result;
      }

      const cmp = compareVersions(best.version, currentVersion);
      const hasNewer = cmp !== null && cmp > 0;
      const result = {
        status: hasNewer ? "available" : "current",
        currentVersion,
        latestVersion: best.version,
        tagName: best.tagName,
        channel: normChannel,
        prerelease: Boolean(best.prerelease),
        source: best.source,
        releaseUrl: best.releaseUrl || RELEASES_URL,
        repoUrl: REPO_URL,
        releasesUrl: RELEASES_URL,
        publishedAt: best.publishedAt || null,
        notes: best.notes || "",
        tarballUrl: best.tarballUrl || null,
        tarballAssetName: best.tarballAssetName || null,
        checksumUrl: best.checksumUrl || null,
        canInstall: ctx.canInstall,
        installMode: ctx.installMode,
        updateCommand: ctx.updateCommand,
        checkedAt: now,
        retryAfterMs: null,
        error: null,
        cached: false,
      };
      await writeCache(normChannel, result);
      return result;
    } catch (err) {
      return {
        status: "error",
        currentVersion,
        latestVersion: null,
        channel: normChannel,
        prerelease: false,
        source: "github-release",
        releaseUrl: RELEASES_URL,
        repoUrl: REPO_URL,
        releasesUrl: RELEASES_URL,
        publishedAt: null,
        notes: "",
        canInstall: ctx.canInstall,
        installMode: ctx.installMode,
        updateCommand: ctx.updateCommand,
        checkedAt: now,
        retryAfterMs: null,
        error: err?.name === "TimeoutError" ? "Connection to GitHub timed out" : String(err?.message || err).slice(0, 180),
        cached: false,
      };
    }
  }

  async function verifyChecksumIfProvided(checksumUrl, assetName, actualSha256) {
    if (!checksumUrl || !assetName) return { verified: false, skipped: true };
    const res = await safeFetch(checksumUrl, { timeoutMs: CHECK_TIMEOUT_MS });
    if (!res.ok) {
      await res.body?.cancel?.().catch?.(() => {});
      throw new Error(`Checksum file unavailable (HTTP ${res.status})`);
    }
    const text = await readTextCapped(res, 64 * 1024);
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const m = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
      if (!m) continue;
      if (path.basename(m[2].trim()) === path.basename(assetName)) {
        if (m[1].toLowerCase() !== actualSha256.toLowerCase()) {
          throw new Error(`SHA-256 checksum mismatch for ${assetName}`);
        }
        return { verified: true, skipped: false };
      }
    }
    return { verified: false, skipped: true };
  }

  async function runGitDevInstall(ctx, targetVersion) {
    const { repoRoot } = ctx;
    await writeInstallState({
      status: "preparing",
      version: targetVersion,
      detail: "Checking local git workspace…",
    });

    const { stdout: dirty } = await execFileAsync("git", ["-C", repoRoot, "status", "--porcelain"], {
      timeout: 15_000,
    });
    if (dirty.trim()) {
      throw new Error("Local git repository has uncommitted changes. Commit or stash first, then retry.");
    }

    await writeInstallState({
      status: "downloading",
      version: targetVersion,
      detail: "Fetching latest release from GitHub…",
    });
    await execFileAsync("git", ["-C", repoRoot, "fetch", "--tags", "origin"], { timeout: 60_000 });
    await execFileAsync("git", ["-C", repoRoot, "pull", "--ff-only", "origin", "main"], { timeout: 60_000 });

    await writeInstallState({
      status: "verifying",
      version: targetVersion,
      detail: "Building updated plugin bundles…",
    });
    await execFileAsync("npm", ["run", "build"], { cwd: repoRoot, timeout: 120_000 });

    await writeInstallState({
      status: "installing",
      version: targetVersion,
      detail: "Applying update…",
    });
    const agyPluginsDir = path.join(os.homedir(), ".gemini", "config", "plugins");
    const hasAgyAndroid = existsSync(path.join(agyPluginsDir, "android-emulator"));
    const hasAgyIos = existsSync(path.join(agyPluginsDir, "ios-simulator"));
    if (hasAgyAndroid || hasAgyIos) {
      const flag = hasAgyAndroid && hasAgyIos ? "--all" : hasAgyAndroid ? "--android" : "--ios";
      const safeEnv = { ...process.env, ANTIGRAVITY_CSRF_TOKEN: "" };
      await execFileAsync("bash", [path.join(repoRoot, "scripts", "install.sh"), flag, "-y"], {
        cwd: repoRoot,
        env: safeEnv,
        timeout: 180_000,
      });
    }
    if (isOrcaWorker()) {
      // Schedule Orca dev reload slightly after returning completed state
      setTimeout(() => {
        execFile("orca", ["plugin", "dev", "reload"], { timeout: 15_000 }, () => {});
      }, 600).unref?.();
    }
  }

  async function runStandaloneCopyInstall(ctx, checkResult) {
    const targetVersion = checkResult.latestVersion;
    const tarballUrl = checkResult.tarballUrl;
    if (!tarballUrl || !isAllowedGitHubUrl(tarballUrl)) {
      throw new Error("No verified GitHub download archive found for this release.");
    }

    const stagingDir = path.join(getDataDir(), `.update-staging-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`);
    const tarPath = path.join(stagingDir, "release.tar.gz");
    const extractDir = path.join(stagingDir, "src");

    await fs.mkdir(extractDir, { recursive: true });
    try {
      await writeInstallState({
        status: "downloading",
        version: targetVersion,
        detail: `Downloading v${targetVersion} from GitHub…`,
      });
      const dl = await downloadFileCapped(tarballUrl, tarPath);

      await writeInstallState({
        status: "verifying",
        version: targetVersion,
        detail: "Verifying package integrity…",
      });
      if (checkResult.checksumUrl && checkResult.tarballAssetName) {
        await verifyChecksumIfProvided(checkResult.checksumUrl, checkResult.tarballAssetName, dl.sha256);
      }

      await execFileAsync("tar", ["-xzf", tarPath, "-C", extractDir], { timeout: 60_000 });
      const topEntries = (await fs.readdir(extractDir)).filter((name) => !name.startsWith("."));
      const extractedRoot =
        topEntries.length === 1 && existsSync(path.join(extractDir, topEntries[0], "scripts", "install.sh"))
          ? path.join(extractDir, topEntries[0])
          : extractDir;
      const installerPath = path.join(extractedRoot, "scripts", "install.sh");
      if (!existsSync(installerPath)) {
        throw new Error("Downloaded archive is missing scripts/install.sh");
      }

      await writeInstallState({
        status: "installing",
        version: targetVersion,
        detail: `Installing v${targetVersion}…`,
      });

      const targetParent = ctx.pluginsParentDir;
      const hasAndroid = existsSync(path.join(targetParent, "android-emulator"));
      const hasIos = existsSync(path.join(targetParent, "ios-simulator"));
      const pluginFlag =
        hasAndroid && hasIos
          ? "--all"
          : pluginId === "ios-simulator"
            ? "--ios"
            : "--android";

      // Snapshot current plugin code (excluding node_modules & data) for atomic rollback on failure
      const backupDir = path.join(stagingDir, "backup");
      let hasBackup = false;
      try {
        await fs.mkdir(backupDir, { recursive: true });
        await execFileAsync(
          "rsync",
          [
            "-a",
            "--exclude=node_modules",
            "--exclude=data",
            "--exclude=.orca",
            `${pluginRootDir}/`,
            `${backupDir}/`,
          ],
          { timeout: 30_000 }
        );
        hasBackup = true;
      } catch {
        hasBackup = false;
      }

      const safeEnv = { ...process.env, ANTIGRAVITY_CSRF_TOKEN: "" };
      try {
        await execFileAsync(
          "bash",
          [installerPath, pluginFlag, "--target", targetParent, "-y"],
          {
            cwd: extractedRoot,
            env: safeEnv,
            timeout: 240_000,
            maxBuffer: 8 * 1024 * 1024,
          }
        );
      } catch (installErr) {
        if (hasBackup) {
          try {
            await execFileAsync(
              "rsync",
              [
                "-a",
                "--delete",
                "--exclude=node_modules",
                "--exclude=data",
                "--exclude=.orca",
                `${backupDir}/`,
                `${pluginRootDir}/`,
              ],
              { timeout: 30_000 }
            );
            installErr.rolledBack = true;
          } catch {
            // rollback best-effort
          }
        }
        throw installErr;
      }
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function startUpdate({ channel = "stable" } = {}) {
    if (activeInstallPromise) {
      return getInstallStatus();
    }

    const normChannel = normalizeUpdateChannel(channel);
    const ctx = detectInstallContext();
    if (!ctx.canInstall) {
      return {
        status: "failed",
        currentVersion: readCurrentVersion(),
        error:
          ctx.installMode === "orca-installed"
            ? "Orca manages installed plugin bundles externally. Use Open Release or Copy Command to update."
            : "In-app update is unavailable for this installation layout.",
        updateCommand: ctx.updateCommand,
        releaseUrl: RELEASES_URL,
      };
    }

    await writeInstallState({
      status: "preparing",
      version: null,
      detail: "Checking latest version…",
    });

    const job = (async () => {
      let targetVersion = null;
      try {
        const latest = await checkForUpdates({ channel: normChannel, force: true });
        if (latest.status !== "available" || !latest.latestVersion) {
          await writeInstallState({
            status: "idle",
            version: latest.currentVersion,
            detail: "Already up to date.",
          });
          return;
        }
        targetVersion = latest.latestVersion;

        if (ctx.installMode === "git-dev") {
          await runGitDevInstall(ctx, targetVersion);
        } else {
          await runStandaloneCopyInstall(ctx, latest);
        }

        await writeInstallState({
          status: "completed",
          version: targetVersion,
          detail: `Updated ${displayName} to v${targetVersion}. Reopen panel to load the new version.`,
        });
      } catch (err) {
        log(`Update failed: ${err?.message || err}`);
        await writeInstallState({
          status: err?.rolledBack ? "rolled-back" : "failed",
          version: targetVersion,
          error: String(err?.message || err).slice(0, 220),
        });
      } finally {
        activeInstallPromise = null;
      }
    })();

    activeInstallPromise = job;
    return getInstallStatus();
  }

  return {
    getInfo() {
      const ctx = detectInstallContext();
      return {
        pluginId,
        displayName,
        currentVersion: readCurrentVersion(),
        repoUrl: REPO_URL,
        releasesUrl: RELEASES_URL,
        canInstall: ctx.canInstall,
        installMode: ctx.installMode,
        updateCommand: ctx.updateCommand,
      };
    },
    checkForUpdates,
    startUpdate,
    getInstallStatus,
  };
}
