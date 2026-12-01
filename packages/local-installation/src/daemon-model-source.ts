import { resolveDaemonExecutable } from "./daemon-executable.js";
import { runProcess } from "./process.js";

export interface DaemonModelSourceOptions {
  readonly daemonExecutable?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly input?: string;
  readonly run?: typeof runProcess;
}

/**
 * Delegates stateless model-source operations (`status`, `check`, `models`,
 * `apply`) to `linger-computer-daemon model-source ...`, avoiding Python and
 * Bifrost on BYOK and subscription paths. Returns `null` when no daemon
 * executable is available in this environment.
 */
export async function runDaemonModelSource(
  args: string[],
  options: DaemonModelSourceOptions = {},
): Promise<Awaited<ReturnType<typeof runProcess>> | null> {
  options.signal?.throwIfAborted();
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const daemon = options.run
    ? (options.daemonExecutable ?? env.LINGER_COMPUTER_DAEMON ?? null)
    : resolveDaemonExecutable(env, options.daemonExecutable, platform);
  if (!daemon) return null;

  const run = options.run ?? runProcess;
  return await run(daemon, ["model-source", ...args], {
    env,
    signal: options.signal,
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    ...(options.idleTimeoutMs === undefined
      ? {}
      : { idleTimeoutMs: options.idleTimeoutMs }),
    ...(options.input === undefined ? {} : { input: options.input }),
  });
}
