import { execFile } from "node:child_process";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const EXEC_ENV = {
  ...process.env,
  PATH: `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${process.env.PATH || ""}`,
};

let customBinDir = null;

export function setNativeBinDir(dir) {
  customBinDir = dir ? path.resolve(dir) : null;
}

export function getDefaultOrcaDataDir() {
  return path.join(os.homedir(), ".orca-mobile-simulators", "ios-simulator");
}

function getCandidateBinPaths(name) {
  const candidates = [];
  if (name === "sim-streamer" && process.env.IOS_SIM_STREAMER_BIN) {
    candidates.push(path.resolve(process.env.IOS_SIM_STREAMER_BIN));
  }
  if (name === "sim-profiler" && process.env.IOS_SIM_PROFILER_BIN) {
    candidates.push(path.resolve(process.env.IOS_SIM_PROFILER_BIN));
  }
  if (customBinDir) {
    candidates.push(path.join(customBinDir, name));
  }
  if (process.env.MOBILE_SIM_DATA_DIR) {
    candidates.push(path.join(path.resolve(process.env.MOBILE_SIM_DATA_DIR), "bin", name));
  }
  candidates.push(path.join(getDefaultOrcaDataDir(), "bin", name));
  // Works both from server/*.mjs and bundled orca/worker.mjs (both sit 1 level below plugin root)
  candidates.push(path.resolve(__dirname, "../bin", name));
  candidates.push(path.resolve(__dirname, "bin", name));
  return candidates;
}

export function resolveNativeBin(name) {
  for (const p of getCandidateBinPaths(name)) {
    try {
      if (fsSync.existsSync(p)) {
        fsSync.accessSync(p, fsSync.constants.X_OK);
        return p;
      }
    } catch {
      // continue searching
    }
  }
  return null;
}

function resolveNativeSource(filename) {
  const candidates = [
    path.resolve(__dirname, "../native", filename),
    path.resolve(__dirname, "native", filename),
  ];
  for (const p of candidates) {
    if (fsSync.existsSync(p)) return p;
  }
  return null;
}

async function findAxeFrameworksDir() {
  if (
    process.env.AXE_FRAMEWORKS_DIR &&
    fsSync.existsSync(path.join(process.env.AXE_FRAMEWORKS_DIR, "FBSimulatorControl.framework"))
  ) {
    return process.env.AXE_FRAMEWORKS_DIR;
  }
  try {
    const { stdout } = await execFileAsync("brew", ["--prefix", "axe"], {
      env: EXEC_ENV,
      timeout: 5000,
    });
    const prefix = stdout.trim();
    if (prefix) {
      const fwDir = path.join(prefix, "libexec", "Frameworks");
      if (fsSync.existsSync(path.join(fwDir, "FBSimulatorControl.framework"))) {
        return fwDir;
      }
    }
  } catch {
    // ignore
  }
  for (const dir of [
    "/opt/homebrew/opt/axe/libexec/Frameworks",
    "/usr/local/opt/axe/libexec/Frameworks",
  ]) {
    if (fsSync.existsSync(path.join(dir, "FBSimulatorControl.framework"))) {
      return dir;
    }
  }
  return null;
}

let ensurePromise = null;

/**
 * Ensures `sim-profiler` and `sim-streamer` exist on macOS.
 * When running inside an immutable plugin directory (e.g., Orca), compiles
 * missing binaries into `<dataDir>/bin/` outside the plugin directory so
 * plugin integrity hashes are never mutated.
 */
export async function ensureNativeHelpers(dataDir) {
  if (ensurePromise) return ensurePromise;
  ensurePromise = (async () => {
    const outBinDir = path.join(
      dataDir || process.env.MOBILE_SIM_DATA_DIR || getDefaultOrcaDataDir(),
      "bin"
    );
    setNativeBinDir(outBinDir);

    let simProfiler = resolveNativeBin("sim-profiler");
    let simStreamer = resolveNativeBin("sim-streamer");
    const built = [];
    const errors = [];

    if (process.platform !== "darwin") {
      return { simProfiler, simStreamer, built, errors };
    }
    if (simProfiler && simStreamer) {
      return { simProfiler, simStreamer, built, errors };
    }

    await fs.mkdir(outBinDir, { recursive: true }).catch(() => {});

    if (!simProfiler) {
      const src = resolveNativeSource("sim_profiler.c");
      if (src) {
        const out = path.join(outBinDir, "sim-profiler");
        try {
          await execFileAsync("clang", ["-O2", "-Wall", "-Wextra", src, "-o", out], {
            env: EXEC_ENV,
            timeout: 30_000,
          });
          await fs.chmod(out, 0o755);
          simProfiler = out;
          built.push("sim-profiler");
        } catch (err) {
          errors.push(`sim-profiler build failed: ${err?.message || err}`);
        }
      }
    }

    if (!simStreamer) {
      const src = resolveNativeSource("sim_streamer.m");
      const axeFwDir = await findAxeFrameworksDir();
      if (src && axeFwDir) {
        const out = path.join(outBinDir, "sim-streamer");
        try {
          await execFileAsync(
            "clang",
            [
              "-fobjc-arc",
              "-O2",
              `-F${axeFwDir}`,
              `-Wl,-rpath,${axeFwDir}`,
              "-framework",
              "Foundation",
              "-framework",
              "AVFoundation",
              "-framework",
              "CoreMedia",
              "-framework",
              "CoreVideo",
              "-framework",
              "IOSurface",
              "-framework",
              "VideoToolbox",
              "-framework",
              "CoreGraphics",
              "-framework",
              "FBControlCore",
              "-framework",
              "FBSimulatorControl",
              src,
              "-o",
              out,
            ],
            { env: EXEC_ENV, timeout: 45_000 }
          );
          await fs.chmod(out, 0o755);
          simStreamer = out;
          built.push("sim-streamer");
        } catch (err) {
          errors.push(`sim-streamer build failed: ${err?.message || err}`);
        }
      } else if (!axeFwDir) {
        errors.push("AXe frameworks not found (install via `brew install cameroncooke/axe/axe` for 60/120fps streaming)");
      }
    }

    return { simProfiler, simStreamer, built, errors };
  })().finally(() => {
    ensurePromise = null;
  });
  return ensurePromise;
}
