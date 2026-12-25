import { pluginRuntime } from "../../server/index.mjs";
import { createOrcaWorker } from "./orca_bridge.mjs";

const worker = createOrcaWorker({
  pluginId: "android-emulator",
  platform: "android",
  mcpPort: 47921,
  statusBarId: "device-status",
  defaultStatusText: "Android",
  runtime: pluginRuntime,
  async onBeforeStart({ orca, granted }) {
    if (pluginRuntime.profiler?.automation) {
      pluginRuntime.profiler.automation.onEvent = ({ type, run, cancelled }) => {
        if (type !== "run_complete" || cancelled || !run) return;
        if (!granted.has("notifications:show")) return;
        const status = String(run.budget?.status || "done").toUpperCase();
        const title =
          run.trigger === "auto_anomaly"
            ? `Flight Recorder Auto-Capture (${status})`
            : `Perfetto ${run.scenarioName || "Automation"} (${status})`;
        const p95 = run.metrics?.p95Ms?.median;
        const jank = run.metrics?.jankyPct?.median;
        const ttid = run.metrics?.startupMs?.median;
        const parts = [];
        if (ttid != null) parts.push(`TTID ${ttid}ms`);
        if (p95 != null) parts.push(`P95 ${p95}ms`);
        if (jank != null) parts.push(`Jank ${jank}%`);
        void orca.host
          .call("notifications.show", {
            title,
            body: parts.length > 0 ? `${run.packageName || "App"} · ${parts.join(" · ")}` : run.packageName || "Completed",
          })
          .catch(() => {});
      };
    }
  },
  async getDeviceSummary() {
    const devices = await pluginRuntime.manager.listDevices({ onlyRunning: false }).catch(() => []);
    const running = devices.filter((d) => d.isRunning);
    if (running.length === 0) {
      return {
        text: "Android: Idle",
        tone: "neutral",
        tooltip: `${devices.length} Android AVD(s) available — open Android Emulator panel to boot`,
        commandSummary: `Android Emulator: 0 running, ${devices.length} AVD(s) configured.`,
      };
    }
    const primary = running[0];
    const shortName = String(primary.displayName || primary.name || primary.serial || "Device").slice(0, 22);
    const label = running.length > 1 ? `${shortName} +${running.length - 1}` : shortName;
    const names = running.map((d) => d.displayName || d.name || d.serial).join(", ");
    return {
      text: label,
      tone: "success",
      tooltip: `${running.length} Android device(s) online: ${names} (MCP http://127.0.0.1:47921/mcp)`,
      commandSummary: `Android online (${running.length}): ${names}`,
    };
  },
  extraCommands: [
    {
      id: "android-emulator.cold-startup",
      async handler(_args, _ctx, { runtime }) {
        const res = await runtime.invokeTool("perfetto_automation", {
          action: "run",
          scenarioId: "cold_startup",
          iterations: 1,
        });
        if (res?.isError) {
          throw new Error(res.content?.[0]?.text || "Cold Startup benchmark failed");
        }
        return res.content?.[0]?.text || "Cold Startup Perfetto benchmark completed.";
      },
    },
  ],
});

export default worker.activate;
export const deactivate = worker.deactivate;
