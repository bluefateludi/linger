// The app's one Live call. The provider sits above every screen, so a call
// keeps running while the Live screen is folded into the pill; the screen
// and the pill only show it. Levels change many times a second, so the state
// lives in a small store that only its readers subscribe to.
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { useOutbox } from "../chat/outbox-context";
import { useTeamHub } from "../state/queries";
import type { LiveLine } from "./live-turns";
import { startLive, type LiveRun, type LiveStatus } from "./live-run";
import { useHostSessions } from "./use-session-source";

export interface LiveCall {
  /** The computer the call started with; it never moves to another. */
  readonly hostId: string;
  readonly roomId: string;
  readonly agentId: string | undefined;
  readonly agentName: string | undefined;
  readonly status: LiveStatus;
  readonly error: string | undefined;
  readonly lines: readonly LiveLine[];
  readonly partial: string;
  readonly micLevel: number;
  readonly replyLevel: number;
  readonly muted: boolean;
}

export interface LiveControls {
  /** Starts a call in the Room unless one is already running. */
  start(input: {
    readonly roomId: string;
    readonly agentId: string | undefined;
    readonly agentName: string | undefined;
  }): void;
  /** Ends the call, after the turns it saved reach the computer. */
  end(): Promise<void>;
  setMuted(muted: boolean): void;
  subscribe(listener: () => void): () => void;
  current(): LiveCall | undefined;
}

const LiveContext = createContext<LiveControls | undefined>(undefined);

export function LiveProvider(props: { readonly children: ReactNode }) {
  const teamHub = useTeamHub();
  // The provider mounts before the active computer loads, so each call takes
  // the sessions of the computer it starts on, never one fixed at mount.
  const sessionsFor = useHostSessions();
  const outbox = useOutbox();
  const latestOutbox = useRef(outbox);
  useEffect(() => {
    latestOutbox.current = outbox;
  });
  const hostId = useRef(teamHub.hostId);
  hostId.current = teamHub.hostId;

  const controls = useMemo<LiveControls>(() => {
    let call: LiveCall | undefined;
    let run: LiveRun | undefined;
    const listeners = new Set<() => void>();
    const update = (change: Partial<LiveCall>) => {
      if (!call) return;
      call = { ...call, ...change };
      for (const listener of listeners) listener();
    };
    const clear = () => {
      call = undefined;
      run = undefined;
      for (const listener of listeners) listener();
    };
    return {
      start(input) {
        const host = hostId.current;
        if (call || !host) return;
        call = {
          ...input,
          hostId: host,
          status: "starting",
          error: undefined,
          lines: [],
          partial: "",
          micLevel: 0,
          replyLevel: 0,
          muted: false,
        };
        for (const listener of listeners) listener();
        const roomId = input.roomId;
        const started = startLive({
          roomId,
          hostId: host,
          sessions: sessionsFor(host),
          save: (turnId, text, marker) => {
            const key = `voice-mode:${turnId}`;
            void latestOutbox.current
              .send(roomId, text, [], { key, voiceLiveTurn: marker })
              .catch(() => undefined);
            return key;
          },
          settled: (keys, ms) => latestOutbox.current.settled(keys, ms),
          view: {
            status: (status) => update({ status }),
            error: (error) => update({ error }),
            lines: (lines) => update({ lines }),
            partial: (partial) => update({ partial }),
            micLevel: (micLevel) => update({ micLevel }),
            replyLevel: (replyLevel) => update({ replyLevel }),
            left: () => {
              if (run === started) clear();
            },
          },
        });
        run = started;
      },
      async end() {
        const current = run;
        if (!current) {
          clear();
          return;
        }
        await current.end();
        if (run === current) clear();
      },
      setMuted(muted) {
        run?.setMuted(muted);
        update({ muted });
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      current: () => call,
    };
  }, [sessionsFor]);

  // A call belongs to the computer it started with: switching computers, or
  // the provider going away, ends it.
  useEffect(() => {
    const call = controls.current();
    if (call && call.hostId !== teamHub.hostId) void controls.end();
  }, [controls, teamHub.hostId]);
  useEffect(() => {
    return () => void controls.end();
  }, [controls]);

  return (
    <LiveContext.Provider value={controls}>
      {props.children}
    </LiveContext.Provider>
  );
}

export function useLiveControls(): LiveControls {
  const controls = useContext(LiveContext);
  if (!controls) throw new Error("useLiveControls needs a LiveProvider");
  return controls;
}

/** The running call, re-rendering on every change. */
export function useLiveCall(): LiveCall | undefined {
  const controls = useLiveControls();
  return useSyncExternalStore(controls.subscribe, controls.current);
}
