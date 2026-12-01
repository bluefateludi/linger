import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  initializeInstance,
  privateDirectory,
  atomicPrivate,
} from "./instance.js";
import {
  prepareModelGateway,
  retireLegacyFoundationsController,
  retireLegacyLocalmodelsGateway,
  stopModelGateway,
} from "./model-gateway.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), "linger-gateway-"));
  roots.push(home);
  const instance = await initializeInstance({
    home,
    name: "default",
    releaseDir: "/release",
  });
  const root = path.join(instance.root, "model-gateway");
  await privateDirectory(root);
  await atomicPrivate(
    path.join(root, "caller.key"),
    "private-gateway-key-0123456789",
  );
  return {
    home,
    instance,
    root,
    signal: new AbortController().signal,
  };
}

/** What an earlier release left: an owned gateway state and its descriptor. */
async function earlierGateway(f: Awaited<ReturnType<typeof fixture>>) {
  await atomicPrivate(
    path.join(f.root, "gateway.json"),
    JSON.stringify({ desiredState: "running" }),
  );
  await atomicPrivate(
    path.join(f.instance.root, "model-gateway.json"),
    JSON.stringify({ schema: "localmodels.gateway/v1", ready: true }),
  );
}

const exists = (file: string) =>
  readFile(file).then(
    () => true,
    () => false,
  );

it.each([
  "codex",
  "claude",
  "pi",
  "local-models",
  { runtime: "pi", modelSource: "local" },
  { runtime: "pi", modelSource: "byok" },
] as const)("prepares no gateway descriptor for %o", async (choice) => {
  const f = await fixture();
  await prepareModelGateway(f.instance, choice, {
    home: f.home,
    signal: f.signal,
  });
  expect(await exists(path.join(f.instance.root, "model-gateway.json"))).toBe(
    false,
  );
});

it("reads the stored local-models choice as the local source served by Pi", async () => {
  const { setupSelection } = await import("./setup-plan.js");
  expect(setupSelection("local-models")).toEqual({
    runtime: "pi",
    modelSource: "local",
  });
  expect(setupSelection("codex")).toEqual({
    runtime: "codex",
    modelSource: "runtime",
  });
});

it.each(["codex", "claude", "pi", "local-models"] as const)(
  "removes legacy gateway state and model-gateway.json for %s without spawning Python",
  async (choice) => {
    const f = await fixture();
    await earlierGateway(f);
    const events: string[] = [];
    await prepareModelGateway(f.instance, choice, {
      home: f.home,
      signal: f.signal,
      onEvent: (event) => events.push(event.message),
    });
    expect(events.join("\n")).toContain("earlier installation");
    expect(await exists(path.join(f.instance.root, "model-gateway.json"))).toBe(
      false,
    );
    expect(await exists(path.join(f.root, "gateway.json"))).toBe(false);
    expect(await exists(path.join(f.root, "caller.key"))).toBe(true);
  },
);

it("is a clean no-op when no legacy gateway files exist", async () => {
  const f = await fixture();
  await stopModelGateway(f.instance, f.signal);
  expect(await exists(path.join(f.instance.root, "model-gateway.json"))).toBe(
    false,
  );
});

it("refuses to kill an unverified or reused legacy gateway PID", async () => {
  const f = await fixture();
  await atomicPrivate(
    path.join(f.root, "gateway.json"),
    JSON.stringify({ pid: process.ppid || 999999, started: "old-start" }),
  );
  const killed: number[] = [];
  await stopModelGateway(f.instance, f.signal, {
    verifyProcess: async () => false,
    killProcess: (pid) => killed.push(pid),
  });
  expect(killed).toEqual([]);
  expect(await exists(path.join(f.root, "gateway.json"))).toBe(false);
});

it("signals a verified legacy gateway PID before removing gateway.json", async () => {
  const f = await fixture();
  await atomicPrivate(
    path.join(f.root, "gateway.json"),
    JSON.stringify({ pid: 424242, started: "legacy-birth" }),
  );
  const killed: [number, NodeJS.Signals][] = [];
  await stopModelGateway(f.instance, f.signal, {
    verifyProcess: async (pid, started) =>
      pid === 424242 && started === "legacy-birth",
    killProcess: (pid, sig) => killed.push([pid, sig]),
  });
  expect(killed).toEqual([[424242, "SIGTERM"]]);
  expect(await exists(path.join(f.root, "gateway.json"))).toBe(false);
});

it("retires legacy localmodels Bifrost pid and foundations controller over loopback", async () => {
  const f = await fixture();
  const bifrostDir = path.join(f.home, "runtime", "localmodels", "bifrost");
  await privateDirectory(bifrostDir);
  await atomicPrivate(
    path.join(bifrostDir, "bifrost.pid"),
    JSON.stringify({ pid: 515151, started: "bifrost-birth" }),
  );
  const killed: [number, NodeJS.Signals][] = [];
  await retireLegacyLocalmodelsGateway(f.home, f.signal, {
    verifyProcess: async (pid, started) =>
      pid === 515151 && started === "bifrost-birth",
    killProcess: (pid, sig) => killed.push([pid, sig]),
  });
  expect(killed).toEqual([[515151, "SIGTERM"]]);
  expect(await exists(path.join(bifrostDir, "bifrost.pid"))).toBe(false);

  const msDir = path.join(f.home, "runtime", "model-services");
  await privateDirectory(msDir);
  await atomicPrivate(
    path.join(msDir, "control.json"),
    JSON.stringify({
      schema: "localmodels.service-controller/v1",
      port: 19442,
    }),
  );
  await atomicPrivate(
    path.join(msDir, "control.key"),
    JSON.stringify("secret-k"),
  );
  const requests: { url: string; auth: string | null; method?: string }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    requests.push({
      url,
      auth: headers.get("Authorization"),
      method: init?.method,
    });
    return new Response("{}", { status: 202 });
  };
  await retireLegacyFoundationsController(f.home, f.signal, fakeFetch);
  expect(requests).toEqual([
    {
      url: "http://127.0.0.1:19442/v1/controller/stop",
      auth: "Bearer secret-k",
      method: "POST",
    },
  ]);
});

it("retires legacy Bifrost from 0644 owned.json, tools-dir marker, identity json, and bare-integer pid", async () => {
  const f = await fixture();
  const toolsDir = path.join(f.home, "runtime", "localmodels", "tools");
  const customAppDir = path.join(f.home, "legacy-bifrost-a");
  await mkdir(toolsDir, { recursive: true });
  await mkdir(customAppDir, { recursive: true });
  const ownedFile = path.join(toolsDir, "owned.json");
  await writeFile(
    ownedFile,
    JSON.stringify({ gateway: { bifrost: { app_dir: customAppDir } } }),
    "utf8",
  );
  if (process.platform !== "win32") await chmod(ownedFile, 0o644);
  await atomicPrivate(
    path.join(customAppDir, "bifrost.pid.identity.json"),
    JSON.stringify({ pid: 616161, started: "legacy-id-start" }),
  );
  await atomicPrivate(path.join(customAppDir, "bifrost.pid"), "616161\n");

  const sharedToolsDir = path.join(f.home, "shared-legacy-tools");
  const sharedAppDir = path.join(f.home, "legacy-bifrost-b");
  await mkdir(sharedToolsDir, { recursive: true });
  await mkdir(sharedAppDir, { recursive: true });
  const sharedOwned = path.join(sharedToolsDir, "owned.json");
  await writeFile(
    sharedOwned,
    JSON.stringify({ gateway: { bifrost: { app_dir: sharedAppDir } } }),
    "utf8",
  );
  if (process.platform !== "win32") await chmod(sharedOwned, 0o644);
  await atomicPrivate(
    path.join(f.home, "runtime", "localmodels", "tools-dir"),
    `${sharedToolsDir}\n`,
  );
  await atomicPrivate(path.join(sharedAppDir, "bifrost.pid"), "727272\n");

  const verified: [number, string | undefined, string][] = [];
  const killed: [number, NodeJS.Signals][] = [];
  await retireLegacyLocalmodelsGateway(f.home, f.signal, {
    verifyProcess: async (pid, started, gatewayRoot) => {
      verified.push([pid, started, gatewayRoot]);
      return true;
    },
    killProcess: (pid, sig) => killed.push([pid, sig]),
  });

  expect(verified).toEqual([
    [616161, "legacy-id-start", customAppDir],
    [727272, undefined, sharedAppDir],
  ]);
  expect(killed).toEqual([
    [616161, "SIGTERM"],
    [727272, "SIGTERM"],
  ]);
  expect(
    await exists(path.join(customAppDir, "bifrost.pid.identity.json")),
  ).toBe(false);
  expect(await exists(path.join(customAppDir, "bifrost.pid"))).toBe(false);
  expect(await exists(path.join(sharedAppDir, "bifrost.pid"))).toBe(false);
});
