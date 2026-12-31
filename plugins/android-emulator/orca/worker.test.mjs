import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as workerMain from "./worker.mjs";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function withTempDataDir(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "orca-android-test-"));
  const prevData = process.env.MOBILE_SIM_DATA_DIR;
  const prevPoll = process.env.ORCA_DISABLE_STATUS_POLL;
  const prevMcp = process.env.ORCA_DISABLE_MCP_HTTP;
  process.env.MOBILE_SIM_DATA_DIR = dir;
  process.env.ORCA_DISABLE_STATUS_POLL = "1";
  try {
    return await fn(dir);
  } finally {
    if (prevData === undefined) delete process.env.MOBILE_SIM_DATA_DIR;
    else process.env.MOBILE_SIM_DATA_DIR = prevData;
    if (prevPoll === undefined) delete process.env.ORCA_DISABLE_STATUS_POLL;
    else process.env.ORCA_DISABLE_STATUS_POLL = prevPoll;
    if (prevMcp === undefined) delete process.env.ORCA_DISABLE_MCP_HTTP;
    else process.env.ORCA_DISABLE_MCP_HTTP = prevMcp;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("android worker activates cleanly, handles tool.call, stream events, attachContext, and commands with zero host refusals", async () => {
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
              terminalId: "term-claude-1",
              title: "Claude Code",
              agent: "claude",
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
      // 1. Unknown tool returns structured MCP error (not crash)
      const unknown = await worker.request("tool.call", { name: "does_not_exist", args: {} });
      assert.equal(unknown.isError, true);
      assert.match(unknown.content[0].text, /Unknown tool/);

      // 2. Save a component snapshot via app_attach_component and attach it to active Orca agent terminal
      const savedSnap = await worker.request("tool.call", {
        name: "app_attach_component",
        args: { imageBase64: TINY_PNG_B64, label: "Checkout Button" },
      });
      assert.equal(Boolean(savedSnap.isError), false);
      const snapUri = savedSnap.structuredContent.uri;
      assert.match(snapUri, /^android-emulator:\/\/component\/[a-f0-9]+\.png$/);

      const attachRes = await worker.request("host.attachContext", {
        content: [
          { type: "text", text: "Android UI Component: Checkout Button" },
          { type: "resource_link", uri: snapUri },
        ],
      });
      assert.equal(attachRes.ok, true);
      assert.equal(attachRes.deliveredToTerminal, true);
      assert.equal(attachRes.terminalId, "term-claude-1");
      assert.equal(attachRes.savedFiles.length, 1);
      const st = await fs.stat(attachRes.savedFiles[0]);
      assert.ok(st.size > 20, "Attached component PNG was written to temp data dir");

      const termCalls = host.callsOf("terminal.sendText");
      assert.equal(termCalls.length, 1);
      assert.equal(termCalls[0].terminalId, "term-claude-1");
      assert.equal(termCalls[0].enter, false);
      assert.match(termCalls[0].text, /Checkout Button/);

      // 3. Open virtual events stream and verify immediate events_ready handshake
      const streamRes = await worker.request(
        "stream.open",
        { channel: "events", params: { channel: "events" } },
        { panel: "android-emulator-panel" }
      );
      assert.equal(streamRes.ok, true);
      assert.ok(streamRes.sessionId);
      assert.ok(
        streamRes.texts.some((t) => t.includes("events_ready")),
        "Events stream returns events_ready immediately"
      );

      const closeRes = await worker.request("stream.close", { sessionId: streamRes.sessionId });
      assert.equal(closeRes.ok, true);

      // 4. Reject unsafe URL protocols in host.openExternal
      const blockedUrl = await worker.request("host.openExternal", { url: "file:///etc/passwd" });
      assert.equal(blockedUrl.opened, false);
      assert.equal(blockedUrl.reason, "disallowed_protocol");

      // 5. Command updates status bar cleanly
      const cmdOut = await worker.command("android-emulator.refresh");
      assert.equal(typeof cmdOut, "string");
      assert.ok(host.callsOf("statusBar.update").length >= 1);

      // 6. Update info RPC returns current version and persists update settings cleanly
      const updInfo = await worker.request("tool.call", {
        name: "app_interact",
        args: { action: "get_update_info" },
      });
      assert.equal(Boolean(updInfo.isError), false);
      assert.equal(updInfo.structuredContent?.info?.currentVersion, "1.2.0");
      assert.equal(updInfo.structuredContent?.info?.pluginId, "android-emulator");

      const savedPrefs = await worker.request("tool.call", {
        name: "app_interact",
        args: {
          action: "save_settings",
          payload: { updateChannel: "beta", autoCheckUpdates: false },
        },
      });
      assert.equal(savedPrefs.structuredContent?.settings?.updateChannel, "beta");
      assert.equal(savedPrefs.structuredContent?.settings?.autoCheckUpdates, false);

      // 7. Zero Orca host refusals
      assert.deepEqual(worker.refusals, []);
    } finally {
      await worker.deactivate();
    }
  });
});

test("android worker serves localhost Streamable HTTP MCP exposing only agent-facing tools", async () => {
  await withTempDataDir(async () => {
    delete process.env.ORCA_DISABLE_MCP_HTTP;
    const host = mockHost({
      settings: { mcpServerEnabled: true },
      results: { "statusBar.update": { ok: true } },
    });

    const worker = await mountWorker(workerMain, { host });
    try {
      const health = await fetch("http://127.0.0.1:47921/health").then((r) => r.json());
      assert.equal(health.ok, true);
      assert.equal(health.service, "android-emulator");

      // Verify DNS-rebinding Origin guard rejects foreign Origin
      const forbidden = await fetch("http://127.0.0.1:47921/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example.com",
        },
        body: "{}",
      });
      assert.equal(forbidden.status, 403);

      // Initialize MCP session
      const initRes = await fetch("http://127.0.0.1:47921/mcp", {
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
      const listRes = await fetch("http://127.0.0.1:47921/mcp", {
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
      assert.ok(names.includes("list_emulators"), "Exposes list_emulators");
      assert.ok(names.includes("inspect_system"), "Exposes inspect_system");
      assert.ok(names.includes("wait_for_ui"), "Exposes wait_for_ui");
      assert.ok(names.includes("wait_for_log"), "Exposes wait_for_log");
      assert.ok(names.includes("perfetto_automation"), "Exposes perfetto_automation");
      assert.ok(names.includes("inspect_sqlite"), "Exposes inspect_sqlite");
      assert.ok(names.includes("inspect_storage"), "Exposes inspect_storage");
      assert.ok(!names.includes("app_state"), "Does not leak app-only tool app_state");
      assert.ok(!names.includes("app_profiler"), "Does not leak app-only tool app_profiler");
      assert.ok(!names.includes("app_data"), "Does not leak app-only tool app_data");

      // Verify SKILL.md stays synchronized with live MCP tool JSON schemas (prevents BUG-07 drift)
      const skillPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../skills/android-emulator/SKILL.md");
      const skillText = await fs.readFile(skillPath, "utf8");
      const toolByName = new Map(parsed.result.tools.map((t) => [t.name, t]));
      for (const name of names) {
        assert.ok(skillText.includes(`\`${name}\``), `SKILL.md documents tool '${name}'`);
      }
      // Verify critical parameters referenced in SKILL.md exist on actual MCP JSON schemas
      const expectedParams = {
        swipe: ["gesture", "startX", "startY", "endX", "endY", "duration"],
        describe_ui: ["mode", "format", "interactiveOnly", "query", "maxNodes", "fast", "x", "y"],
        tap: ["id", "text", "desc", "hint", "exact", "index", "strict", "count", "hold"],
        type_text: ["text", "method", "key", "keycode", "clearFirst", "pressEnter"],
        read_logs: ["buffer", "packageName", "tag", "excludeTag", "level", "exactLevel", "grep", "excludeGrep", "regex", "sinceSeconds", "since", "lines", "clear"],
        screenshot: ["format", "maxWidth", "quality", "savePath"],
        device_settings: ["wake", "stayAwake"],
        inspect_system: ["service", "section", "component", "noredact", "packageName", "grep", "regex", "contextLines", "maxLines", "tail"],
        wait_for_ui: ["id", "text", "desc", "hint", "exact", "state", "timeoutMs", "intervalMs", "fast"],
        wait_for_log: ["buffer", "packageName", "tag", "level", "grep", "regex", "excludeTag", "excludeGrep", "sinceSeconds", "fromNow", "timeoutMs", "intervalMs", "maxMatches"],
        list_emulators: ["onlyRunning", "includeState"],
      };
      for (const [toolName, params] of Object.entries(expectedParams)) {
        const schemaProps = Object.keys(toolByName.get(toolName)?.inputSchema?.properties || {});
        for (const p of params) {
          assert.ok(schemaProps.includes(p), `Tool '${toolName}' schema includes param '${p}'`);
          assert.ok(skillText.includes(p), `SKILL.md documents param '${p}' for '${toolName}'`);
        }
      }
      assert.deepEqual(worker.refusals, []);
    } finally {
      await worker.deactivate();
    }
  });
});
