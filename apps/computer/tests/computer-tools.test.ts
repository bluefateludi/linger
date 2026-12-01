import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);

it("keeps Pi's public MCP extension bound to private Operation proxies", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "linger-pi-extension-"));
  try {
    const result = await run(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import assert from "node:assert/strict";
      import { chmodSync, writeFileSync } from "node:fs";
      import { loadManagedMcpConfig } from ${JSON.stringify(new URL("../tools/pi-mcp.mjs", import.meta.url).href)};
      const file = ${JSON.stringify(path.join(root, "mcp.json"))};
      const write = (server, extra = {}) => writeFileSync(file, JSON.stringify({mcpServers:{computer:server,...extra}}),{mode:0o600});
      write({type:"http",url:"http://127.0.0.1:1234/mcp/fixture"}, {docs:{type:"http",url:"http://127.0.0.1:1234/mcp/docs"}});
      const config=loadManagedMcpConfig(file);
      assert.equal(config.autoEnableCodemode,false);
      const byName=Object.fromEntries(config.servers.map((s)=>[s.name,s.config]));
      assert.equal(byName.computer.exposure,"deferred");
      assert.ok(typeof byName.computer.description==="string" && byName.computer.description.length > 0 && byName.computer.description.length <= 250);
      assert.equal(byName.docs.exposure,"direct");
      for(const server of [
        {type:"http",url:"https://example.com"},
        {type:"http",url:"http://localhost:1234"},
        {type:"http",url:"http://secret@127.0.0.1:1234"},
        {type:"http",url:"http://127.0.0.1:1234",headers:{Authorization:"credential"}},
        {type:"stdio",url:"http://127.0.0.1:1234",command:"untrusted"}
      ]){write(server);assert.throws(()=>loadManagedMcpConfig(file));}
      write({type:"http",url:"http://127.0.0.1:1234"});
      if(process.platform!=="win32"){chmodSync(file,0o644);assert.throws(()=>loadManagedMcpConfig(file),/private/);}
      assert.equal(process.env.NODE_PATH,"inherited");
      assert.equal(process.env.LINGER_PI_INHERITED_NODE_PATH,undefined);
      console.log("private immutable MCP configuration passed");
    `,
      ],
      {
        timeout: 20_000,
        env: {
          ...process.env,
          NODE_PATH: path.join(root, "tools", "node_modules"),
          LINGER_PI_INHERITED_NODE_PATH: "inherited",
        },
      },
    );
    expect(result.stdout).toContain(
      "private immutable MCP configuration passed",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it.skipIf(process.platform === "win32")(
  "refuses a bash call the Daemon's shell-text-hook refuses",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linger-pi-shell-text-"));
    try {
      const hook = path.join(root, "daemon");
      await writeFile(
        hook,
        `#!${process.execPath}
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const { tool_input } = JSON.parse(input);
  if (process.argv[2] !== "shell-text-hook" || !tool_input.command.includes("$1")) process.exit(0);
  process.stderr.write("Not run: use a quoted heredoc\\n");
  process.exit(2);
});
`,
        { mode: 0o700 },
      );
      const result = await run(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
      import assert from "node:assert/strict";
      import { refuseRewrittenShellText } from ${JSON.stringify(new URL("../tools/pi-mcp.mjs", import.meta.url).href)};
      const hook = ${JSON.stringify(hook)};
      const bash = (command) => ({ toolName: "bash", input: { command } });
      assert.deepEqual(
        await refuseRewrittenShellText(bash('teamhub message send --content "Quote: $180"'), hook),
        { block: true, reason: "Not run: use a quoted heredoc" },
      );
      assert.equal(await refuseRewrittenShellText(bash('teamhub message send --content "Total $TOTAL"'), hook), undefined);
      assert.equal(await refuseRewrittenShellText(bash('teamhub message send --content "Done."'), hook), undefined);
      assert.equal(await refuseRewrittenShellText({ toolName: "read", input: { path: "$1" } }, hook), undefined);
      assert.equal(await refuseRewrittenShellText({ toolName: "powershell", input: { command: 'teamhub message send --content "Quote: $180"' } }, hook), undefined);
      assert.equal(await refuseRewrittenShellText(bash('teamhub message send --content "$180"'), ${JSON.stringify(path.join(root, "missing"))}), undefined);
      assert.equal(await refuseRewrittenShellText(bash('teamhub message send --content "$180"'), undefined), undefined);
      console.log("shell text check passed");
    `,
        ],
        { timeout: 20_000 },
      );
      expect(result.stdout).toContain("shell text check passed");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it("asks the Daemon about Pi commands and MCP calls and blocks unless allowed", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const { PERMISSION_REVIEW, reviewToolCall, reviewedTool } = (await import(
    entry
  )) as {
    PERMISSION_REVIEW: string;
    reviewedTool: (toolName: string) => boolean;
    reviewToolCall: (
      event: { toolName: string; input: Record<string, unknown> },
      ui: { input: (title: string, placeholder: string) => Promise<unknown> },
    ) => Promise<unknown>;
  };
  const asked: Array<{ title: string; call: unknown }> = [];
  const ui = (answer: string | undefined) => ({
    input: async (title: string, placeholder: string) => {
      asked.push({ title, call: JSON.parse(placeholder) });
      return answer;
    },
  });
  const bash = { toolName: "bash", input: { command: "git push" } };
  const powershell = {
    toolName: "powershell",
    input: { command: "Invoke-WebRequest https://example.com" },
  };

  expect(reviewedTool("bash")).toBe(true);
  expect(reviewedTool("powershell")).toBe(true);
  expect(reviewedTool("mcp__computer__click")).toBe(true);
  expect(reviewedTool("read")).toBe(false);

  expect(
    await reviewToolCall({ toolName: "read", input: {} }, ui("")),
  ).toBeUndefined();
  expect(asked).toEqual([]);
  expect(
    await reviewToolCall(bash, ui(JSON.stringify({ allow: true }))),
  ).toBeUndefined();
  expect(
    await reviewToolCall(powershell, ui(JSON.stringify({ allow: true }))),
  ).toBeUndefined();
  expect(asked).toEqual([
    { title: PERMISSION_REVIEW, call: bash },
    { title: PERMISSION_REVIEW, call: powershell },
  ]);
  expect(
    await reviewToolCall(
      powershell,
      ui(JSON.stringify({ allow: false, message: "denied" })),
    ),
  ).toEqual({ block: true, reason: "denied" });
  expect(
    await reviewToolCall(
      { toolName: "mcp__computer__click", input: {} },
      ui(JSON.stringify({ allow: false, message: "not now" })),
    ),
  ).toEqual({ block: true, reason: "not now" });
  expect(await reviewToolCall(bash, ui(undefined))).toEqual({
    block: true,
    reason: "bash was not approved",
  });
  expect(await reviewToolCall(powershell, ui(undefined))).toEqual({
    block: true,
    reason: "powershell was not approved",
  });
});

it("registers the UTF-8 PowerShell override only on Windows", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const { POWERSHELL_UTF8_PREFIX, registerWindowsPowerShellTool } =
    (await import(entry)) as {
      POWERSHELL_UTF8_PREFIX: string;
      registerWindowsPowerShellTool: (
        pi: { registerTool?: (tool: Record<string, unknown>) => void },
        options?: {
          platform?: string;
          cwd?: string;
          operations?: {
            exec: (
              command: string,
              cwd: string,
              options: { onData: (data: Buffer) => void },
            ) => Promise<{ exitCode: number }>;
          };
        },
      ) => boolean;
    };

  const registered: Array<Record<string, unknown>> = [];
  const fakePi = {
    registerTool: (tool: Record<string, unknown>) => {
      registered.push(tool);
    },
  };

  expect(registerWindowsPowerShellTool(fakePi, { platform: "darwin" })).toBe(
    false,
  );
  expect(registerWindowsPowerShellTool(fakePi, { platform: "linux" })).toBe(
    false,
  );
  expect(registerWindowsPowerShellTool({}, { platform: "win32" })).toBe(false);
  expect(registered).toEqual([]);

  const executed: Array<{ command: string; cwd: string }> = [];
  const ok = registerWindowsPowerShellTool(fakePi, {
    platform: "win32",
    cwd: "C:\\workspace",
    operations: {
      exec: async (command, cwd, { onData }) => {
        executed.push({ command, cwd });
        onData(Buffer.from("ok\n", "utf8"));
        return { exitCode: 0 };
      },
    },
  });
  expect(ok).toBe(true);
  expect(registered).toHaveLength(1);
  const tool = registered[0];
  expect(tool).toBeDefined();
  if (!tool) throw new Error("expected powershell tool");
  expect(tool.name).toBe("powershell");

  const execute = tool.execute as (
    toolCallId: string,
    params: { command: string },
  ) => Promise<unknown>;
  const sample = "@'\nHello \u4f60\u597d\n'@ | teamhub message send --file -";
  await execute("call_1", { command: sample });
  expect(executed).toEqual([
    {
      command: `${POWERSHELL_UTF8_PREFIX}\n${sample}`,
      cwd: "C:\\workspace",
    },
  ]);
});

it("synchronizes managed MCP servers dynamically and reports structured verdicts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "linger-pi-sync-mcp-"));
  try {
    const configPath = path.join(root, "linger-mcp.json");
    const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
    const mod = (await import(entry)) as {
      MCP_SYNC_COMMAND: string;
      MCP_SYNC_DIALOG: string;
      mountManagedMcp: (
        pi: Record<string, unknown>,
        configPath: string,
        mountExtension: (pi: Record<string, unknown>) => Promise<void>,
      ) => Promise<void>;
    };
    const writeConfig = (mcpServers: Record<string, unknown>) =>
      writeFile(configPath, JSON.stringify({ mcpServers }), { mode: 0o600 });
    const proxy = (port: number, name: string) => ({
      type: "http",
      url: `http://127.0.0.1:${port}/mcp/tok/${name}`,
    });
    await writeConfig({});

    type EventHandler = (event: unknown, ctx: unknown) => Promise<void> | void;
    type CommandHandler = (args: string, ctx: unknown) => Promise<void>;
    const registered = new Map<string, Record<string, unknown>>();
    const handlers = new Map<string, EventHandler[]>();
    const commands = new Map<string, { handler: CommandHandler }>();
    const notifications: string[] = [];
    let nextNotice: { message: string; type: "warning" | "error" } | undefined;

    const emit = async (event: string, payload: unknown) => {
      // Real Pi exposes ExtensionContext.ui as a getter-only property.
      const ui = {
        get notify() {
          return (_message: string, type: string) => notifications.push(type);
        },
      };
      const ctx = {
        get ui() {
          return ui;
        },
      };
      for (const handler of handlers.get(event) ?? []) {
        await handler(payload, ctx);
      }
    };

    let activeTools = ["read", "bash", "tool_search", "mcp__computer__ui_exec"];
    const fakePi = {
      on: (event: string, handler: EventHandler) => {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      },
      getAllTools: () => [
        { name: "read" },
        { name: "bash" },
        { name: "tool_search" },
        { name: "mcp__computer__ui_exec" },
      ],
      getActiveTools: () => [...activeTools],
      setActiveTools: (next: string[]) => {
        activeTools = [...next];
      },
      getMcpServers: () =>
        [...registered.entries()].map(([name, config]) => ({
          name,
          config: structuredClone(config),
          extensionPath: entry,
        })),
      registerMcpServer: (name: string, config: Record<string, unknown>) => {
        registered.set(name, structuredClone(config));
        void emit("mcp_servers_change", { servers: fakePi.getMcpServers() });
      },
      unregisterMcpServer: (name: string) => {
        if (registered.delete(name)) {
          void emit("mcp_servers_change", { servers: fakePi.getMcpServers() });
        }
      },
      registerCommand: (name: string, def: { handler: CommandHandler }) => {
        commands.set(name, def);
      },
    };

    await mod.mountManagedMcp(fakePi, configPath, async (mcpPi) => {
      (mcpPi.on as typeof fakePi.on)(
        "mcp_servers_change",
        async (_ev, rawCtx) => {
          const { ui } = rawCtx as {
            ui: { notify: (message: string, type: string) => void };
          };
          await new Promise((resolve) => setTimeout(resolve, 10));
          if (nextNotice) {
            const notice = nextNotice;
            nextNotice = undefined;
            ui.notify(notice.message, notice.type);
          }
        },
      );
    });
    expect(registered.size).toBe(0);

    const runSync = async () => {
      let verdict: { title: string; payload: unknown } | undefined;
      await commands.get(mod.MCP_SYNC_COMMAND)!.handler("", {
        ui: {
          input: async (title: string, placeholder: string) => {
            verdict = { title, payload: JSON.parse(placeholder) };
            return "ok";
          },
        },
      });
      return verdict;
    };

    const ok = { title: mod.MCP_SYNC_DIALOG, payload: { ok: true } };
    await writeConfig({
      computer: proxy(4101, "computer"),
      docs: proxy(4101, "docs"),
    });
    expect(await runSync()).toEqual(ok);
    expect([...registered.keys()].sort()).toEqual(["computer", "docs"]);
    // Syncing into a new Run resets previously loaded deferred computer tools
    // while keeping tool_search active.
    expect(activeTools).toEqual(["read", "bash", "tool_search"]);

    // Replace one server and drop the other.
    await writeConfig({ computer: proxy(4102, "computer") });
    expect(await runSync()).toEqual(ok);
    expect([...registered.keys()]).toEqual(["computer"]);
    expect(registered.get("computer")?.url).toBe(proxy(4102, "computer").url);

    // Dropping all deferred servers removes tool_search as well.
    await writeConfig({ docs: proxy(4102, "docs") });
    expect(await runSync()).toEqual(ok);
    expect(activeTools).toEqual(["read", "bash"]);

    // Re-attaching computer restores tool_search without leaking ui_exec.
    await writeConfig({ computer: proxy(4102, "computer") });
    expect(await runSync()).toEqual(ok);
    expect(activeTools).toEqual(["read", "bash", "tool_search"]);

    // Per-server connection warnings pass through without failing warm attach.
    nextNotice = {
      type: "warning",
      message: "MCP servers need attention:\n  flaky: failed",
    };
    await writeConfig({
      computer: proxy(4102, "computer"),
      flaky: proxy(4102, "flaky"),
    });
    expect(await runSync()).toEqual(ok);

    // Hard runtime errors fail the verdict so the Daemon falls back cleanly.
    nextNotice = { type: "error", message: "MCP failed to load: boom" };
    await writeConfig({
      computer: proxy(4102, "computer"),
      flaky: proxy(4102, "flaky"),
      broken: proxy(4102, "broken"),
    });
    expect(await runSync()).toEqual({
      title: mod.MCP_SYNC_DIALOG,
      payload: { ok: false, error: "MCP failed to load: boom" },
    });
    expect(notifications).toEqual(["warning", "error"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("sorts managed MCP servers and active tool names deterministically", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "linger-pi-tool-order-"));
  try {
    const file = path.join(root, "mcp.json");
    const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
    const mod = (await import(entry)) as {
      default: (pi: Record<string, unknown>) => Promise<void>;
      loadManagedMcpConfig: (configPath: string) => {
        servers: Array<{ name: string }>;
      };
      sortActiveToolNames: (names: string[]) => string[];
    };

    await writeFile(
      file,
      JSON.stringify({
        mcpServers: {
          zeta: { type: "http", url: "http://127.0.0.1:1001/zeta" },
          alpha: { type: "http", url: "http://127.0.0.1:1002/alpha" },
          mid: { type: "http", url: "http://127.0.0.1:1003/mid" },
        },
      }),
      { mode: 0o600 },
    );
    expect(mod.loadManagedMcpConfig(file).servers.map((s) => s.name)).toEqual([
      "alpha",
      "mid",
      "zeta",
    ]);

    expect(
      mod.sortActiveToolNames([
        "read",
        "mcp__zeta__b",
        "bash",
        "mcp__alpha__z",
        "edit",
        "read_mcp_resource",
        "mcp__alpha__a",
        "list_mcp_resources",
      ]),
    ).toEqual([
      "read",
      "bash",
      "edit",
      "list_mcp_resources",
      "mcp__alpha__a",
      "mcp__alpha__z",
      "mcp__zeta__b",
      "read_mcp_resource",
    ]);

    const handlers = new Map<string, () => Promise<void> | void>();
    let currentTools = ["read", "bash", "mcp__zeta__b", "mcp__alpha__a"];
    const setCalls: string[][] = [];
    const fakePi = {
      on: (event: string, handler: () => Promise<void> | void) => {
        handlers.set(event, handler);
      },
      getActiveTools: () => currentTools,
      setActiveTools: (next: string[]) => {
        setCalls.push(next);
        currentTools = next;
      },
    };
    const prevConfig = process.env.LINGER_PI_MANAGED_MCP_CONFIG;
    delete process.env.LINGER_PI_MANAGED_MCP_CONFIG;
    try {
      await mod.default(fakePi);
    } finally {
      if (prevConfig !== undefined) {
        process.env.LINGER_PI_MANAGED_MCP_CONFIG = prevConfig;
      }
    }
    const beforeStart = handlers.get("before_agent_start");
    expect(beforeStart).toBeTypeOf("function");
    await beforeStart!();
    expect(setCalls).toEqual([
      ["read", "bash", "mcp__alpha__a", "mcp__zeta__b"],
    ]);
    // Running again when already sorted does not trigger an extra rebuild.
    await beforeStart!();
    expect(setCalls).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("stages a compact self-contained computer-tools bundle with bundled Pi MCP, jiti, Playwright MCP, and QuickJS", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "linger-staged-tools-"));
  const methods: string[] = [];
  let server: Server | undefined;
  try {
    const bundler = (await import(
      new URL("../scripts/bundle-computer-tools.mjs", import.meta.url).href
    )) as {
      COMPUTER_TOOL_VERSIONS: { pi: string };
      stageComputerTools: (
        bundle: string,
        options: { target: string },
      ) => Promise<{
        assets: Array<{ path: string; size_bytes: number }>;
        packages: Array<{ name: string; version: string; path: string }>;
      }>;
      validatedComputerToolAssets: (
        bundle: string,
        target: string,
      ) => Promise<string[]>;
    };
    const stageTarget =
      process.platform === "win32" ? "win32-x64" : "linux-x64";
    const manifest = await bundler.stageComputerTools(root, {
      target: stageTarget,
    });
    const validated = await bundler.validatedComputerToolAssets(
      root,
      stageTarget,
    );
    expect(validated).toContain("cli/computer-tools/manifest.json");
    expect(manifest.assets.length).toBeLessThan(400);
    expect(manifest.packages).toEqual(
      expect.arrayContaining([
        {
          name: "@earendil-works/pi-coding-agent",
          version: bundler.COMPUTER_TOOL_VERSIONS.pi,
          path: "node_modules/@earendil-works/pi-coding-agent",
        },
        expect.objectContaining({
          name: "jiti",
          path: "node_modules/jiti",
        }),
      ]),
    );

    // Minimal loopback Streamable HTTP MCP server so the staged bundle's lazy
    // MCP runtime (runtime.lazy.js -> runtime.js -> @earendil-works/pi-mcp)
    // executes a real initialize + tools/list + tools/call + shutdown cycle.
    server = createServer((request, response) => {
      void (async () => {
        if (request.method === "GET") {
          response.writeHead(405);
          response.end();
          return;
        }
        if (request.method === "DELETE") {
          methods.push("DELETE");
          response.writeHead(204);
          response.end();
          return;
        }
        if (request.method !== "POST") {
          response.writeHead(405);
          response.end();
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id?: number | string;
          method?: string;
          params?: Record<string, unknown>;
        };
        if (message.method) methods.push(message.method);
        if (message.method === "notifications/initialized") {
          response.writeHead(202);
          response.end();
          return;
        }
        const reply = (result: Record<string, unknown>, extraHeaders = {}) => {
          response.writeHead(200, {
            "content-type": "application/json",
            ...extraHeaders,
          });
          response.end(
            JSON.stringify({ jsonrpc: "2.0", id: message.id, result }),
          );
        };
        if (message.method === "initialize") {
          reply(
            {
              protocolVersion:
                typeof message.params?.protocolVersion === "string"
                  ? message.params.protocolVersion
                  : "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "fixture-mcp", version: "1.0.0" },
            },
            { "mcp-session-id": "fixture-session-1" },
          );
          return;
        }
        if (message.method === "tools/list") {
          reply({
            tools: [
              {
                name: "echo_ping",
                description: "Echo ping fixture",
                inputSchema: {
                  type: "object",
                  properties: { text: { type: "string" } },
                  required: ["text"],
                },
              },
            ],
          });
          return;
        }
        if (message.method === "tools/call") {
          const toolArgs = (message.params?.arguments ?? {}) as Record<
            string,
            unknown
          >;
          const text = typeof toolArgs.text === "string" ? toolArgs.text : "";
          reply({
            content: [
              {
                type: "text",
                text: `pong:${text}`,
              },
            ],
          });
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: "Method not found" },
          }),
        );
      })().catch((error: unknown) => {
        if (!response.headersSent) response.writeHead(500);
        response.end(error instanceof Error ? error.message : String(error));
      });
    });
    await new Promise<void>((resolve) =>
      server!.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Fixture MCP server did not bind a TCP port");

    const toolsDir = path.join(root, "cli", "computer-tools");
    const expectedJitiDir = await realpath(
      path.join(toolsDir, "node_modules", "jiti"),
    );
    const piMcpPath = path.join(toolsDir, "extensions", "pi-mcp.mjs");
    const mcpConfigPath = path.join(root, "managed-mcp.json");
    await writeFile(
      mcpConfigPath,
      JSON.stringify({
        mcpServers: {
          computer: {
            type: "http",
            url: `http://127.0.0.1:${address.port}/mcp/fixture`,
          },
        },
      }),
      { mode: 0o600 },
    );

    // Run outside the repository with no inherited repo NODE_PATH so any
    // missing bundled dependency fails immediately.
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.NODE_PATH;

    const piResult = await run(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import assert from "node:assert/strict";
      import { realpathSync } from "node:fs";
      import { createRequire } from "node:module";
      import path from "node:path";

      const req = createRequire(import.meta.url);
      const jitiEntry = req.resolve("jiti");
      assert.ok(
        realpathSync(jitiEntry).startsWith(${JSON.stringify(expectedJitiDir)} + path.sep),
        "jiti must resolve from staged computer-tools",
      );
      const { createJiti } = req("jiti");
      const jiti = createJiti(import.meta.url, {
        moduleCache: false,
        fsCache: false,
      });
      // Load extensions/pi-mcp.mjs through staged jiti, matching Pi's loader.
      const piMcp = await jiti.import(${JSON.stringify(piMcpPath)});
      assert.equal(process.env.NODE_PATH, undefined, "pi-mcp restores NODE_PATH");
      assert.equal(typeof piMcp.default, "function");

      const loaded = piMcp.loadManagedMcpConfig(${JSON.stringify(mcpConfigPath)});
      assert.equal(loaded.servers.length, 1);
      assert.equal(loaded.servers[0].name, "computer");

      const registered = new Map();
      const handlers = new Map();
      const commands = new Map();
      const tools = new Map();
      let activeTools = [];
      const renderers = [];
      const notices = [];
      const fakePi = {
        on: (event, handler) => {
          handlers.set(event, [...(handlers.get(event) ?? []), handler]);
        },
        getMcpServers: () =>
          [...registered.entries()].map(([name, config]) => ({
            name,
            config: structuredClone(config),
            extensionPath: ${JSON.stringify(piMcpPath)},
          })),
        registerMcpServer: (name, config) => {
          registered.set(name, structuredClone(config));
        },
        unregisterMcpServer: (name) => {
          registered.delete(name);
        },
        registerCommand: (name, def) => {
          commands.set(name, def);
        },
        registerTool: (def) => {
          tools.set(def.name, def);
          if (def.defaultActive !== false && def.exposure !== "deferred" && def.exposure !== "hidden") {
            if (!activeTools.includes(def.name)) activeTools.push(def.name);
          } else {
            activeTools = activeTools.filter((n) => n !== def.name);
          }
        },
        registerToolRenderer: (renderer) => {
          renderers.push(renderer);
        },
        getAllTools: () => [...tools.values()],
        getActiveTools: () => [...activeTools],
        setActiveTools: (next) => {
          activeTools = [...next];
        },
        events: { emit: () => {}, on: () => () => {} },
      };

      await piMcp.default(fakePi);
      assert.ok(commands.has("mcp"), "real createMcpExtension registers /mcp command");
      assert.ok(commands.has(piMcp.MCP_SYNC_COMMAND), "registers managed sync command");
      assert.ok(tools.has("tool_search"), "real createToolSearchExtension registers tool_search");
      assert.ok(renderers.length > 0, "registers MCP tool renderers");
      assert.deepEqual([...registered.keys()], ["computer"]);

      const ctx = {
        cwd: ${JSON.stringify(root)},
        isProjectTrusted: () => true,
        modelRegistry: { getApiKeyForProvider: async () => undefined },
        ui: {
          notify: (message, type) => {
            notices.push({ message: String(message), type });
          },
          input: async () => JSON.stringify({ allow: true }),
        },
      };
      for (const start of handlers.get("session_start") ?? []) {
        await start({}, ctx);
      }
      const promptOpts = { sections: {} };
      for (const before of handlers.get("before_agent_start") ?? []) {
        await before({ systemPromptOptions: promptOpts }, ctx);
      }
      assert.ok(activeTools.includes("tool_search"), "tool_search is active for deferred computer server");
      assert.ok(!activeTools.includes("mcp__computer__echo_ping"), "deferred computer tool is not active before tool_search");
      assert.match(promptOpts.sections.mcp_servers ?? "", /computer \\(tool_search\\)/);

      // Calling tool_search triggers createMcpExtension's tool_call hook to
      // wait for the deferred server's initialize + tools/list, then loads it.
      for (const onCall of handlers.get("tool_call") ?? []) {
        await onCall({ toolName: "tool_search", input: { query: "echo_ping" } }, ctx);
      }
      const searchResult = await tools.get("tool_search").execute("call_search", { query: "echo_ping" });
      assert.match(searchResult.content?.[0]?.text ?? "", /mcp__computer__echo_ping/);
      assert.ok(activeTools.includes("mcp__computer__echo_ping"), "tool_search activates deferred computer tool");

      const tool = tools.get("mcp__computer__echo_ping");
      assert.ok(tool, "registered MCP tool from loopback server");
      const result = await tool.execute("call_1", { text: "hello-bundle" });
      assert.equal(result.content?.[0]?.text, "pong:hello-bundle");

      for (const shutdown of handlers.get("session_shutdown") ?? []) {
        await shutdown({}, ctx);
      }
      assert.deepEqual(
        notices.filter((entry) => entry.type === "error"),
        [],
        "no MCP error notifications",
      );
      console.log("staged bundled pi-mcp end-to-end passed");
    `,
      ],
      {
        cwd: root,
        env: {
          ...cleanEnv,
          NODE_PATH: path.join(toolsDir, "node_modules"),
          LINGER_PI_INHERITED_NODE_PATH: "",
          LINGER_PI_MANAGED_MCP_CONFIG: mcpConfigPath,
        },
        timeout: 20_000,
      },
    );
    expect(piResult.stdout).toContain(
      "staged bundled pi-mcp end-to-end passed",
    );
    expect(methods).toEqual(
      expect.arrayContaining([
        "initialize",
        "notifications/initialized",
        "tools/list",
        "tools/call",
        "DELETE",
      ]),
    );

    const playwrightResult = await run(
      process.execPath,
      [path.join(toolsDir, "node_modules/@playwright/mcp/cli.js"), "--help"],
      { cwd: root, env: cleanEnv, timeout: 20_000 },
    );
    expect(playwrightResult.stdout).toContain("--browser");

    const quickjsResult = await run(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `
      import { readFile } from "node:fs/promises";
      import { QuickJS } from "quickjs-wasi";
      const wasm = await readFile("node_modules/quickjs-wasi/quickjs.wasm");
      using vm = await QuickJS.create({ wasm });
      using value = vm.evalCode("6 * 7");
      console.log(value.toNumber());
    `,
      ],
      { cwd: toolsDir, env: cleanEnv, timeout: 20_000 },
    );
    expect(quickjsResult.stdout.trim()).toBe("42");

    if (process.platform !== "win32") {
      // Desktop packaged layout: invoke staged bin/pi through an external
      // symlink matching <home>/runtime/bundled-pi/bin/pi -> .../cli/computer-tools/bin/pi.
      const runtimeBinDir = path.join(root, "runtime", "bin");
      await mkdir(runtimeBinDir, { recursive: true });
      await symlink(process.execPath, path.join(runtimeBinDir, "node"));
      const externalLink = path.join(
        root,
        "external-home",
        "runtime",
        "bundled-pi",
        "bin",
        "pi",
      );
      await mkdir(path.dirname(externalLink), { recursive: true });
      await symlink(path.join(toolsDir, "bin", "pi"), externalLink);
      const desktopVersion = await run(externalLink, ["--version"], {
        cwd: root,
        env: cleanEnv,
        timeout: 20_000,
      });
      expect(desktopVersion.stdout).toContain(
        bundler.COMPUTER_TOOL_VERSIONS.pi,
      );

      // Standalone Local Computer symlink layout:
      // lib-1.0.0/cli/computer-tools -> ../../deps-sha/computer-tools
      // lib-1.0.0/runtime -> ../deps-sha/runtime
      const standaloneRoot = path.join(root, "standalone");
      const depsDir = path.join(standaloneRoot, "deps-abc");
      await mkdir(path.join(depsDir, "runtime", "bin"), { recursive: true });
      await rename(toolsDir, path.join(depsDir, "computer-tools"));
      await symlink(
        process.execPath,
        path.join(depsDir, "runtime", "bin", "node"),
      );
      const standaloneCliDir = path.join(standaloneRoot, "lib-1.0.0", "cli");
      await mkdir(standaloneCliDir, { recursive: true });
      await symlink(
        path.join("..", "..", "deps-abc", "computer-tools"),
        path.join(standaloneCliDir, "computer-tools"),
      );
      await symlink(
        path.join("..", "deps-abc", "runtime"),
        path.join(standaloneRoot, "lib-1.0.0", "runtime"),
      );
      const standaloneDirect = await run(
        path.join(standaloneCliDir, "computer-tools", "bin", "pi"),
        ["--version"],
        { cwd: standaloneRoot, env: cleanEnv, timeout: 20_000 },
      );
      expect(standaloneDirect.stdout).toContain(
        bundler.COMPUTER_TOOL_VERSIONS.pi,
      );

      const standaloneLink = path.join(
        standaloneRoot,
        "home",
        "runtime",
        "bundled-pi",
        "bin",
        "pi",
      );
      await mkdir(path.dirname(standaloneLink), { recursive: true });
      await symlink(
        path.join(standaloneCliDir, "computer-tools", "bin", "pi"),
        standaloneLink,
      );
      const standaloneViaLink = await run(standaloneLink, ["--version"], {
        cwd: standaloneRoot,
        env: cleanEnv,
        timeout: 20_000,
      });
      expect(standaloneViaLink.stdout).toContain(
        bundler.COMPUTER_TOOL_VERSIONS.pi,
      );
    }
  } finally {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

it("enables pipefail for each managed Pi bash call only after review allows it", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  interface ToolCallEvent {
    toolName: string;
    input?: { command?: unknown };
  }
  interface ToolCallContext {
    ui: { input: (title: string, placeholder: string) => Promise<unknown> };
  }
  type ToolCallHandler = (
    event: ToolCallEvent,
    ctx: ToolCallContext,
  ) => Promise<unknown>;
  const mod = (await import(entry)) as {
    PIPEFAIL_PREFIX: string;
    enablePipefail: (event: ToolCallEvent) => void;
    default: (pi: {
      on: (event: string, handler: ToolCallHandler) => void;
    }) => Promise<void>;
  };

  const bash = { toolName: "bash", input: { command: "false | head -1" } };
  mod.enablePipefail(bash);
  expect(bash.input.command).toBe(`${mod.PIPEFAIL_PREFIX}false | head -1`);
  mod.enablePipefail(bash);
  expect(bash.input.command).toBe(`${mod.PIPEFAIL_PREFIX}false | head -1`);

  const read = { toolName: "read", input: { command: "false | head -1" } };
  mod.enablePipefail(read);
  expect(read.input.command).toBe("false | head -1");

  const powershell = {
    toolName: "powershell",
    input: { command: "Get-Date | Out-String" },
  };
  mod.enablePipefail(powershell);
  expect(powershell.input.command).toBe("Get-Date | Out-String");

  const malformed = { toolName: "bash", input: { command: 42 } };
  mod.enablePipefail(malformed);
  expect(malformed.input.command).toBe(42);

  let toolCall: ToolCallHandler | undefined;
  await mod.default({
    on: (event, handler) => {
      if (event === "tool_call") toolCall = handler;
    },
  });

  const allowedReviewed: Array<unknown> = [];
  const hooked = { toolName: "bash", input: { command: "false | head -1" } };
  const allowedResult = await toolCall!(hooked, {
    ui: {
      input: async (_title, placeholder) => {
        allowedReviewed.push(JSON.parse(placeholder));
        return JSON.stringify({ allow: true });
      },
    },
  });
  expect(allowedReviewed).toEqual([
    { toolName: "bash", input: { command: "false | head -1" } },
  ]);
  expect(allowedResult).toBeUndefined();
  expect(hooked.input.command).toBe(`${mod.PIPEFAIL_PREFIX}false | head -1`);

  const deniedReviewed: Array<unknown> = [];
  const denied = { toolName: "bash", input: { command: "git push" } };
  const deniedResult = await toolCall!(denied, {
    ui: {
      input: async (_title, placeholder) => {
        deniedReviewed.push(JSON.parse(placeholder));
        return JSON.stringify({ allow: false, message: "denied" });
      },
    },
  });
  expect(deniedReviewed).toEqual([
    { toolName: "bash", input: { command: "git push" } },
  ]);
  expect(deniedResult).toEqual({ block: true, reason: "denied" });
  expect(denied.input.command).toBe("git push");
});

it.skipIf(process.platform === "win32")(
  "runs the shell text check before enabling pipefail and leaves refused commands unchanged",
  async () => {
    const root = await mkdtemp(
      path.join(tmpdir(), "linger-pi-pipefail-shell-text-"),
    );
    try {
      const hook = path.join(root, "daemon.mjs");
      const recorded = path.join(root, "command");
      const original = 'teamhub message send --content "Quote: $180"';
      await writeFile(
        hook,
        `#!${process.execPath}
import { writeFileSync } from "node:fs";
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const { tool_input } = JSON.parse(input);
  writeFileSync(${JSON.stringify(recorded)}, String(tool_input.command ?? ""));
  if (process.argv[2] !== "shell-text-hook" || tool_input.command !== ${JSON.stringify(original)}) process.exit(0);
  process.stderr.write("Not run: use a quoted heredoc\\n");
  process.exit(2);
});
`,
        { mode: 0o700 },
      );
      const result = await run(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
      import assert from "node:assert/strict";
      import managedExtension from ${JSON.stringify(new URL("../tools/pi-mcp.mjs", import.meta.url).href)};
      let toolCall;
      await managedExtension({
        on: (event, handler) => {
          if (event === "tool_call") toolCall = handler;
        },
      });
      let uiCalls = 0;
      const event = { toolName: "bash", input: { command: ${JSON.stringify(original)} } };
      const blocked = await toolCall(event, {
        ui: {
          input: async () => {
            uiCalls += 1;
            return JSON.stringify({ allow: true });
          },
        },
      });
      assert.deepEqual(blocked, { block: true, reason: "Not run: use a quoted heredoc" });
      assert.equal(uiCalls, 0);
      assert.equal(event.input.command, ${JSON.stringify(original)});
      console.log("refused shell text stayed unprefixed");
    `,
        ],
        {
          timeout: 20_000,
          env: {
            ...process.env,
            LINGER_PI_SHELL_TEXT_HOOK: hook,
          },
        },
      );
      expect(result.stdout).toContain("refused shell text stayed unprefixed");
      expect(await readFile(recorded, "utf8")).toBe(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it.skipIf(process.platform === "win32")(
  "enforces pipefail in bash while staying compatible with sh and opt-out",
  async () => {
    const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
    const { PIPEFAIL_PREFIX } = (await import(entry)) as {
      PIPEFAIL_PREFIX: string;
    };
    const shellOptions = {
      timeout: 20_000,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    };

    let bashFailureCode: unknown;
    try {
      await run(
        "/bin/bash",
        ["--norc", "--noprofile", "-c", `${PIPEFAIL_PREFIX}false | head -1`],
        shellOptions,
      );
    } catch (error) {
      bashFailureCode = (error as { code?: unknown }).code;
    }
    expect(typeof bashFailureCode).toBe("number");
    expect(bashFailureCode).not.toBe(0);

    await expect(
      run(
        "/bin/bash",
        [
          "--norc",
          "--noprofile",
          "-c",
          `${PIPEFAIL_PREFIX}set +o pipefail\nfalse | head -1`,
        ],
        shellOptions,
      ),
    ).resolves.toMatchObject({ stdout: "", stderr: "" });

    await expect(
      run(
        "/bin/bash",
        ["--norc", "--noprofile", "-c", `${PIPEFAIL_PREFIX}true`],
        shellOptions,
      ),
    ).resolves.toMatchObject({ stdout: "", stderr: "" });

    await expect(
      run("/bin/sh", ["-c", `${PIPEFAIL_PREFIX}true`], shellOptions),
    ).resolves.toMatchObject({ stdout: "", stderr: "" });

    await expect(
      run(
        "/bin/sh",
        ["-n", "-c", `${PIPEFAIL_PREFIX}false | head -1`],
        shellOptions,
      ),
    ).resolves.toMatchObject({ stdout: "", stderr: "" });
  },
  30_000,
);

it("detects Windows PowerShell 5.1 only on win32 and fails open on errors", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const { isWindowsPowerShell51 } = (await import(entry)) as {
    isWindowsPowerShell51: (options?: {
      platform?: string;
      resolveShell?: () => { shell: string; args: string[] };
    }) => boolean;
  };

  expect(
    isWindowsPowerShell51({
      platform: "win32",
      resolveShell: () => ({
        shell: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        args: [],
      }),
    }),
  ).toBe(true);
  expect(
    isWindowsPowerShell51({
      platform: "win32",
      resolveShell: () => ({
        shell: "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
        args: [],
      }),
    }),
  ).toBe(false);
  expect(
    isWindowsPowerShell51({
      platform: "darwin",
      resolveShell: () => ({ shell: "powershell.exe", args: [] }),
    }),
  ).toBe(false);
  expect(
    isWindowsPowerShell51({
      platform: "linux",
      resolveShell: () => ({ shell: "powershell.exe", args: [] }),
    }),
  ).toBe(false);
  expect(
    isWindowsPowerShell51({
      platform: "win32",
      resolveShell: () => {
        throw new Error("no powershell");
      },
    }),
  ).toBe(false);
});

it.skipIf(process.platform === "win32")(
  "routes powershell shell-text checks to shell-text-hook with lazy PS 5.1 fast-paths",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "linger-pi-ps-hook-"));
    try {
      const hook = path.join(root, "daemon");
      const logFile = path.join(root, "calls.jsonl");
      await writeFile(
        hook,
        `#!${process.execPath}
const fs = require("node:fs");
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const payload = JSON.parse(input);
  fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ argv: process.argv.slice(2), payload }) + "\\n");
  if (payload.tool_input.command.includes("<<")) {
    process.stderr.write("Not run: PowerShell does not support POSIX heredocs\\n");
    process.exit(2);
  }
  if (payload.powershell_51 && payload.tool_input.command.includes("'[{")) {
    process.stderr.write("Not run: Windows PowerShell 5.1 strips embedded double quotes\\n");
    process.exit(2);
  }
  process.exit(0);
});
`,
        { mode: 0o700 },
      );

      const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
      const { refuseRewrittenShellText } = (await import(entry)) as {
        refuseRewrittenShellText: (
          event: { toolName: string; input?: { command?: string } },
          hook?: string,
          options?: { isPowerShell51?: () => boolean },
        ) => Promise<{ block: boolean; reason: string } | undefined>;
      };

      const ps = (command: string) => ({
        toolName: "powershell",
        input: { command },
      });
      let ps51Calls = 0;
      const isPs51True = () => {
        ps51Calls += 1;
        return true;
      };
      let ps7Calls = 0;
      const isPs51False = () => {
        ps7Calls += 1;
        return false;
      };

      // Fast-path skips both hook and isPowerShell51 when command has no
      // teamhub or no double quotes / heredoc operator.
      expect(
        await refuseRewrittenShellText(
          ps(`node -e 'console.log("hi")'`),
          hook,
          {
            isPowerShell51: isPs51True,
          },
        ),
      ).toBeUndefined();
      expect(
        await refuseRewrittenShellText(
          ps("teamhub message ask-user --title Pick --questions-file q.json"),
          hook,
          { isPowerShell51: isPs51True },
        ),
      ).toBeUndefined();
      expect(ps51Calls).toBe(0);

      // PowerShell 7 with double quotes and no << skips spawning the hook.
      expect(
        await refuseRewrittenShellText(
          ps(
            `teamhub message ask-user --title "Pick" --questions '[{"question":"Where?"}]'`,
          ),
          hook,
          { isPowerShell51: isPs51False },
        ),
      ).toBeUndefined();
      expect(ps7Calls).toBe(1);

      // PowerShell 5.1 with double quotes invokes shell-text-hook and blocks on exit 2.
      const ps51Cmd = `teamhub message ask-user --title "Pick" --questions '[{"question":"Where?"}]'`;
      expect(
        await refuseRewrittenShellText(ps(ps51Cmd), hook, {
          isPowerShell51: isPs51True,
        }),
      ).toEqual({
        block: true,
        reason: "Not run: Windows PowerShell 5.1 strips embedded double quotes",
      });
      expect(ps51Calls).toBe(1);

      // PowerShell 5.1 command allowed by hook (exit 0) passes through.
      expect(
        await refuseRewrittenShellText(
          ps('teamhub message send --content "Done."'),
          hook,
          { isPowerShell51: isPs51True },
        ),
      ).toBeUndefined();

      // PowerShell 7 with POSIX heredoc invokes shell-text-hook with powershell_51: false.
      const heredocCmd = "teamhub message send --file - <<'EOF'\nHello\nEOF";
      expect(
        await refuseRewrittenShellText(ps(heredocCmd), hook, {
          isPowerShell51: isPs51False,
        }),
      ).toEqual({
        block: true,
        reason: "Not run: PowerShell does not support POSIX heredocs",
      });

      // Missing or unset hook fails open.
      expect(
        await refuseRewrittenShellText(
          ps(ps51Cmd),
          path.join(root, "missing"),
          {
            isPowerShell51: isPs51True,
          },
        ),
      ).toBeUndefined();
      expect(
        await refuseRewrittenShellText(ps(ps51Cmd), "", {
          isPowerShell51: isPs51True,
        }),
      ).toBeUndefined();

      const recorded = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(recorded).toEqual([
        {
          argv: ["shell-text-hook"],
          payload: {
            tool_name: "powershell",
            powershell_51: true,
            tool_input: { command: ps51Cmd },
          },
        },
        {
          argv: ["shell-text-hook"],
          payload: {
            tool_name: "powershell",
            powershell_51: true,
            tool_input: { command: 'teamhub message send --content "Done."' },
          },
        },
        {
          argv: ["shell-text-hook"],
          payload: {
            tool_name: "powershell",
            powershell_51: false,
            tool_input: { command: heredocCmd },
          },
        },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);

it("warns at 3 consecutive failures, blocks at 5, preserves structuredContent, exempts --help, and resets cleanly", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const { createFailureLoopTracker, PIPEFAIL_PREFIX, shellFailureSignature } =
    (await import(entry)) as {
      PIPEFAIL_PREFIX: string;
      shellFailureSignature: (
        toolName: string,
        command: string,
      ) => string | undefined;
      createFailureLoopTracker: () => {
        reset: () => void;
        beforeToolCall: (
          event: Record<string, unknown>,
        ) => { block: boolean; reason: string } | undefined;
        onToolResult: (event: Record<string, unknown>) =>
          | {
              content?: Array<{ type: string; text: string }>;
              structuredContent?: unknown;
            }
          | undefined;
      };
    };

  expect(
    shellFailureSignature(
      "powershell",
      `@'\n[{"a":"b"}]\n'@ | teamhub.exe message ask-user --title "Pick" --questions-file -`,
    ),
  ).toBe("teamhub message ask-user");
  expect(
    shellFailureSignature(
      "powershell",
      `$q = '[{"a":"b"}]'; & teamhub.cmd message ask-user --title "Pick" --questions $q`,
    ),
  ).toBe("teamhub message ask-user");
  expect(
    shellFailureSignature(
      "powershell",
      `& "C:\\bin\\teamhub.exe" message ask-user --title "Pick"`,
    ),
  ).toBe("teamhub message ask-user");
  expect(
    shellFailureSignature(
      "powershell",
      `&"C:\\bin\\teamhub.exe" message ask-user --title "Pick"`,
    ),
  ).toBe("teamhub message ask-user");
  expect(
    shellFailureSignature("powershell", "./teamhub message send --content hi"),
  ).toBe("teamhub message send");
  expect(
    shellFailureSignature("powershell", "teamhub message ask-user `\n  --help"),
  ).toBeUndefined();
  expect(
    shellFailureSignature("powershell", `$body = "teamhub" + ' says "hello"'`),
  ).toBe(`powershell:$body = "teamhub" + ' says "hello"'`);
  expect(shellFailureSignature("powershell", "& teamhub @args")).toBe(
    "teamhub",
  );
  expect(
    shellFailureSignature(
      "bash",
      "teamhub docs update doc-1 --command str_replace --pattern a --content b",
    ),
  ).toBe("teamhub docs update");
  expect(shellFailureSignature("bash", 'teamhub message search "budget"')).toBe(
    "teamhub message search",
  );
  expect(shellFailureSignature("bash", "teamhub message search budget")).toBe(
    "teamhub message search",
  );
  expect(
    shellFailureSignature(
      "bash",
      "teamhub docs comment reply thr_1 --content hi",
    ),
  ).toBe("teamhub docs comment");
  expect(
    shellFailureSignature(
      "bash",
      "teamhub image-gen --provider fal --model fal-ai/flux/dev --prompt fox",
    ),
  ).toBe("teamhub image-gen");
  expect(
    shellFailureSignature(
      "bash",
      "cat <<'EOF' | teamhub message send --file -\nteamhub docs create --title \"fake\"\nEOF",
    ),
  ).toBe("teamhub message send");
  expect(
    shellFailureSignature(
      "bash",
      `${PIPEFAIL_PREFIX}teamhub message ask-user --title "Pick"`,
    ),
  ).toBe("teamhub message ask-user");
  expect(
    shellFailureSignature("powershell", "teamhub message ask-user --help"),
  ).toBeUndefined();
  expect(
    shellFailureSignature("bash", "teamhub message ask-user -h"),
  ).toBeUndefined();
  expect(
    shellFailureSignature("bash", "teamhub message ask-user --schema --json"),
  ).toBeUndefined();
  expect(
    shellFailureSignature("bash", 'teamhub message send --content "--help"'),
  ).toBe("teamhub message send");
  expect(
    shellFailureSignature(
      "bash",
      'teamhub message send --content "see --help here"',
    ),
  ).toBe("teamhub message send");
  expect(
    shellFailureSignature(
      "powershell",
      "teamhub message send --content 'it''s --help and -h here'",
    ),
  ).toBe("teamhub message send");
  expect(
    shellFailureSignature("bash", 'teamhub message send --content "hi" --help'),
  ).toBeUndefined();
  expect(
    shellFailureSignature(
      "bash",
      'df -h; teamhub message ask-user --title "Pick" --questions-file q.json',
    ),
  ).toBe("teamhub message ask-user");
  expect(
    shellFailureSignature(
      "powershell",
      'teamhub apps list; teamhub message ask-user --title "Pick" --questions-file q.json',
    ),
  ).toBe("teamhub message ask-user");
  expect(
    shellFailureSignature(
      "powershell",
      "teamhub apps list; teamhub message ask-user --help",
    ),
  ).toBeUndefined();
  expect(shellFailureSignature("bash", "df -h")).toBe("bash:df -h");
  expect(shellFailureSignature("bash", "git status --help")).toBeUndefined();
  expect(shellFailureSignature("bash", 'echo "--help"')).toBe(
    'bash:echo "--help"',
  );
  expect(shellFailureSignature("bash", 'echo "see --help here"')).toBe(
    'bash:echo "see --help here"',
  );
  expect(shellFailureSignature("bash", "pnpm   test\n")).toBe("bash:pnpm test");
  expect(shellFailureSignature("read", "teamhub message send")).toBeUndefined();

  const tracker = createFailureLoopTracker();
  const variants = [
    `teamhub message ask-user --title "Pick" --questions '[{"a":"b"}]'`,
    `$q = '[{"a":"b"}]'; teamhub message ask-user --title "Pick" --questions $q`,
    `teamhub.exe message ask-user --title "Pick" --questions-file missing.json`,
    `@'\n[]\n'@ | teamhub message ask-user --title "Pick" --questions-file -`,
    `& teamhub.cmd message ask-user --title "Pick" --questions-file broken.json`,
  ];

  for (let i = 0; i < variants.length; i += 1) {
    const call = {
      toolCallId: `call_${i}`,
      toolName: "powershell",
      input: { command: variants[i] },
    };
    expect(tracker.beforeToolCall(call)).toBeUndefined();
    const structuredContent = { exitCode: 2 };
    const result = tracker.onToolResult({
      ...call,
      isError: true,
      content: [{ type: "text", text: "invalid_input" }],
      structuredContent,
    });
    if (i === 2) {
      expect(result).toEqual({
        content: [
          { type: "text", text: "invalid_input" },
          {
            type: "text",
            text: expect.stringContaining(
              "[Linger loop guard] teamhub message ask-user has failed 3 times in a row.",
            ),
          },
        ],
        structuredContent,
      });
    } else {
      expect(result).toBeUndefined();
    }
  }

  // 6th call (after 5 consecutive failures) is blocked.
  expect(
    tracker.beforeToolCall({
      toolCallId: "call_blocked",
      toolName: "powershell",
      input: { command: "teamhub message ask-user --title 'Again'" },
    }),
  ).toEqual({
    block: true,
    reason: expect.stringContaining(
      "Blocked after 5 consecutive failures of teamhub message ask-user.",
    ),
  });

  // --help is never blocked and succeeding resets the streak.
  const helpCall = {
    toolCallId: "call_help",
    toolName: "powershell",
    input: { command: "teamhub message ask-user --help" },
  };
  expect(tracker.beforeToolCall(helpCall)).toBeUndefined();
  expect(
    tracker.onToolResult({
      ...helpCall,
      isError: false,
      content: [{ type: "text", text: "Usage..." }],
    }),
  ).toBeUndefined();
  expect(
    tracker.beforeToolCall({
      toolCallId: "call_after_help",
      toolName: "powershell",
      input: { command: "teamhub message ask-user --title 'After help'" },
    }),
  ).toBeUndefined();

  // Succeeding with another tool (such as write) also resets a streak, and
  // non-teamhub guidance omits "--help" suggestions.
  for (let i = 0; i < 5; i += 1) {
    const call = {
      toolCallId: `bash_${i}`,
      toolName: "bash",
      input: { command: `${PIPEFAIL_PREFIX}npm test` },
    };
    const res = tracker.onToolResult({ ...call, isError: true, content: [] });
    if (i === 2) {
      expect(res?.content?.[0]?.text).toContain(
        "bash:npm test has failed 3 times in a row. Do not keep retrying the same failing command",
      );
      expect(res?.content?.[0]?.text).not.toContain("--help");
    }
  }
  const bashBlocked = tracker.beforeToolCall({
    toolCallId: "bash_blocked",
    toolName: "bash",
    input: { command: "npm test" },
  });
  expect(bashBlocked).toMatchObject({
    block: true,
    reason: expect.stringContaining(
      "Blocked after 5 consecutive failures of bash:npm test.",
    ),
  });
  expect(bashBlocked?.reason).not.toContain("--help");
  // Distinct non-teamhub command is not blocked.
  expect(
    tracker.beforeToolCall({
      toolCallId: "bash_other",
      toolName: "bash",
      input: { command: "npm run lint" },
    }),
  ).toBeUndefined();

  tracker.onToolResult({
    toolCallId: "write_1",
    toolName: "write",
    isError: false,
    content: [],
  });
  expect(
    tracker.beforeToolCall({
      toolCallId: "bash_after_write",
      toolName: "bash",
      input: { command: "npm test" },
    }),
  ).toBeUndefined();

  // reset() clears streak across Runs in a resident Pi process.
  for (let i = 0; i < 5; i += 1) {
    const call = {
      toolCallId: `res_${i}`,
      toolName: "bash",
      input: { command: "npm test" },
    };
    tracker.onToolResult({ ...call, isError: true, content: [] });
  }
  expect(
    tracker.beforeToolCall({
      toolCallId: "res_blocked",
      toolName: "bash",
      input: { command: "npm test" },
    }),
  ).toMatchObject({ block: true });
  tracker.reset();
  expect(
    tracker.beforeToolCall({
      toolCallId: "res_after_reset",
      toolName: "bash",
      input: { command: "npm test" },
    }),
  ).toBeUndefined();

  // Managed computer MCP tools:
  // 1) Guard errors (UI_NO_ACTION / UI_LOOP_GUARD) in Pi's nested
  //    convertMcpResult shape block after 2 errors; neither ui_reset nor pure
  //    ui.help() clears the guard streak, while pure ui.help() stays reachable.
  for (let i = 0; i < 2; i += 1) {
    const call = {
      toolCallId: `ui_guard_${i}`,
      toolName: "mcp__computer__ui_exec",
      input: { code: `console.log("noop ${i}")` },
    };
    expect(tracker.beforeToolCall(call)).toBeUndefined();
    tracker.onToolResult({
      ...call,
      isError: true,
      content: [{ type: "text", text: "UI_NO_ACTION" }],
      structuredContent: {
        isError: true,
        content: [{ type: "text", text: "UI_NO_ACTION" }],
        structuredContent: {
          error_code: i === 0 ? "UI_NO_ACTION" : "UI_LOOP_GUARD",
        },
      },
    });
  }
  // ui_reset succeeding must NOT clear the ui_exec streak.
  tracker.onToolResult({
    toolCallId: "ui_reset_bypass",
    toolName: "mcp__computer__ui_reset",
    isError: false,
    content: [{ type: "text", text: '{"reset":true}' }],
  });
  expect(
    tracker.beforeToolCall({
      toolCallId: "ui_guard_blocked",
      toolName: "mcp__computer__ui_exec",
      input: { code: 'console.log("noop 3")' },
    }),
  ).toEqual({
    block: true,
    reason: expect.stringContaining(
      "Blocked after 2 consecutive guard failures of mcp__computer__ui_exec.",
    ),
  });
  // Pure ui.help() stays reachable even when blocked, and succeeding does NOT
  // clear the guard lockout for a subsequent non-help script.
  const helpUiCall = {
    toolCallId: "ui_help_ok",
    toolName: "mcp__computer__ui_exec",
    input: { code: "return await ui.help('guide');" },
  };
  expect(tracker.beforeToolCall(helpUiCall)).toBeUndefined();
  tracker.onToolResult({
    ...helpUiCall,
    isError: false,
    content: [{ type: "text", text: '{"topic":"guide"}' }],
  });
  expect(
    tracker.beforeToolCall({
      toolCallId: "ui_guard_still_blocked_after_help",
      toolName: "mcp__computer__ui_exec",
      input: { code: 'console.log("noop 4")' },
    }),
  ).toEqual({
    block: true,
    reason: expect.stringContaining(
      "Blocked after 2 consecutive guard failures of mcp__computer__ui_exec.",
    ),
  });
  tracker.reset();

  // 2) Distinct transient ui_exec failures do not falsely block after 3 calls,
  //    but identical failing scripts warn at 2 and block after 3, and 6
  //    consecutive errors across any scripts hit the safety cap.
  for (let i = 0; i < 3; i += 1) {
    const call = {
      toolCallId: `ui_distinct_${i}`,
      toolName: "mcp__computer__ui_exec",
      input: { code: `await step(${i})` },
    };
    expect(tracker.beforeToolCall(call)).toBeUndefined();
    tracker.onToolResult({
      ...call,
      isError: true,
      content: [{ type: "text", text: "transient" }],
    });
  }
  expect(
    tracker.beforeToolCall({
      toolCallId: "ui_distinct_4_allowed",
      toolName: "mcp__computer__ui_exec",
      input: { code: "await step(3)" },
    }),
  ).toBeUndefined();
  for (let i = 3; i < 6; i += 1) {
    const call = {
      toolCallId: `ui_distinct_${i}`,
      toolName: "mcp__computer__ui_exec",
      input: { code: `await step(${i})` },
    };
    const res = tracker.onToolResult({
      ...call,
      isError: true,
      content: [{ type: "text", text: "still failing" }],
    });
    if (i === 3) {
      expect(res?.content?.[1]?.text).toContain("failed 4 times in a row");
    }
  }
  expect(
    tracker.beforeToolCall({
      toolCallId: "ui_total_cap_blocked",
      toolName: "mcp__computer__ui_exec",
      input: { code: "await step(6)" },
    }),
  ).toEqual({
    block: true,
    reason: expect.stringContaining(
      "Blocked after 6 consecutive mcp__computer__ui_exec errors.",
    ),
  });
  tracker.reset();

  for (let i = 0; i < 3; i += 1) {
    const call = {
      toolCallId: `ui_same_${i}`,
      toolName: "mcp__computer__ui_exec",
      input: { code: "await broken()" },
    };
    expect(tracker.beforeToolCall(call)).toBeUndefined();
    const structuredContent = { error_code: "COMPUTER_STALE_SNAPSHOT" };
    const res = tracker.onToolResult({
      ...call,
      isError: true,
      content: [{ type: "text", text: "same err" }],
      structuredContent,
    });
    if (i === 1) {
      expect(res).toEqual({
        content: [
          { type: "text", text: "same err" },
          {
            type: "text",
            text: expect.stringContaining(
              "mcp__computer__ui_exec failed 2 times in a row with the same script.",
            ),
          },
        ],
        structuredContent,
      });
    } else {
      expect(res).toBeUndefined();
    }
  }
  expect(
    tracker.beforeToolCall({
      toolCallId: "ui_same_blocked",
      toolName: "mcp__computer__ui_exec",
      input: { code: "await broken()" },
    }),
  ).toEqual({
    block: true,
    reason: expect.stringContaining(
      "Blocked after 3 consecutive failures of the same mcp__computer__ui_exec script.",
    ),
  });
  tracker.reset();
  expect(
    tracker.beforeToolCall({
      toolCallId: "ui_after_reset",
      toolName: "mcp__computer__ui_exec",
      input: { code: "await fresh()" },
    }),
  ).toBeUndefined();
});

it("wires loop guard reset on before_agent_start and blocks before review in managedExtension", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const mod = (await import(entry)) as {
    default: (pi: Record<string, unknown>) => Promise<void>;
  };

  type Handler = (
    event: Record<string, unknown>,
    ctx?: Record<string, unknown>,
  ) => unknown;
  const handlers = new Map<string, Handler[]>();
  const fakePi = {
    on: (event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  };
  const prevConfig = process.env.LINGER_PI_MANAGED_MCP_CONFIG;
  delete process.env.LINGER_PI_MANAGED_MCP_CONFIG;
  try {
    await mod.default(fakePi);
  } finally {
    if (prevConfig !== undefined) {
      process.env.LINGER_PI_MANAGED_MCP_CONFIG = prevConfig;
    }
  }

  let reviewCalls = 0;
  const ctx = {
    ui: {
      input: async () => {
        reviewCalls += 1;
        return JSON.stringify({ allow: true });
      },
    },
  };
  const emitToolCall = async (event: Record<string, unknown>) => {
    for (const handler of handlers.get("tool_call") ?? []) {
      const result = await handler(event, ctx);
      if (result) return result;
    }
    return undefined;
  };
  const emitToolResult = async (event: Record<string, unknown>) => {
    for (const handler of handlers.get("tool_result") ?? []) {
      const result = await handler(event, ctx);
      if (result) return result;
    }
    return undefined;
  };

  // 5 consecutive bash failures trigger warning on 3rd and block on 6th before review.
  for (let i = 0; i < 5; i += 1) {
    const call = {
      toolCallId: `loop_${i}`,
      toolName: "bash",
      input: { command: `teamhub message ask-user --title "T${i}"` },
    };
    expect(await emitToolCall(call)).toBeUndefined();
    const res = await emitToolResult({
      ...call,
      isError: true,
      content: [{ type: "text", text: "bad" }],
    });
    if (i === 2) {
      expect(res).toMatchObject({
        content: expect.arrayContaining([
          expect.objectContaining({
            text: expect.stringContaining("failed 3 times in a row"),
          }),
        ]),
      });
    }
  }
  expect(reviewCalls).toBe(5);
  const loopBlocked = await emitToolCall({
    toolCallId: "loop_5",
    toolName: "bash",
    input: { command: 'teamhub message ask-user --title "T5"' },
  });
  expect(loopBlocked).toMatchObject({
    block: true,
    reason: expect.stringContaining("Blocked after 5 consecutive failures"),
  });
  expect(reviewCalls).toBe(5);

  // before_agent_start resets the streak for the next Run.
  for (const start of handlers.get("before_agent_start") ?? []) {
    await start({}, ctx);
  }
  expect(
    await emitToolCall({
      toolCallId: "loop_next_run",
      toolName: "bash",
      input: { command: 'teamhub message ask-user --title "Fresh"' },
    }),
  ).toBeUndefined();
  expect(reviewCalls).toBe(6);
});

it("injects strata_pin and Bifrost passthrough headers during prefix warm-up", async () => {
  const result = await run(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
      import assert from "node:assert/strict";
      const mod = await import(${JSON.stringify(new URL("../tools/pi-mcp.mjs", import.meta.url).href)});
      assert.equal(process.env.LINGER_PI_STRATA_PIN, undefined);

      assert.throws(() => mod.parseStrataPinConfig(JSON.stringify({ name: "meta", prefill_only: true, resident: "ram", persist: true })), /Unsupported strata_pin field/);
      assert.throws(() => mod.parseStrataPinConfig(JSON.stringify({ name: "../bad", prefill_only: true })), /Invalid strata_pin\\.name/);
      assert.throws(() => mod.parseStrataPinConfig(JSON.stringify({ name: "meta", prefill_only: "yes" })), /Invalid strata_pin\\.prefill_only/);

      const parsed = mod.parseStrataPinConfig(JSON.stringify({
        name: "meta",
        prefill_only: true,
        resident: "ram",
        anchor: "<!-- LINGER_STATIC_PREFIX_END -->",
      }));
      assert.deepEqual(parsed, {
        name: "meta",
        prefill_only: true,
        resident: "ram",
        anchor: "<!-- LINGER_STATIC_PREFIX_END -->",
      });

      const handlers = new Map();
      const pi = {
        on: (event, handler) => handlers.set(event, handler),
      };
      await mod.default(pi);
      assert.ok(handlers.has("before_provider_headers"));
      assert.ok(handlers.has("before_provider_request"));
      assert.ok(handlers.has("tool_call"));

      const headers = { Authorization: "Bearer test" };
      await handlers.get("before_provider_headers")({ headers });
      assert.equal(headers["x-bf-passthrough-extra-params"], "true");

      const originalPayload = { model: "localmodels/m", messages: [] };
      const mutatedPayload = await handlers.get("before_provider_request")({ payload: originalPayload });
      assert.equal("strata_pin" in originalPayload, false);
      assert.deepEqual(mutatedPayload, {
        model: "localmodels/m",
        messages: [],
        strata_pin: parsed,
      });

      const blocked = await handlers.get("tool_call")({ toolName: "read", input: {} }, { ui: {} });
      assert.equal(blocked.block, true);
      console.log("strata pin hooks passed");
      `,
    ],
    {
      timeout: 20_000,
      env: {
        ...process.env,
        LINGER_PI_STRATA_PIN: JSON.stringify({
          name: "meta",
          prefill_only: true,
          resident: "ram",
          anchor: "<!-- LINGER_STATIC_PREFIX_END -->",
        }),
      },
    },
  );
  expect(result.stdout).toContain("strata pin hooks passed");
}, 30_000);

it("waits for direct MCP servers during prefix warm-up while keeping computer deferred behind tool_search", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "linger-pi-warmup-mcp-"));
  const docsMethods: string[] = [];
  const llmRequests: Array<{
    headers: Record<string, string | string[] | undefined>;
    body: {
      strata_pin?: Record<string, unknown>;
      messages?: Array<{ role?: string; content?: unknown }>;
      tools?: Array<{ function?: { name?: string } }>;
    };
  }> = [];
  let mcpServer: Server | undefined;
  let llmServer: Server | undefined;
  try {
    mcpServer = createServer((request, response) => {
      void (async () => {
        if (request.method !== "POST") {
          response.writeHead(405);
          response.end();
          return;
        }
        const isDocs = request.url?.includes("/docs") ?? false;
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id?: number | string;
          method?: string;
        };
        if (isDocs && message.method) docsMethods.push(message.method);
        if (message.method === "notifications/initialized") {
          response.writeHead(202);
          response.end();
          return;
        }
        const reply = (result: Record<string, unknown>) => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({ jsonrpc: "2.0", id: message.id, result }),
          );
        };
        if (message.method === "initialize") {
          reply({
            protocolVersion: "2025-03-26",
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: isDocs ? "fixture-docs" : "linger-local-tools",
              version: "0.0.0-test",
            },
          });
          return;
        }
        if (message.method === "tools/list") {
          // Delay tools/list briefly so cold-start session_start has returned
          // before MCP registration finishes, proving prompt waits for direct servers.
          await new Promise((resolve) => setTimeout(resolve, 60));
          reply({
            tools: isDocs
              ? [
                  {
                    name: "lookup",
                    description: "Look up docs",
                    inputSchema: { type: "object", properties: {} },
                  },
                ]
              : [
                  {
                    name: "ui_exec",
                    description: "Execute UI script",
                    inputSchema: {
                      type: "object",
                      properties: { code: { type: "string" } },
                      required: ["code"],
                    },
                  },
                  {
                    name: "ui_reset",
                    description: "Reset UI state",
                    inputSchema: { type: "object", properties: {} },
                  },
                ],
          });
          return;
        }
        reply({
          isError: true,
          content: [{ type: "text", text: "unexpected call" }],
        });
      })();
    });
    await new Promise<void>((resolve) =>
      mcpServer!.listen(0, "127.0.0.1", resolve),
    );
    const mcpAddr = mcpServer.address();
    if (!mcpAddr || typeof mcpAddr === "string")
      throw new Error("MCP server did not bind TCP port");

    llmServer = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          strata_pin?: Record<string, unknown>;
          messages?: Array<{ role?: string; content?: unknown }>;
          tools?: Array<{ function?: { name?: string } }>;
        };
        llmRequests.push({ headers: request.headers, body });
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        response.end(
          `data: ${JSON.stringify({
            id: "chatcmpl-warmup",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: { role: "assistant", content: "" } }],
          })}\n\ndata: ${JSON.stringify({
            id: "chatcmpl-warmup",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 0,
              total_tokens: 12,
            },
          })}\n\ndata: [DONE]\n\n`,
        );
      })();
    });
    await new Promise<void>((resolve) =>
      llmServer!.listen(0, "127.0.0.1", resolve),
    );
    const llmAddr = llmServer.address();
    if (!llmAddr || typeof llmAddr === "string")
      throw new Error("LLM server did not bind TCP port");

    const agentDir = path.join(root, "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          localmodels: {
            baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
            api: "openai-completions",
            apiKey: "warmup-test-key",
            models: [{ id: "test-qwen" }],
          },
        },
      }),
      { mode: 0o600 },
    );

    const mcpConfigPath = path.join(root, "linger-mcp.json");
    await writeFile(
      mcpConfigPath,
      JSON.stringify({
        mcpServers: {
          computer: {
            type: "http",
            url: `http://127.0.0.1:${mcpAddr.port}/mcp/warmup/computer`,
            tool_timeout_sec: 600,
          },
          docs: {
            type: "http",
            url: `http://127.0.0.1:${mcpAddr.port}/mcp/warmup/docs`,
            tool_timeout_sec: 600,
          },
        },
      }),
      { mode: 0o600 },
    );
    const systemPromptPath = path.join(root, "meta.md");
    await writeFile(
      systemPromptPath,
      "Static prefix\n\n<!-- LINGER_STATIC_PREFIX_END -->",
      { mode: 0o600 },
    );

    const piCliPath = fileURLToPath(
      new URL(
        "../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
        import.meta.url,
      ),
    );
    const piMcpPath = fileURLToPath(
      new URL("../tools/pi-mcp.mjs", import.meta.url),
    );
    const shellTool = process.platform === "win32" ? "powershell" : "bash";

    const { spawn } = await import("node:child_process");
    const child = spawn(
      process.execPath,
      [
        piCliPath,
        "--mode",
        "rpc",
        "--no-session",
        "--system-prompt",
        systemPromptPath,
        "--model",
        "localmodels/test-qwen",
        "--extension",
        piMcpPath,
        "--tools",
        `read,${shellTool},edit,write,grep,find,ls,tool_search,mcp__*`,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: agentDir,
          LINGER_PI_MANAGED_MCP_CONFIG: mcpConfigPath,
          LINGER_PI_STRATA_PIN: JSON.stringify({
            name: "linger-meta",
            prefill_only: true,
            resident: "ram",
            anchor: "<!-- LINGER_STATIC_PREFIX_END -->",
          }),
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const waitForLine = (
      predicate: (line: Record<string, unknown>) => boolean,
    ) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `Timed out waiting for RPC frame. stdout=${stdout} stderr=${stderr}`,
              ),
            ),
          15_000,
        );
        const check = () => {
          for (const raw of stdout.split("\n")) {
            if (!raw.trim()) continue;
            try {
              const parsed = JSON.parse(raw) as Record<string, unknown>;
              if (predicate(parsed)) {
                clearTimeout(timer);
                child.stdout.off("data", check);
                resolve(parsed);
                return;
              }
            } catch {
              // ignore partial line
            }
          }
        };
        child.stdout.on("data", check);
        check();
      });

    child.stdin.write(JSON.stringify({ id: "1", type: "get_state" }) + "\n");
    const stateResp = await waitForLine(
      (frame) => frame.type === "response" && frame.id === "1",
    );
    expect(stateResp.success).toBe(true);

    child.stdin.write(
      JSON.stringify({ id: "2", type: "prompt", message: "." }) + "\n",
    );
    const settled = await waitForLine(
      (frame) => frame.type === "agent_settled",
    );
    expect(settled.aborted).toBe(false);
    child.stdin.end();
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));

    expect(docsMethods).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
    ]);
    expect(llmRequests).toHaveLength(1);
    const [llmRequest] = llmRequests;
    if (!llmRequest) {
      throw new Error("Expected one LLM warm-up request");
    }
    expect(llmRequest.headers["x-bf-passthrough-extra-params"]).toBe("true");
    expect(llmRequest.body.strata_pin).toEqual({
      name: "linger-meta",
      prefill_only: true,
      resident: "ram",
      anchor: "<!-- LINGER_STATIC_PREFIX_END -->",
    });
    const systemContent = llmRequest.body.messages?.find(
      (m) => m.role === "system",
    )?.content;
    const systemMsg =
      typeof systemContent === "string"
        ? systemContent
        : JSON.stringify(systemContent ?? "");
    expect(systemMsg).toContain("computer (tool_search):");
    const toolNames = (llmRequest.body.tools ?? []).map(
      (tool) => tool.function?.name,
    );
    expect(toolNames).toEqual([
      "read",
      shellTool,
      "edit",
      "write",
      "grep",
      "find",
      "ls",
      "tool_search",
      "mcp__docs__lookup",
    ]);
  } finally {
    if (mcpServer) {
      await new Promise<void>((resolve) => mcpServer!.close(() => resolve()));
    }
    if (llmServer) {
      await new Promise<void>((resolve) => llmServer!.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("loads deferred computer tools on demand via tool_search in real Pi RPC without exposing ui_exec on turn 0", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "linger-pi-deferred-ui-"));
  const llmRequests: Array<{
    tools: string[];
    systemPrompt: string;
  }> = [];
  let mcpServer: Server | undefined;
  let llmServer: Server | undefined;
  try {
    mcpServer = createServer((request, response) => {
      void (async () => {
        if (request.method !== "POST") {
          response.writeHead(405);
          response.end();
          return;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id?: number | string;
          method?: string;
        };
        if (message.method === "notifications/initialized") {
          response.writeHead(202);
          response.end();
          return;
        }
        const reply = (result: Record<string, unknown>) => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({ jsonrpc: "2.0", id: message.id, result }),
          );
        };
        if (message.method === "initialize") {
          reply({
            protocolVersion: "2025-03-26",
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "linger-local-tools", version: "0.0.0-test" },
          });
          return;
        }
        if (message.method === "tools/list") {
          reply({
            tools: [
              {
                name: "ui_exec",
                description: "Execute UI automation script",
                inputSchema: {
                  type: "object",
                  properties: { code: { type: "string" } },
                  required: ["code"],
                },
              },
              {
                name: "ui_reset",
                description: "Reset UI automation state",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          });
          return;
        }
        reply({
          isError: true,
          content: [{ type: "text", text: "unexpected call" }],
        });
      })();
    });
    await new Promise<void>((resolve) =>
      mcpServer!.listen(0, "127.0.0.1", resolve),
    );
    const mcpAddr = mcpServer.address();
    if (!mcpAddr || typeof mcpAddr === "string")
      throw new Error("MCP server did not bind TCP port");

    let turn = 0;
    llmServer = createServer((request, response) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          messages?: Array<{ role?: string; content?: unknown }>;
          tools?: Array<{ function?: { name?: string } }>;
        };
        const sysContent = body.messages?.find(
          (m) => m.role === "system",
        )?.content;
        llmRequests.push({
          tools: (body.tools ?? []).map((t) => t.function?.name ?? ""),
          systemPrompt:
            typeof sysContent === "string"
              ? sysContent
              : JSON.stringify(sysContent ?? ""),
        });
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
        });
        turn += 1;
        if (turn === 1) {
          response.end(
            `data: ${JSON.stringify({
              id: "chatcmpl-1",
              object: "chat.completion.chunk",
              choices: [
                {
                  index: 0,
                  delta: {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_ts_1",
                        type: "function",
                        function: {
                          name: "tool_search",
                          arguments: JSON.stringify({ query: "ui_exec" }),
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\ndata: ${JSON.stringify({
              id: "chatcmpl-1",
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
              },
            })}\n\ndata: [DONE]\n\n`,
          );
          return;
        }
        response.end(
          `data: ${JSON.stringify({
            id: "chatcmpl-2",
            object: "chat.completion.chunk",
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Loaded ui_exec." },
              },
            ],
          })}\n\ndata: ${JSON.stringify({
            id: "chatcmpl-2",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 20,
              completion_tokens: 5,
              total_tokens: 25,
            },
          })}\n\ndata: [DONE]\n\n`,
        );
      })();
    });
    await new Promise<void>((resolve) =>
      llmServer!.listen(0, "127.0.0.1", resolve),
    );
    const llmAddr = llmServer.address();
    if (!llmAddr || typeof llmAddr === "string")
      throw new Error("LLM server did not bind TCP port");

    const agentDir = path.join(root, "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          localmodels: {
            baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
            api: "openai-completions",
            apiKey: "test-key",
            models: [{ id: "test-qwen" }],
          },
        },
      }),
      { mode: 0o600 },
    );

    const mcpConfigPath = path.join(root, "linger-mcp.json");
    await writeFile(
      mcpConfigPath,
      JSON.stringify({
        mcpServers: {
          computer: {
            type: "http",
            url: `http://127.0.0.1:${mcpAddr.port}/mcp/computer`,
          },
        },
      }),
      { mode: 0o600 },
    );
    const systemPromptPath = path.join(root, "prompt.md");
    await writeFile(systemPromptPath, "Base prompt", { mode: 0o600 });

    const piCliPath = fileURLToPath(
      new URL(
        "../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
        import.meta.url,
      ),
    );
    const piMcpPath = fileURLToPath(
      new URL("../tools/pi-mcp.mjs", import.meta.url),
    );
    const shellTool = process.platform === "win32" ? "powershell" : "bash";

    const { spawn } = await import("node:child_process");
    const child = spawn(
      process.execPath,
      [
        piCliPath,
        "--mode",
        "rpc",
        "--no-session",
        "--system-prompt",
        systemPromptPath,
        "--model",
        "localmodels/test-qwen",
        "--extension",
        piMcpPath,
        "--tools",
        `read,${shellTool},edit,write,grep,find,ls,tool_search,mcp__*`,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          PI_CODING_AGENT_DIR: agentDir,
          LINGER_PI_MANAGED_MCP_CONFIG: mcpConfigPath,
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    let settledCount = 0;
    const waitForNextSettled = () => {
      const target = settledCount + 1;
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `Timed out waiting for agent_settled #${target}. stdout=${stdout} stderr=${stderr}`,
              ),
            ),
          15_000,
        );
        const check = () => {
          let seen = 0;
          for (const raw of stdout.split("\n")) {
            if (!raw.trim()) continue;
            try {
              const parsed = JSON.parse(raw) as Record<string, unknown>;
              if (parsed.type === "agent_settled") {
                seen += 1;
                if (seen >= target) {
                  settledCount = seen;
                  clearTimeout(timer);
                  child.stdout.off("data", check);
                  resolve(parsed);
                  return;
                }
              }
            } catch {
              // ignore partial line
            }
          }
        };
        child.stdout.on("data", check);
        check();
      });
    };

    child.stdin.write(
      JSON.stringify({ id: "1", type: "prompt", message: "Open Calculator" }) +
        "\n",
    );
    const settled1 = await waitForNextSettled();
    expect(settled1.aborted).toBe(false);

    // A second prompt on the same resident Pi process (without calling
    // /linger-sync-mcp) must unload deferred computer tools on Turn 0.
    child.stdin.write(
      JSON.stringify({ id: "2", type: "prompt", message: "Summarize text" }) +
        "\n",
    );
    const settled2 = await waitForNextSettled();
    expect(settled2.aborted).toBe(false);

    child.stdin.end();
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));

    expect(llmRequests).toHaveLength(3);
    // Run 1 Turn 0: tool_search is present, ui_exec is NOT declared.
    expect(llmRequests[0]!.tools).toContain("tool_search");
    expect(llmRequests[0]!.tools).not.toContain("mcp__computer__ui_exec");
    expect(llmRequests[0]!.systemPrompt).toContain("computer (tool_search):");
    // Run 1 Turn 1 (after tool_search): mcp__computer__ui_exec is declared.
    expect(llmRequests[1]!.tools).toContain("mcp__computer__ui_exec");
    // Run 2 Turn 0 (reused process without sync): deferred ui_exec is unloaded again.
    expect(llmRequests[2]!.tools).toContain("tool_search");
    expect(llmRequests[2]!.tools).not.toContain("mcp__computer__ui_exec");
  } finally {
    if (mcpServer) {
      await new Promise<void>((resolve) => mcpServer!.close(() => resolve()));
    }
    if (llmServer) {
      await new Promise<void>((resolve) => llmServer!.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);

it("extracts request max tokens and emits non-mutating provider request telemetry", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const {
    PROVIDER_REQUEST_STATUS_KEY,
    extractRequestMaxTokens,
    registerProviderRequestTelemetry,
  } = (await import(entry)) as {
    PROVIDER_REQUEST_STATUS_KEY: string;
    extractRequestMaxTokens: (payload: unknown) => number | undefined;
    registerProviderRequestTelemetry: (pi: unknown) => boolean;
  };

  expect(PROVIDER_REQUEST_STATUS_KEY).toBe("linger.provider_request");
  expect(extractRequestMaxTokens({ max_completion_tokens: 1024 })).toBe(1024);
  expect(extractRequestMaxTokens({ max_tokens: 2048 })).toBe(2048);
  expect(extractRequestMaxTokens({ max_output_tokens: 4096 })).toBe(4096);
  expect(extractRequestMaxTokens({ maxTokens: 512 })).toBe(512);
  expect(
    extractRequestMaxTokens({ generationConfig: { maxOutputTokens: 768 } }),
  ).toBe(768);
  expect(extractRequestMaxTokens({ inferenceConfig: { maxTokens: 320 } })).toBe(
    320,
  );
  expect(
    extractRequestMaxTokens({
      max_completion_tokens: 0,
      max_tokens: -10,
      max_output_tokens: 1.5,
      maxTokens: "4096",
      generationConfig: { maxOutputTokens: Number.NaN },
      inferenceConfig: { maxTokens: Number.POSITIVE_INFINITY },
    }),
  ).toBeUndefined();
  expect(extractRequestMaxTokens(undefined)).toBeUndefined();
  expect(extractRequestMaxTokens(null)).toBeUndefined();
  expect(extractRequestMaxTokens({})).toBeUndefined();

  expect(registerProviderRequestTelemetry({})).toBe(false);

  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const fakePi = {
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(event, handler);
    },
  };
  expect(registerProviderRequestTelemetry(fakePi)).toBe(true);
  const handler = handlers.get("before_provider_request");
  expect(handler).toBeTypeOf("function");

  const statuses: Array<{ key: string; text: string }> = [];
  const payload = {
    max_tokens: 1,
    messages: [{ role: "user", content: "hi" }],
  };
  const snapshot = structuredClone(payload);
  const returned = handler!(
    { type: "before_provider_request", payload },
    {
      model: { maxTokens: 8192, contextWindow: 16384 },
      ui: {
        setStatus: (key: string, text: string) => {
          statuses.push({ key, text });
        },
      },
    },
  );
  expect(returned).toBeUndefined();
  expect(payload).toEqual(snapshot);
  expect(statuses).toEqual([
    {
      key: PROVIDER_REQUEST_STATUS_KEY,
      text: JSON.stringify({
        requestMaxTokens: 1,
        modelMaxTokens: 8192,
        contextWindow: 16384,
      }),
    },
  ]);

  // Emits nothing when neither payload nor model exposes positive integer bounds.
  statuses.length = 0;
  expect(
    handler!(
      { type: "before_provider_request", payload: {} },
      {
        model: { maxTokens: 0, contextWindow: -1 },
        ui: {
          setStatus: (key: string, text: string) => {
            statuses.push({ key, text });
          },
        },
      },
    ),
  ).toBeUndefined();
  expect(statuses).toEqual([]);
});

it("detects language-agnostic thinking repetition loops without false positives on structured prose", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const { detectThinkingRepetition } = (await import(entry)) as {
    detectThinkingRepetition: (
      rawText: string,
      totalChars?: number,
    ) =>
      | {
          repeated: boolean;
          repeatCount: number;
          patternChars: number;
          thinkingChars: number;
        }
      | undefined;
  };

  // Positive: 181-char sentence repeated 6 times (plus a partial trailing chunk).
  const longSentence =
    "Wait, let me double-check the lighting gradient around the floating garden courtyard, lanterns, and water reflection before finalizing the scene geometry and camera preset parameters.";
  expect(longSentence.length).toBeGreaterThanOrEqual(170);
  const exactLoop = `${longSentence} `.repeat(6) + longSentence.slice(0, 24);
  const exactMatch = detectThinkingRepetition(exactLoop);
  expect(exactMatch).toBeDefined();
  expect(exactMatch!.repeated).toBe(true);
  expect(exactMatch!.repeatCount).toBeGreaterThanOrEqual(6);
  expect(exactMatch!.patternChars).toBeGreaterThanOrEqual(170);

  // Positive: unspaced non-Latin script (escaped code points) repeated 6 times.
  const cjkUnit =
    "\u6211\u9700\u8981\u518d\u6b21\u68c0\u67e5\u591c\u666f\u622a\u56fe\u4e2d\u7684\u706f\u7b3c\u5149\u6655\u4e0e\u6c34\u9762\u5012\u5f71\u7684\u5bf9\u6bd4\u5ea6\u53c2\u6570\uff0c\u786e\u4fdd\u753b\u9762\u5c42\u6b21\u6e05\u6670\u5b8c\u6574\u3002";
  expect(cjkUnit.length).toBeGreaterThanOrEqual(40);
  expect(detectThinkingRepetition(cjkUnit.repeat(6))).toMatchObject({
    repeated: true,
    repeatCount: 6,
  });

  // Positive: repeated code block with newline/whitespace variation.
  const codeUnit =
    "const reflectionIntensity = Math.min(1.0, ambientFactor * lanternGlow + moonSpecular);";
  const jitteredCodeLoop = [
    codeUnit,
    `\n\n  ${codeUnit}`,
    `\n${codeUnit}`,
    `   ${codeUnit}\n`,
    `\n\t${codeUnit}`,
    `\n${codeUnit}`,
  ].join("\n");
  expect(detectThinkingRepetition(jitteredCodeLoop)).toMatchObject({
    repeated: true,
  });

  // Positive: repeated unit with small variable drift between copies (dense shingle fallback).
  const driftedLoop = Array.from(
    { length: 7 },
    (_, i) => `${longSentence} [pass ${i + 1}${i % 2 === 0 ? "!" : "?"}]`,
  ).join(" ");
  expect(detectThinkingRepetition(driftedLoop)).toMatchObject({
    repeated: true,
  });

  // Negative: below repeat threshold (only 5 copies).
  expect(
    detectThinkingRepetition(`${longSentence} `.repeat(5)),
  ).toBeUndefined();

  // Negative: short phrase below minimum repeated window (< 240 chars total) or interspersed with distinct reasoning.
  expect(
    detectThinkingRepetition("Check value x. ".repeat(10)),
  ).toBeUndefined();
  const repeatedShortPhraseWithAnalysis = Array.from(
    { length: 12 },
    (_, i) =>
      `Check value x before step ${i}: inspect component_${i * 7} and verify invariant_${i * 19} holds after transformation_${String.fromCharCode(65 + i)}.`,
  ).join(" ");
  expect(
    detectThinkingRepetition(repeatedShortPhraseWithAnalysis),
  ).toBeUndefined();

  // Negative: ASCII separator bars lack character diversity (< 8 distinct chars).
  expect(detectThinkingRepetition("=".repeat(500))).toBeUndefined();
  expect(detectThinkingRepetition("- ".repeat(300))).toBeUndefined();
  expect(detectThinkingRepetition("| --- ".repeat(120))).toBeUndefined();

  // Negative: multi-file code review with shared long path prefix.
  const codeReview = Array.from(
    { length: 16 },
    (_, i) =>
      `Reviewing apps/computer/local-daemon/internal/provider/native/module_${i}.go: function handleCase${i} validates input_${i} against threshold_${i * 13 + 7} and returns error_${i} when invariant_${i} fails.`,
  ).join("\n");
  expect(detectThinkingRepetition(codeReview)).toBeUndefined();

  // Negative: Markdown table with 20 rows.
  const markdownTable = [
    "| Component | Metric | Baseline | Current | Verdict |",
    "| --- | --- | --- | --- | --- |",
    ...Array.from(
      { length: 20 },
      (_, i) =>
        `| service_${i} | latency_p${50 + i * 2} | ${100 + i * 11}ms | ${85 + i * 9}ms | improved_tier_${i} |`,
    ),
  ].join("\n");
  expect(detectThinkingRepetition(markdownTable)).toBeUndefined();

  // Negative: numbered checklist with 15 distinct steps.
  const checklist = Array.from(
    { length: 15 },
    (_, i) =>
      `${i + 1}. Verify subsystem_${i} handles payload variant_${String.fromCharCode(65 + i)} without mutating cache key_${i * 17}.`,
  ).join("\n");
  expect(detectThinkingRepetition(checklist)).toBeUndefined();
});

it("computes model-aware thinking level downgrades and distinguishes pure-thinking length stops from overflow", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const {
    supportedThinkingLevelsForModel,
    nextLowerThinkingLevel,
    isPureThinkingMessage,
    isContextOverflowLengthStop,
  } = (await import(entry)) as {
    supportedThinkingLevelsForModel: (model: unknown) => string[];
    nextLowerThinkingLevel: (
      level: string | undefined,
      model: unknown,
    ) => string | undefined;
    isPureThinkingMessage: (message: unknown) => boolean;
    isContextOverflowLengthStop: (
      message: unknown,
      requestMeta: unknown,
      model: unknown,
    ) => boolean;
  };

  const defaultModel = {
    reasoning: true,
    maxTokens: 16384,
    contextWindow: 65536,
  };
  expect(supportedThinkingLevelsForModel(defaultModel)).toEqual([
    "off",
    "minimal",
    "low",
    "medium",
    "high",
  ]);
  expect(nextLowerThinkingLevel("high", defaultModel)).toBe("medium");
  expect(nextLowerThinkingLevel("medium", defaultModel)).toBe("low");
  expect(nextLowerThinkingLevel("low", defaultModel)).toBe("minimal");
  expect(nextLowerThinkingLevel("minimal", defaultModel)).toBe("off");
  expect(nextLowerThinkingLevel("off", defaultModel)).toBeUndefined();

  const restrictedModel = {
    reasoning: true,
    thinkingLevelMap: {
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: "xhigh",
    },
  };
  expect(supportedThinkingLevelsForModel(restrictedModel)).toEqual([
    "off",
    "low",
    "high",
    "xhigh",
  ]);
  expect(nextLowerThinkingLevel("xhigh", restrictedModel)).toBe("high");
  expect(nextLowerThinkingLevel("high", restrictedModel)).toBe("low");
  expect(nextLowerThinkingLevel("low", restrictedModel)).toBe("off");

  const noOffModel = {
    reasoning: true,
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
    },
  };
  expect(nextLowerThinkingLevel("low", noOffModel)).toBeUndefined();
  expect(supportedThinkingLevelsForModel({ reasoning: false })).toEqual([
    "off",
  ]);

  expect(
    isPureThinkingMessage({
      role: "assistant",
      content: [{ type: "thinking", thinking: "deep thought" }],
    }),
  ).toBe(true);
  expect(
    isPureThinkingMessage({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "deep thought" },
        { type: "text", text: "visible reply" },
      ],
    }),
  ).toBe(false);
  expect(
    isPureThinkingMessage({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "deep thought" },
        { type: "toolCall", id: "call-1", name: "read", arguments: {} },
      ],
    }),
  ).toBe(false);
  expect(
    isPureThinkingMessage({
      role: "assistant",
      content: [{ type: "thinking", thinking: "   " }],
    }),
  ).toBe(false);

  // Ample context hitting full maxTokens=16384 is NOT context overflow.
  expect(
    isContextOverflowLengthStop(
      {
        stopReason: "length",
        usage: { input: 28385, output: 16384, cacheRead: 0, cacheWrite: 0 },
      },
      { requestMaxTokens: 16384, modelMaxTokens: 16384, contextWindow: 65536 },
      defaultModel,
    ),
  ).toBe(false);

  // Context-clamped requestMaxTokens < modelMaxTokens IS context overflow.
  expect(
    isContextOverflowLengthStop(
      {
        stopReason: "length",
        usage: { input: 61000, output: 1, cacheRead: 0, cacheWrite: 0 },
      },
      { requestMaxTokens: 1, modelMaxTokens: 16384, contextWindow: 65536 },
      defaultModel,
    ),
  ).toBe(true);

  // Structured API overflow error IS context overflow.
  expect(
    isContextOverflowLengthStop(
      {
        stopReason: "length",
        errorMessage: '{"error":{"code":"context_length_exceeded"}}',
      },
      undefined,
      defaultModel,
    ),
  ).toBe(true);
});

it("cleans broken thinking entries, retries once at a lower level, restores level, and skips overflow or visible-output turns", async () => {
  const entry = new URL("../tools/pi-mcp.mjs", import.meta.url).href;
  const {
    THINKING_GUARD_STATUS_KEY,
    THINKING_RECOVERY_CUSTOM_TYPE,
    registerThinkingGuard,
  } = (await import(entry)) as {
    THINKING_GUARD_STATUS_KEY: string;
    THINKING_RECOVERY_CUSTOM_TYPE: string;
    registerThinkingGuard: (
      pi: unknown,
      options?: { getLastProviderRequestMeta?: () => unknown },
    ) => boolean;
  };

  let thinkingLevel = "high";
  const levelHistory: string[] = [];
  const handlers = new Map<
    string,
    (event: unknown, ctx?: unknown) => unknown
  >();
  const sentMessages: Array<{ message: unknown; options: unknown }> = [];
  let requestMeta: Record<string, number> | undefined = {
    requestMaxTokens: 16384,
    modelMaxTokens: 16384,
    contextWindow: 65536,
  };
  const fakePi = {
    on: (
      event: string,
      handler: (event: unknown, ctx?: unknown) => unknown,
    ) => {
      handlers.set(event, handler);
    },
    getThinkingLevel: () => thinkingLevel,
    setThinkingLevel: (next: string) => {
      thinkingLevel = next;
      levelHistory.push(next);
    },
    sendMessage: (message: unknown, options: unknown) => {
      sentMessages.push({ message, options });
    },
  };
  expect(
    registerThinkingGuard(fakePi, {
      getLastProviderRequestMeta: () => requestMeta,
    }),
  ).toBe(true);

  const statuses: Array<{ key: string; parsed: Record<string, unknown> }> = [];
  let abortCalls = 0;
  const ctx = {
    model: { reasoning: true, maxTokens: 16384, contextWindow: 65536 },
    abort: () => {
      abortCalls += 1;
    },
    ui: {
      setStatus: (key: string, text: string) => {
        statuses.push({ key, parsed: JSON.parse(text) });
      },
    },
  };

  // 1) Pure-thinking length truncation: cleans entry, downgrades high -> medium, continues once.
  handlers.get("before_agent_start")!({ messageType: "user" }, ctx);
  const lengthEntry = {
    sourceEntry: { id: "entry-length-1" },
    messages: [
      {
        role: "assistant",
        stopReason: "length",
        usage: { input: 28385, output: 16384, cacheRead: 0, cacheWrite: 0 },
        content: [{ type: "thinking", thinking: "long reasoning" }],
      },
    ],
  };
  const retryResult = handlers.get("agent_before_settle")!(
    {
      entries: [],
      continue: false,
      outcome: "completed",
      context: { contextEntries: [lengthEntry] },
    },
    ctx,
  ) as { entries: Array<Record<string, unknown>>; continue: boolean };
  expect(retryResult.continue).toBe(true);
  expect(retryResult.entries).toEqual([
    { type: "context_edit", targetId: "entry-length-1", replacement: null },
    expect.objectContaining({
      type: "custom_message",
      customType: THINKING_RECOVERY_CUSTOM_TYPE,
      display: false,
    }),
  ]);
  expect(thinkingLevel).toBe("medium");
  expect(statuses.at(-1)).toEqual({
    key: THINKING_GUARD_STATUS_KEY,
    parsed: expect.objectContaining({
      state: "retrying",
      reason: "thinking_truncated",
      mode: "length",
      fromThinkingLevel: "high",
      toThinkingLevel: "medium",
    }),
  });

  // 2) Second pure-thinking length truncation in the same user turn stops retrying, cleans entry, restores high.
  const lengthEntry2 = {
    sourceEntry: { id: "entry-length-2" },
    messages: [
      {
        role: "assistant",
        stopReason: "length",
        usage: { input: 28385, output: 16384, cacheRead: 0, cacheWrite: 0 },
        content: [{ type: "thinking", thinking: "still truncated" }],
      },
    ],
  };
  const exhaustedResult = handlers.get("agent_before_settle")!(
    {
      entries: [],
      continue: false,
      outcome: "completed",
      context: { contextEntries: [lengthEntry2] },
    },
    ctx,
  ) as { entries: Array<Record<string, unknown>>; continue: boolean };
  expect(exhaustedResult.continue).toBe(false);
  expect(exhaustedResult.entries).toEqual([
    { type: "context_edit", targetId: "entry-length-2", replacement: null },
  ]);
  expect(thinkingLevel).toBe("high");
  expect(statuses.at(-1)?.parsed).toMatchObject({
    state: "exhausted",
    reason: "thinking_truncated",
    mode: "length",
  });
  handlers.get("agent_settled")!({ aborted: false }, ctx);

  // 3) Context-clamped length stops and visible-text length stops are NOT intercepted.
  handlers.get("before_agent_start")!({ messageType: "user" }, ctx);
  requestMeta = {
    requestMaxTokens: 1,
    modelMaxTokens: 16384,
    contextWindow: 65536,
  };
  expect(
    handlers.get("agent_before_settle")!(
      {
        entries: [],
        continue: false,
        outcome: "completed",
        context: { contextEntries: [lengthEntry] },
      },
      ctx,
    ),
  ).toBeUndefined();
  requestMeta = {
    requestMaxTokens: 16384,
    modelMaxTokens: 16384,
    contextWindow: 65536,
  };
  expect(
    handlers.get("agent_before_settle")!(
      {
        entries: [],
        continue: false,
        outcome: "completed",
        context: {
          contextEntries: [
            {
              sourceEntry: { id: "entry-text" },
              messages: [
                {
                  role: "assistant",
                  stopReason: "length",
                  usage: {
                    input: 1000,
                    output: 16384,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  content: [
                    { type: "thinking", thinking: "thought" },
                    { type: "text", text: "partial code" },
                  ],
                },
              ],
            },
          ],
        },
      },
      ctx,
    ),
  ).toBeUndefined();

  // 4) Streaming thinking repetition loop triggers abort, cleans in turn_end, retries via agent_settled, and restores level on external cancel.
  handlers.get("before_agent_start")!({ messageType: "user" }, ctx);
  handlers.get("message_start")!({ message: { role: "assistant" } }, ctx);
  const loopUnit =
    "Checking every single detail of the lantern reflections and floating cherry blossom petals around the courtyard again. ";
  for (let i = 0; i < 8; i += 1) {
    handlers.get("message_update")!(
      {
        message: { role: "assistant" },
        assistantMessageEvent: { type: "thinking_delta", delta: loopUnit },
      },
      ctx,
    );
  }
  expect(abortCalls).toBe(1);
  const turnEndResult = handlers.get("turn_end")!(
    {
      entries: [],
      messageEntryId: "entry-abort-1",
      outcome: "aborted",
    },
    ctx,
  ) as { entries: Array<Record<string, unknown>>; continue: boolean };
  expect(turnEndResult).toEqual({
    entries: [
      { type: "context_edit", targetId: "entry-abort-1", replacement: null },
    ],
    continue: false,
  });
  expect(thinkingLevel).toBe("medium");
  handlers.get("agent_settled")!({ aborted: true }, ctx);
  expect(sentMessages).toHaveLength(1);
  expect(sentMessages[0]).toEqual({
    message: expect.objectContaining({
      customType: THINKING_RECOVERY_CUSTOM_TYPE,
      display: false,
    }),
    options: { triggerTurn: true },
  });
  // Recovery start event preserves downgraded level and retry state; external abort restores high.
  handlers.get("before_agent_start")!(
    {
      messageType: "custom",
      message: { customType: THINKING_RECOVERY_CUSTOM_TYPE },
    },
    ctx,
  );
  expect(thinkingLevel).toBe("medium");
  handlers.get("agent_settled")!({ aborted: true }, ctx);
  expect(thinkingLevel).toBe("high");
  expect(levelHistory).toContain("medium");
  expect(levelHistory.at(-1)).toBe("high");

  // 5) Watchdog disarms once visible text arrives.
  abortCalls = 0;
  handlers.get("before_agent_start")!({ messageType: "user" }, ctx);
  handlers.get("message_start")!({ message: { role: "assistant" } }, ctx);
  handlers.get("message_update")!(
    {
      message: { role: "assistant" },
      assistantMessageEvent: { type: "text_delta", delta: "Answer: " },
    },
    ctx,
  );
  for (let i = 0; i < 8; i += 1) {
    handlers.get("message_update")!(
      {
        message: { role: "assistant" },
        assistantMessageEvent: { type: "thinking_delta", delta: loopUnit },
      },
      ctx,
    );
  }
  expect(abortCalls).toBe(0);
});

it("recovers from pure-thinking length truncation and streaming repetition loops in real bundled Pi RPC", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "linger-pi-thinking-guard-"));
  let llmServer: Server | undefined;
  try {
    const llmRequests: Array<{
      reasoningEffort: string | undefined;
      messages: Array<{ role: string; content: unknown }>;
    }> = [];
    const loopSentence =
      "Wait, let me double-check the lighting gradient around the floating garden courtyard, lanterns, and water reflection before finalizing the scene geometry and camera preset parameters. ";
    let scenario: "length_recover" | "loop_recover" | "loop_exhaust" =
      "length_recover";
    let scenarioTurn = 0;

    llmServer = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          reasoning_effort?: string;
          messages?: Array<{ role: string; content: unknown }>;
        };
        llmRequests.push({
          reasoningEffort: body.reasoning_effort,
          messages: body.messages ?? [],
        });
        scenarioTurn += 1;
        res.writeHead(200, { "content-type": "text/event-stream" });
        const sendSse = (payload: unknown) => {
          if (!res.writableEnded && !res.destroyed) {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
          }
        };

        if (scenario === "length_recover" && scenarioTurn === 1) {
          sendSse({
            id: "chatcmpl-len-1",
            object: "chat.completion.chunk",
            created: 1,
            model: "test-reasoner",
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  reasoning_content:
                    "Thinking through every possible branch without writing an answer yet.",
                },
                finish_reason: null,
              },
            ],
          });
          sendSse({
            id: "chatcmpl-len-1",
            object: "chat.completion.chunk",
            created: 1,
            model: "test-reasoner",
            choices: [{ index: 0, delta: {}, finish_reason: "length" }],
            usage: {
              prompt_tokens: 1200,
              completion_tokens: 4096,
              total_tokens: 5296,
            },
          });
          res.end("data: [DONE]\n\n");
          return;
        }

        if (
          (scenario === "loop_recover" && scenarioTurn === 1) ||
          scenario === "loop_exhaust"
        ) {
          let closed = false;
          req.on("close", () => {
            closed = true;
          });
          for (let i = 0; i < 20 && !closed; i += 1) {
            sendSse({
              id: `chatcmpl-loop-${scenarioTurn}`,
              object: "chat.completion.chunk",
              created: 1,
              model: "test-reasoner",
              choices: [
                {
                  index: 0,
                  delta: {
                    ...(i === 0 ? { role: "assistant" } : {}),
                    reasoning_content: loopSentence,
                  },
                  finish_reason: null,
                },
              ],
            });
            await new Promise((resolve) => setTimeout(resolve, 15));
          }
          if (!closed && !res.writableEnded) {
            sendSse({
              id: `chatcmpl-loop-${scenarioTurn}`,
              object: "chat.completion.chunk",
              created: 1,
              model: "test-reasoner",
              choices: [{ index: 0, delta: {}, finish_reason: "length" }],
              usage: {
                prompt_tokens: 1200,
                completion_tokens: 4096,
                total_tokens: 5296,
              },
            });
            res.end("data: [DONE]\n\n");
          }
          return;
        }

        sendSse({
          id: `chatcmpl-ok-${scenarioTurn}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "test-reasoner",
          choices: [
            {
              index: 0,
              delta: {
                role: "assistant",
                content: `Recovered answer (${scenario})`,
              },
              finish_reason: null,
            },
          ],
        });
        sendSse({
          id: `chatcmpl-ok-${scenarioTurn}`,
          object: "chat.completion.chunk",
          created: 1,
          model: "test-reasoner",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 16,
            total_tokens: 1216,
          },
        });
        res.end("data: [DONE]\n\n");
      })();
    });
    await new Promise<void>((resolve) =>
      llmServer!.listen(0, "127.0.0.1", resolve),
    );
    const llmAddr = llmServer.address();
    if (!llmAddr || typeof llmAddr === "string") {
      throw new Error("Mock LLM server did not bind a TCP port");
    }

    const agentDir = path.join(root, "pi-agent");
    const sessionDir = path.join(root, "sessions");
    await mkdir(agentDir, { recursive: true });
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          localmodels: {
            baseUrl: `http://127.0.0.1:${llmAddr.port}/v1`,
            api: "openai-completions",
            apiKey: "test-key",
            models: [
              {
                id: "test-reasoner",
                reasoning: true,
                contextWindow: 65536,
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
      { mode: 0o600 },
    );
    const systemPromptPath = path.join(root, "prompt.md");
    await writeFile(systemPromptPath, "Base prompt", { mode: 0o600 });

    const piCliPath = fileURLToPath(
      new URL(
        "../node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
        import.meta.url,
      ),
    );
    const piMcpPath = fileURLToPath(
      new URL("../tools/pi-mcp.mjs", import.meta.url),
    );
    const { spawn } = await import("node:child_process");
    const child = spawn(
      process.execPath,
      [
        piCliPath,
        "--mode",
        "rpc",
        "--session-dir",
        sessionDir,
        "--system-prompt",
        systemPromptPath,
        "--model",
        "localmodels/test-reasoner",
        "--thinking",
        "high",
        "--extension",
        piMcpPath,
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-approve",
      ],
      {
        cwd: root,
        env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    const parseEvents = () =>
      stdout
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as Record<string, unknown>];
          } catch {
            return [];
          }
        });

    const waitForEvent = (
      predicate: (
        events: Array<Record<string, unknown>>,
      ) => Record<string, unknown> | undefined,
      label: string,
    ) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(
          () =>
            reject(
              new Error(
                `Timed out waiting for ${label}. stdout=${stdout} stderr=${stderr}`,
              ),
            ),
          15_000,
        );
        const check = () => {
          const hit = predicate(parseEvents());
          if (hit) {
            clearTimeout(timer);
            child.stdout.off("data", check);
            resolve(hit);
          }
        };
        child.stdout.on("data", check);
        check();
      });

    let settledSeen = 0;
    const waitForSettled = (count: number) =>
      waitForEvent((events) => {
        const settled = events.filter((e) => e.type === "agent_settled");
        if (settled.length >= count) {
          settledSeen = settled.length;
          return settled[count - 1];
        }
        return undefined;
      }, `agent_settled #${count}`);

    const getState = async (id: string) => {
      child.stdin.write(JSON.stringify({ id, type: "get_state" }) + "\n");
      const resp = await waitForEvent(
        (events) => events.find((e) => e.type === "response" && e.id === id),
        `get_state ${id}`,
      );
      return resp.data as { thinkingLevel: string };
    };

    // Scenario 1: pure-thinking length stop -> automatic single retry at medium -> restores high.
    scenario = "length_recover";
    scenarioTurn = 0;
    child.stdin.write(
      JSON.stringify({ id: "p1", type: "prompt", message: "First task" }) +
        "\n",
    );
    const settled1 = await waitForSettled(1);
    expect(settled1.aborted).toBe(false);
    expect(llmRequests).toHaveLength(2);
    expect(llmRequests[0]!.reasoningEffort).toBe("high");
    expect(llmRequests[1]!.reasoningEffort).toBe("medium");
    // Broken assistant message from request 1 was omitted via context_edit.
    expect(llmRequests[1]!.messages.some((m) => m.role === "assistant")).toBe(
      false,
    );
    expect((await getState("s1")).thinkingLevel).toBe("high");

    // Scenario 2: streaming thinking_delta loop -> watchdog aborts mid-stream -> single retry at medium -> restores high.
    scenario = "loop_recover";
    scenarioTurn = 0;
    const reqsBeforeLoop = llmRequests.length;
    child.stdin.write(
      JSON.stringify({ id: "p2", type: "prompt", message: "Second task" }) +
        "\n",
    );
    // Watchdog abort emits an aborted agent_settled, followed immediately by the recovery run's clean agent_settled.
    const settled2 = await waitForSettled(settledSeen + 2);
    expect(settled2.aborted).toBe(false);
    expect(llmRequests).toHaveLength(reqsBeforeLoop + 2);
    expect(llmRequests[reqsBeforeLoop]!.reasoningEffort).toBe("high");
    expect(llmRequests[reqsBeforeLoop + 1]!.reasoningEffort).toBe("medium");
    expect((await getState("s2")).thinkingLevel).toBe("high");

    // Scenario 3: double repetition loop stops after 1 retry (no infinite loop), reports exhausted, and restores high.
    scenario = "loop_exhaust";
    scenarioTurn = 0;
    const reqsBeforeExhaust = llmRequests.length;
    child.stdin.write(
      JSON.stringify({ id: "p3", type: "prompt", message: "Third task" }) +
        "\n",
    );
    const settled3 = await waitForSettled(settledSeen + 2);
    expect(settled3.aborted).toBe(true);
    expect(llmRequests).toHaveLength(reqsBeforeExhaust + 2);
    expect((await getState("s3")).thinkingLevel).toBe("high");
    const guardStatuses = parseEvents()
      .filter(
        (e) =>
          e.type === "extension_ui_request" &&
          e.method === "setStatus" &&
          e.statusKey === "linger.thinking_guard",
      )
      .map((e) => JSON.parse(String(e.statusText)) as Record<string, unknown>);
    expect(
      guardStatuses.some(
        (s) =>
          s.state === "exhausted" && s.reason === "thinking_repetition_loop",
      ),
    ).toBe(true);

    child.stdin.end();
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
  } finally {
    if (llmServer) {
      await new Promise<void>((resolve) => llmServer!.close(() => resolve()));
    }
    await rm(root, { recursive: true, force: true });
  }
}, 30_000);
