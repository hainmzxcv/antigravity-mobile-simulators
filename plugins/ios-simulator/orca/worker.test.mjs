import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as workerMain from "./worker.mjs";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function withTempDataDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "orca-ios-test-"));
  const prevData = process.env.MOBILE_SIM_DATA_DIR;
  const prevPoll = process.env.ORCA_DISABLE_STATUS_POLL;
  const prevMcp = process.env.ORCA_DISABLE_MCP_HTTP;
  const prevNative = process.env.ORCA_SKIP_NATIVE_BUILD;
  process.env.MOBILE_SIM_DATA_DIR = dir;
  process.env.ORCA_DISABLE_STATUS_POLL = "1";
  process.env.ORCA_SKIP_NATIVE_BUILD = "1";
  try {
    return await fn(dir);
  } finally {
    if (prevData === undefined) delete process.env.MOBILE_SIM_DATA_DIR;
    else process.env.MOBILE_SIM_DATA_DIR = prevData;
    if (prevPoll === undefined) delete process.env.ORCA_DISABLE_STATUS_POLL;
    else process.env.ORCA_DISABLE_STATUS_POLL = prevPoll;
    if (prevMcp === undefined) delete process.env.ORCA_DISABLE_MCP_HTTP;
    else process.env.ORCA_DISABLE_MCP_HTTP = prevMcp;
    if (prevNative === undefined) delete process.env.ORCA_SKIP_NATIVE_BUILD;
    else process.env.ORCA_SKIP_NATIVE_BUILD = prevNative;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("ios worker activates cleanly, handles tool.call, stream guard, attachContext, and commands with zero host refusals", async () => {
  await withTempDataDir(async (tmpDir) => {
    process.env.ORCA_DISABLE_MCP_HTTP = "1";
    const host = mockHost({
      settings: {
        screenshotDir: tmpDir,
        videoDir: tmpDir,
        attachToAgentTerminal: true,
        mcpServerEnabled: false,
      },
      results: {
        "agents.list": {
          agents: [
            {
              terminalId: "term-codex-1",
              title: "Codex",
              agent: "codex",
              state: "waiting",
              stateStartedAt: Date.now(),
            },
          ],
        },
        "terminal.sendText": { accepted: true },
        "statusBar.update": { ok: true },
        "notifications.show": { delivered: true },
      },
    });

    const worker = await mountWorker(workerMain, { host });
    try {
      // 1. Unknown tool returns structured error
      const unknown = await worker.request("tool.call", { name: "does_not_exist", args: {} });
      assert.equal(unknown.isError, true);
      assert.match(unknown.content[0].text, /Unknown tool/);

      // 2. Save component snapshot and attach to Orca agent terminal
      const savedSnap = await worker.request("tool.call", {
        name: "app_save_component_snapshot",
        args: { base64: TINY_PNG_B64, label: "iOS Tab Bar" },
      });
      assert.equal(Boolean(savedSnap.isError), false);
      const snapUri = savedSnap.structuredContent.uri;
      assert.match(snapUri, /^ios-simulator:\/\/component\/[a-f0-9]+\.png$/);

      const attachRes = await worker.request("host.attachContext", {
        content: [
          { type: "text", text: "iOS UI Component: Tab Bar" },
          { type: "resource_link", uri: snapUri },
        ],
      });
      assert.equal(attachRes.ok, true);
      assert.equal(attachRes.deliveredToTerminal, true);
      assert.equal(attachRes.terminalId, "term-codex-1");
      assert.equal(attachRes.savedFiles.length, 1);
      const st = await fs.stat(attachRes.savedFiles[0]);
      assert.ok(st.size > 20, "Attached iOS component PNG was written to temp data dir");

      const termCalls = host.callsOf("terminal.sendText");
      assert.equal(termCalls.length, 1);
      assert.equal(termCalls[0].terminalId, "term-codex-1");
      assert.equal(termCalls[0].enter, false);
      assert.match(termCalls[0].text, /iOS UI Component: Tab Bar/);

      // 3. stream.open without UDID closes cleanly with code 4002
      const badStream = await worker.request(
        "stream.open",
        { channel: "video", params: {} },
        { panel: "ios-simulator-panel" }
      );
      assert.equal(badStream.ok, true);
      assert.equal(badStream.closed, true);
      assert.equal(badStream.closeCode, 4002);

      // 4. Reject unsafe URL protocols in host.openExternal
      const blockedUrl = await worker.request("host.openExternal", { url: "javascript:alert(1)" });
      assert.equal(blockedUrl.opened, false);
      assert.equal(blockedUrl.reason, "disallowed_protocol");

      // 5. Command updates status bar cleanly
      const cmdOut = await worker.command("ios-simulator.refresh");
      assert.equal(typeof cmdOut, "string");
      assert.ok(host.callsOf("statusBar.update").length >= 1);

      // 6. Update info RPC returns current version and persists update settings cleanly
      const updInfo = await worker.request("tool.call", {
        name: "app_interact",
        args: { action: "get_update_info" },
      });
      assert.equal(Boolean(updInfo.isError), false);
      assert.equal(updInfo.structuredContent?.result?.info?.currentVersion, "1.2.0");
      assert.equal(updInfo.structuredContent?.result?.info?.pluginId, "ios-simulator");

      const savedPrefs = await worker.request("tool.call", {
        name: "app_interact",
        args: {
          action: "save_settings",
          payload: { updateChannel: "beta", autoCheckUpdates: false },
        },
      });
      assert.equal(savedPrefs.structuredContent?.result?.settings?.updateChannel, "beta");
      assert.equal(savedPrefs.structuredContent?.result?.settings?.autoCheckUpdates, false);

      // 7. Zero Orca host refusals
      assert.deepEqual(worker.refusals, []);
    } finally {
      await worker.deactivate();
    }
  });
});

test("ios worker serves localhost Streamable HTTP MCP exposing only agent-facing tools", async () => {
  await withTempDataDir(async () => {
    delete process.env.ORCA_DISABLE_MCP_HTTP;
    const host = mockHost({
      settings: { mcpServerEnabled: true },
      results: { "statusBar.update": { ok: true } },
    });

    const worker = await mountWorker(workerMain, { host });
    try {
      const health = await fetch("http://127.0.0.1:47922/health").then((r) => r.json());
      assert.equal(health.ok, true);
      assert.equal(health.service, "ios-simulator");

      // Initialize MCP session
      const initRes = await fetch("http://127.0.0.1:47922/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "orca-test-client", version: "1.0.0" },
          },
        }),
      });
      assert.equal(initRes.status, 200);
      const sessionId = initRes.headers.get("mcp-session-id");
      assert.ok(sessionId, "Stateful Streamable HTTP MCP returned mcp-session-id");

      // List exposed tools
      const listRes = await fetch("http://127.0.0.1:47922/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "mcp-session-id": sessionId,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      assert.equal(listRes.status, 200);
      const rawText = await listRes.text();
      const jsonLine = rawText.startsWith("{")
        ? rawText
        : rawText
            .split("\n")
            .find((l) => l.startsWith("data:"))
            ?.slice(5)
            .trim();
      const parsed = JSON.parse(jsonLine);
      const names = parsed.result.tools.map((t) => t.name);
      assert.ok(names.includes("list_simulators"), "Exposes list_simulators");
      assert.ok(names.includes("read_profiler"), "Exposes read_profiler");
      assert.ok(names.includes("inspect_sqlite"), "Exposes inspect_sqlite");
      assert.ok(names.includes("inspect_storage"), "Exposes inspect_storage");
      assert.ok(!names.includes("app_get_state"), "Does not leak app-only tool app_get_state");
      assert.ok(!names.includes("app_profiler"), "Does not leak app-only tool app_profiler");
      assert.ok(!names.includes("app_data"), "Does not leak app-only tool app_data");
      assert.deepEqual(worker.refusals, []);
    } finally {
      await worker.deactivate();
    }
  });
});
