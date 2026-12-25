import { pluginRuntime } from "../../server/index.mjs";
import { createOrcaWorker } from "./orca_bridge.mjs";

const worker = createOrcaWorker({
  pluginId: "ios-simulator",
  platform: "ios",
  mcpPort: 47922,
  statusBarId: "device-status",
  defaultStatusText: "iOS Sim",
  runtime: pluginRuntime,
  async onBeforeStart({ log }) {
    if (process.platform === "darwin" && process.env.ORCA_SKIP_NATIVE_BUILD !== "1") {
      const res = await pluginRuntime.ensureNativeHelpers().catch((err) => ({
        errors: [err?.message || String(err)],
        built: [],
      }));
      if (res?.built?.length > 0) {
        log(`Compiled native helpers outside plugin directory: ${res.built.join(", ")}`);
      }
      if (res?.errors?.length > 0) {
        log(`Native helper note: ${res.errors.join("; ")}`);
      }
    }
  },
  async getDeviceSummary() {
    const devices = await pluginRuntime.manager.listSimulators().catch(() => []);
    const booted = devices.filter((d) => d.state === "Booted");
    if (booted.length === 0) {
      return {
        text: "iOS: Idle",
        tone: "neutral",
        tooltip: `${devices.length} iOS Simulator(s) available — open iOS Simulator panel to boot`,
        commandSummary: `iOS Simulator: 0 booted, ${devices.length} simulator(s) installed.`,
      };
    }
    const primary = booted[0];
    const shortName = String(primary.name || "iPhone").slice(0, 22);
    const label = booted.length > 1 ? `${shortName} +${booted.length - 1}` : shortName;
    const names = booted.map((d) => d.name).join(", ");
    return {
      text: label,
      tone: "success",
      tooltip: `${booted.length} iOS Simulator(s) booted: ${names} (MCP http://127.0.0.1:47922/mcp)`,
      commandSummary: `iOS Simulator booted (${booted.length}): ${names}`,
    };
  },
});

export default worker.activate;
export const deactivate = worker.deactivate;
