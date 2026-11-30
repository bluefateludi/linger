import { describe, expect, it } from "vitest";

import type { PhoneSession } from "../session/session";
import { HostSessions } from "./host-sessions";

const session = (closed = false) => ({ closed }) as PhoneSession;

describe("HostSessions", () => {
  it("hands a call the session of a computer that loads after it asked", async () => {
    const sessions = new HostSessions();
    sessions.update(undefined, undefined);
    const waiting = sessions.forHost("h1")(new AbortController().signal);
    const open = session();
    sessions.update("h1", open);
    await expect(waiting).resolves.toBe(open);
  });

  it("never hands one computer's session to another computer's call", async () => {
    const sessions = new HostSessions();
    const first = session();
    sessions.update("h1", first);
    await expect(
      sessions.forHost("h1")(new AbortController().signal),
    ).resolves.toBe(first);

    const second = session();
    sessions.update("h2", second);
    const abort = new AbortController();
    const waiting = sessions.forHost("h1")(abort.signal);
    sessions.update("h2", session());
    abort.abort();
    await expect(waiting).rejects.toThrow("aborted");
    await expect(
      sessions.forHost("h2")(new AbortController().signal),
    ).resolves.not.toBe(first);
  });
});
