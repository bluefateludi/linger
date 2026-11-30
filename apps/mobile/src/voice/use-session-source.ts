// Voice outlives a single session: when the connection manager reconnects,
// the Bridge stream and the events stream resume on the next session. These
// hooks hand them the open session of their computer, or wait for the next.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useComputer } from "../computer/computer-context";
import { HostSessions, type SessionSource } from "./host-sessions";

export type { SessionSource } from "./host-sessions";

/** Session sources for any computer, resolved when the call starts. */
export function useHostSessions(): (hostId: string) => SessionSource {
  const { session, active } = useComputer();
  const hostId = active?.hostId;
  const [current] = useState(() => new HostSessions());
  useEffect(() => {
    current.update(hostId, session);
  }, [current, hostId, session]);
  return useCallback((host: string) => current.forHost(host), [current]);
}

/** Sessions of the computer that was active when the caller mounted. */
export function useSessionSource(): SessionSource {
  const { active } = useComputer();
  const forHost = useHostSessions();
  const hostId = useRef(active?.hostId);
  return useMemo(() => forHost(hostId.current ?? ""), [forHost]);
}
