// The active computer's sessions, handed out per computer, kept apart from
// React so the rule is testable on its own.
import type { PhoneSession } from "../session/session";

export type SessionSource = (signal: AbortSignal) => Promise<PhoneSession>;

interface Waiter {
  readonly hostId: string;
  readonly wake: (session: PhoneSession) => void;
}

/**
 * The active computer's sessions, handed out per computer. A voice task
 * belongs to the computer it started with; after a switch, another
 * computer's session must never carry its audio or credential.
 */
export class HostSessions {
  #hostId: string | undefined;
  #session: PhoneSession | undefined;
  readonly #waiters = new Set<Waiter>();

  /** Records the active computer and its session, waking whoever waits for it. */
  update(hostId: string | undefined, session: PhoneSession | undefined): void {
    this.#hostId = hostId;
    this.#session = session;
    if (!hostId || !session || session.closed) return;
    for (const waiter of [...this.#waiters]) {
      if (waiter.hostId !== hostId) continue;
      this.#waiters.delete(waiter);
      waiter.wake(session);
    }
  }

  /** A source that only ever yields this computer's sessions. */
  forHost(hostId: string): SessionSource {
    return (signal) =>
      new Promise<PhoneSession>((resolve, reject) => {
        const open = this.#session;
        if (this.#hostId === hostId && open && !open.closed) {
          resolve(open);
          return;
        }
        if (signal.aborted) {
          reject(new Error("aborted"));
          return;
        }
        const waiter: Waiter = {
          hostId,
          wake: (next) => {
            signal.removeEventListener("abort", onAbort);
            resolve(next);
          },
        };
        const onAbort = () => {
          this.#waiters.delete(waiter);
          reject(new Error("aborted"));
        };
        this.#waiters.add(waiter);
        signal.addEventListener("abort", onAbort, { once: true });
      });
  }
}
