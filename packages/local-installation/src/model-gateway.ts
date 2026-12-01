/**
 * Retires any legacy application model gateway state left by an earlier
 * release. Current releases connect Pi directly to local model servers and
 * BYOK endpoints, so no separate model gateway process or descriptor is used.
 */
import { execFile } from "node:child_process";
import { lstat, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { readPrivate, type Instance } from "./instance.js";
import {
  localmodelsLegacyToolsMarkerFile,
  readOwnedJson,
} from "./localmodels-tool.js";
import {
  darwinProcessIdentity,
  fileTimeStringToWindowsCreated,
  windowsProcesses,
} from "./native-process-identity.js";
import type { SetupChoice, SetupSelection } from "./setup-plan.js";
import type { InstallerEvent } from "./events.js";

const root = (instance: Instance) => path.join(instance.root, "model-gateway");
const gatewayStateFile = (instance: Instance) =>
  path.join(root(instance), "gateway.json");
const descriptorFile = (instance: Instance) =>
  path.join(instance.root, "model-gateway.json");

const LEGACY_GATEWAY_COMMAND =
  /(?:^|[/\\"\s])(?:bifrost-http|bifrost|magpie)(?:\.exe)?(?=["\s]|$)/i;

function matchesLegacyGatewayCommand(
  command: string,
  gatewayRoot: string,
): boolean {
  if (!command) return false;
  if (LEGACY_GATEWAY_COMMAND.test(command)) return true;
  const normalized = command.toLowerCase();
  return (
    normalized.includes(gatewayRoot.toLowerCase()) &&
    (normalized.includes("bifrost") || normalized.includes("magpie"))
  );
}

function readDarwinProcess(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart=,uid=,pgid=,stat=,command="],
      {
        env: { ...process.env, LC_ALL: "C", LANG: "C" },
        timeout: 5_000,
        windowsHide: true,
      },
      (error, stdout) => {
        resolve(error ? null : stdout);
      },
    );
  });
}

async function isVerifiedLegacyGatewayProcess(
  pid: number,
  expectedStarted: string | undefined,
  gatewayRoot: string,
): Promise<boolean> {
  try {
    if (process.platform === "win32") {
      const processes = await windowsProcesses();
      const found = processes.find((row) => row.pid === pid);
      if (!found || !matchesLegacyGatewayCommand(found.command, gatewayRoot))
        return false;
      if (expectedStarted) {
        const expected = fileTimeStringToWindowsCreated(expectedStarted);
        if (expected > 0 && found.created !== expected) return false;
      }
      return true;
    }
    if (process.platform === "linux") {
      const [cmdlineRaw, status, stat] = await Promise.all([
        readFile(`/proc/${pid}/cmdline`, "utf8"),
        readFile(`/proc/${pid}/status`, "utf8"),
        readFile(`/proc/${pid}/stat`, "utf8"),
      ]);
      const uid = /^Uid:\s+(\d+)/m.exec(status)?.[1];
      if (Number(uid) !== process.getuid?.()) return false;
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (fields[0] === "Z") return false;
      if (expectedStarted && fields[19] !== expectedStarted) return false;
      const cmdline = cmdlineRaw.replaceAll("\0", " ").trim();
      return matchesLegacyGatewayCommand(cmdline, gatewayRoot);
    }
    if (process.platform === "darwin") {
      const stdout = await readDarwinProcess(pid);
      if (!stdout) return false;
      const trimmed = stdout.trim();
      // lstart is 5 space-separated fields in C locale, followed by uid, pgid, stat, and command.
      const match =
        /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(
          trimmed,
        );
      if (!match) return false;
      const [, lstart, uidText, , state, command] = match;
      const parsed = darwinProcessIdentity(`${lstart} ${uidText} 0 ${state}`);
      if (
        !parsed ||
        parsed.uid !== process.getuid?.() ||
        parsed.state.startsWith("Z")
      )
        return false;
      if (expectedStarted && parsed.birth !== expectedStarted) return false;
      return matchesLegacyGatewayCommand(command ?? "", gatewayRoot);
    }
  } catch {
    return false;
  }
  return false;
}

export interface LegacyGatewayStopDependencies {
  readonly verifyProcess?: (
    pid: number,
    expectedStarted: string | undefined,
    gatewayRoot: string,
  ) => Promise<boolean>;
  readonly killProcess?: (pid: number, signal: NodeJS.Signals) => void;
}

const MAX_PID_FILE_BYTES = 16 * 1024;

// Legacy localmodels wrote owned.json with the process umask (often 0644) and
// PID/identity files under the user's account; verify regular, non-symlink,
// owner-matched, bounded-size files before reading.
async function readOwnedText(file: string): Promise<string | undefined> {
  try {
    const info = await lstat(file);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size > MAX_PID_FILE_BYTES ||
      (process.platform !== "win32" && info.uid !== process.getuid?.())
    )
      return undefined;
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

function parseLegacyPidRecord(
  raw: string,
): { pid: number; expectedStarted: string | undefined } | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const pid = Number(trimmed);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) {
      return undefined;
    }
    return { pid, expectedStarted: undefined };
  }
  try {
    const parsed = JSON.parse(trimmed) as { pid?: unknown; started?: unknown };
    if (
      typeof parsed?.pid !== "number" ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      parsed.pid === process.pid
    ) {
      return undefined;
    }
    const expectedStarted =
      typeof parsed.started === "string" && parsed.started.trim()
        ? parsed.started.trim()
        : undefined;
    return { pid: parsed.pid, expectedStarted };
  } catch {
    return undefined;
  }
}

async function terminateLegacyPid(
  raw: string,
  gatewayRoot: string,
  dependencies: LegacyGatewayStopDependencies = {},
): Promise<void> {
  try {
    const record = parseLegacyPidRecord(raw);
    if (!record) return;
    const verify = dependencies.verifyProcess ?? isVerifiedLegacyGatewayProcess;
    if (!(await verify(record.pid, record.expectedStarted, gatewayRoot))) {
      return;
    }
    const signal =
      dependencies.killProcess ?? ((pid, sig) => process.kill(pid, sig));
    signal(record.pid, "SIGTERM");
  } catch {
    // Best-effort retirement of an earlier release's gateway process.
  }
}

/**
 * Retires any legacy model gateway descriptor left by an earlier release.
 */
export async function prepareModelGateway(
  instance: Instance,
  _choice: SetupChoice | SetupSelection,
  options: {
    home: string;
    signal: AbortSignal;
    onEvent?: (event: InstallerEvent) => void;
  },
  dependencies: LegacyGatewayStopDependencies = {},
): Promise<void> {
  options.signal.throwIfAborted();
  const owned = await readPrivate(gatewayStateFile(instance));
  if (owned) {
    options.onEvent?.({
      kind: "log",
      stage: "runtime",
      message:
        "Removing the legacy application model gateway state from an earlier installation; this release no longer uses a model gateway.",
    });
    await stopModelGateway(instance, options.signal, dependencies);
  }
  await rm(descriptorFile(instance), { force: true });
}

export async function stopModelGateway(
  instance: Instance,
  signal: AbortSignal | undefined,
  dependencies: LegacyGatewayStopDependencies = {},
): Promise<void> {
  signal?.throwIfAborted();
  const owned = await readPrivate(gatewayStateFile(instance));
  if (owned) {
    await terminateLegacyPid(owned, root(instance), dependencies);
    await rm(gatewayStateFile(instance), { force: true });
  }
  await rm(descriptorFile(instance), { force: true });
}

/**
 * Best-effort retirement of a pre-direct-Pi Bifrost process left behind under
 * `<home>/runtime/localmodels` after an upgrade. Never signals unverified PIDs.
 */
export async function retireLegacyLocalmodelsGateway(
  home: string,
  signal?: AbortSignal,
  dependencies: LegacyGatewayStopDependencies = {},
): Promise<void> {
  signal?.throwIfAborted();
  const resolvedHome = path.resolve(home);
  const candidates = new Set<string>([
    path.join(resolvedHome, "runtime", "localmodels", "bifrost"),
  ]);
  const ownedFiles = new Set<string>([
    path.join(resolvedHome, "runtime", "localmodels", "tools", "owned.json"),
  ]);
  const legacyToolsDir = (
    await readPrivate(localmodelsLegacyToolsMarkerFile(resolvedHome)).catch(
      () => undefined,
    )
  )?.trim();
  if (legacyToolsDir && path.isAbsolute(legacyToolsDir)) {
    ownedFiles.add(path.join(path.normalize(legacyToolsDir), "owned.json"));
  }
  for (const ownedFile of ownedFiles) {
    const owned = (await readOwnedJson(ownedFile).catch(() => undefined)) as
      | { gateway?: { bifrost?: { app_dir?: unknown } } }
      | undefined;
    const appDir = owned?.gateway?.bifrost?.app_dir;
    if (typeof appDir === "string" && path.isAbsolute(appDir)) {
      candidates.add(path.normalize(appDir));
    }
  }
  for (const appDir of candidates) {
    signal?.throwIfAborted();
    const identityFile = path.join(appDir, "bifrost.pid.identity.json");
    const pidFile = path.join(appDir, "bifrost.pid");
    const identityRaw = await readOwnedText(identityFile).catch(
      () => undefined,
    );
    const pidRaw = await readOwnedText(pidFile).catch(() => undefined);
    const raw =
      identityRaw && parseLegacyPidRecord(identityRaw) ? identityRaw : pidRaw;
    if (!raw) continue;
    await terminateLegacyPid(raw, appDir, dependencies);
    await rm(identityFile, { force: true }).catch(() => undefined);
    await rm(pidFile, { force: true }).catch(() => undefined);
  }
}

/**
 * Best-effort retirement of a pre-direct-Pi foundations controller running
 * under `<home>/runtime/model-services` via its authenticated loopback stop
 * endpoint, working identically across macOS, Linux, and Windows even after
 * `localmodels foundations` has been removed from newer kits.
 */
export async function retireLegacyFoundationsController(
  home: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  signal?.throwIfAborted();
  const rootDir = path.join(path.resolve(home), "runtime", "model-services");
  const [configRaw, keyRaw] = await Promise.all([
    readPrivate(path.join(rootDir, "control.json")).catch(() => undefined),
    readPrivate(path.join(rootDir, "control.key")).catch(() => undefined),
  ]);
  if (!configRaw || !keyRaw) return;
  let port: unknown;
  let key: unknown;
  try {
    const config = JSON.parse(configRaw) as {
      schema?: unknown;
      port?: unknown;
    };
    if (config?.schema !== "localmodels.service-controller/v1") return;
    port = config.port;
    key = JSON.parse(keyRaw);
  } catch {
    return;
  }
  if (
    typeof port !== "number" ||
    !Number.isSafeInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof key !== "string" ||
    !key
  ) {
    return;
  }
  try {
    const requestSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(2_000)])
      : AbortSignal.timeout(2_000);
    await fetcher(`http://127.0.0.1:${port}/v1/controller/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: "{}",
      signal: requestSignal,
    });
  } catch {
    signal?.throwIfAborted();
  }
}
