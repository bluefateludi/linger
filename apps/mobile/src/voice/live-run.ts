// One Live call: the phone publishes its microphone through the Voice
// Bridge, plays the live voice's reply and saves each turn as the browser
// does. It belongs to the app, not to the Live screen, so the Human can fold
// the screen into a pill and keep talking while reading the chat.
import type { VoiceLiveRuntimeEvent, VoiceLiveTurnMarker } from "../api/types";
import { t as translate } from "../i18n/language";
import { ensureMicrophonePermission, openSpeaker, type Speaker } from "./audio";
import { BridgeFailed } from "./bridge-client";
import { voiceLiveMessages as m } from "./live-screen.messages";
import { createLiveTurns, type LiveLine, type LiveTurns } from "./live-turns";
import type { SessionSource } from "./use-session-source";
import {
  describeVoiceError,
  openVoiceLink,
  type VoiceLink,
} from "./voice-link";

export type LiveStatus =
  | "starting"
  | "listening"
  | "reconnecting"
  | "paused"
  | "ending";

export interface LiveView {
  status(status: LiveStatus): void;
  error(message: string): void;
  lines(lines: readonly LiveLine[]): void;
  partial(text: string): void;
  micLevel(level: number): void;
  replyLevel(level: number): void;
  /** Live is over; leave the screen. */
  left(): void;
}

export interface LiveRun {
  end(): Promise<void>;
  setMuted(muted: boolean): void;
}

/** How long ending waits for the turns it saved to reach the computer. */
const SAVE_WAIT_MS = 10_000;

export function startLive(input: {
  readonly roomId: string;
  readonly hostId: string;
  readonly sessions: SessionSource;
  /** Saves one turn through the outbox and returns its key. */
  save(
    turnId: string,
    text: string,
    marker: VoiceLiveTurnMarker | undefined,
  ): string;
  settled(keys: readonly string[], timeoutMs: number): Promise<void>;
  readonly view: LiveView;
}): LiveRun {
  const { view } = input;
  const abort = new AbortController();
  const saved: string[] = [];
  let link: VoiceLink | undefined;
  let speaker: Speaker | undefined;
  let turns: LiveTurns | undefined;
  let activity = false;
  let ready = false;
  let ending: Promise<void> | undefined;

  // Assigned below; end() waits for the start so nothing it opened leaks.
  let startup: Promise<void> = Promise.resolve();
  const end = () => {
    ending ??= (async () => {
      view.status("ending");
      abort.abort();
      await startup;
      await link?.microphone.stop().catch(() => []);
      await speaker?.close();
      // Turns still waiting are saved now, as whatever they became.
      turns?.dispose();
      await input.settled(saved, SAVE_WAIT_MS);
      await link?.close().catch(() => undefined);
    })();
    return ending;
  };
  const fail = (message: string) => {
    view.error(message);
    void end();
  };

  startup = (async () => {
    if (!(await ensureMicrophonePermission())) {
      view.left();
      return;
    }
    try {
      link = await openVoiceLink({
        purpose: "chat_live",
        roomId: input.roomId,
        hostId: input.hostId,
        sessions: input.sessions,
        signal: abort.signal,
        activity: () => activity,
        listener: {
          live: (payload) => {
            activity = true;
            turns?.receive(payload as VoiceLiveRuntimeEvent);
          },
          replyAudio: (pcm) => speaker?.play(pcm),
          connection: (state) => {
            if (ready && !ending)
              view.status(state === "connected" ? "listening" : "reconnecting");
          },
          failed: (code) => fail(describeVoiceError(new BridgeFailed(code))),
        },
        microphone: {
          onLevel: view.micLevel,
          onInterruption: (state) => {
            if (state === "began") speaker?.clear();
            if (ready && !ending)
              view.status(state === "began" ? "paused" : "listening");
          },
        },
      });
      const opened = link;
      if (abort.signal.aborted) return;
      // The audio session the microphone configured carries the reply too,
      // so the speaker opens after it.
      speaker = await openSpeaker(view.replyLevel);
      turns = createLiveTurns({
        voiceSessionId: opened.voice.id,
        send: (event) => opened.bridge.sendLive({ ...event }),
        save: (turnId, text, marker) => {
          saved.push(input.save(turnId, text, marker));
        },
        onTranscript: view.lines,
        onPartial: view.partial,
        interrupt: () => speaker?.clear(),
        end: () => void end().then(view.left),
        failed: (code) => fail(translate(m.liveStopped, { code })),
      });
      if (ending) return;
      await opened.ready;
      opened.bridge.release();
      ready = true;
      if (!ending) view.status("listening");
    } catch (error) {
      if (!abort.signal.aborted) fail(describeVoiceError(error));
    }
  })();

  return { end, setMuted: (muted) => link?.microphone.setMuted(muted) };
}
