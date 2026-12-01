// Live: a spoken conversation with a chat's Agent. The call itself runs in
// the LiveProvider (live-context.tsx); this screen shows it with subtitles
// and its controls, and Minimize folds it into the pill without ending it.
import { useKeepAwake } from "expo-keep-awake";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StatusBar, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import type { Message } from "../i18n/messages";
import { useTranslation } from "../i18n/use-translation";
import {
  useAnotherMe,
  useAnotherMeName,
  useDirectAgent,
  useTeamHub,
} from "../state/queries";
import { colors, night, radius, space, touchTarget, type } from "../theme";
import { thud, tick } from "../ui/haptics";
import { PressScale } from "../ui/press-scale";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { Button, EmptyState } from "../ui/controls";
import { Icon } from "../ui/icon";
import { useLiveCall, useLiveControls } from "./live-context";
import { LiveFace } from "./live-face";
import type { LiveStatus } from "./live-run";
import { voiceLiveMessages as m } from "./live-screen.messages";
import { Text } from "../ui/text";

const statusText: Record<LiveStatus, Message<string>> = {
  starting: m.starting,
  listening: m.listening,
  reconnecting: m.reconnecting,
  paused: m.paused,
  ending: m.ending,
};

export function LiveScreen(props: {
  readonly roomId?: string;
  /** Opened by the app itself; otherwise the Human confirms first. */
  readonly autoStart?: boolean;
}) {
  useKeepAwake();
  const { t } = useTranslation();
  const teamHub = useTeamHub();
  const anotherMe = useAnotherMe();
  const anotherMeName = useAnotherMeName();
  const controls = useLiveControls();
  const call = useLiveCall();
  // A running call is shown wherever it was opened from; otherwise Live talks
  // with the Agent of the chat it was opened in (a group's Live is Another Me).
  const roomId = call?.roomId ?? props.roomId ?? anotherMe.data?.room_id;
  const roomAgent = useDirectAgent(roomId);
  const agentName = call?.agentName ?? roomAgent?.display_name ?? anotherMeName;
  const agentId =
    call?.agentId ?? roomAgent?.id ?? anotherMe.data?.agent_actor_id;
  const status: LiveStatus = call?.status ?? "starting";
  const error = call?.error;
  const lines = call?.lines ?? [];
  const partial = call?.partial ?? "";
  const muted = call?.muted ?? false;
  const left = useRef(false);

  const leave = () => {
    if (left.current) return;
    left.current = true;
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const [confirmed, setConfirmed] = useState(!!props.autoStart || !!call);
  useEffect(() => {
    if (!roomId || !teamHub.hostId || !confirmed) return;
    controls.start({ roomId, agentId, agentName });
    // Only a new confirmation or Room starts a call; names may load later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmed, controls, roomId, teamHub.hostId]);

  // The call ended by itself (the computer ended Live, the microphone was
  // refused): the screen goes too.
  const hadCall = useRef(false);
  useEffect(() => {
    if (call) hadCall.current = true;
    else if (hadCall.current) leave();
  });

  const lastYou = [...lines].reverse().find((line) => line.speaker === "you");
  const lastLive = [...lines].reverse().find((line) => line.speaker === "live");
  const youText = partial || lastYou?.text || "";
  // Subtitles read in the order they were said: the Human's words go below
  // the reply only while they are newer than it.
  const youNewer =
    !!partial ||
    (lastYou !== undefined &&
      (lastLive === undefined ||
        lines.indexOf(lastYou) > lines.indexOf(lastLive)));

  const youBubble = (
    <View
      style={styles.youBubble}
      accessibilityLabel={t(m.you, { text: youText })}
    >
      <Text
        style={[styles.you, partial ? styles.youPartial : null]}
        numberOfLines={3}
      >
        {youText}
      </Text>
    </View>
  );

  if (!roomId)
    return (
      <SafeAreaView style={styles.waiting} edges={["top", "bottom"]}>
        <EmptyState
          title={
            teamHub.connected
              ? t(m.gettingReady, { name: anotherMeName ?? "Another Me" })
              : t(m.waitingForComputer)
          }
          busy={teamHub.connected && anotherMe.isPending}
        />
        <Button label={t(m.close)} variant="secondary" onPress={leave} />
      </SafeAreaView>
    );

  return (
    <SafeAreaView style={styles.screen} edges={["top", "bottom"]}>
      <StatusBar barStyle="light-content" />
      <ConfirmDialog
        visible={!confirmed}
        title={t(m.confirmTitle, { name: agentName ?? "Another Me" })}
        body={t(m.confirmBody)}
        confirmLabel={t(m.start)}
        onConfirm={() => setConfirmed(true)}
        onCancel={leave}
      />
      <View style={styles.header}>
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={t(m.minimize)}
          hitSlop={10}
          onPress={() => {
            tick();
            leave();
          }}
          scale={0.92}
          style={styles.minimize}
        >
          <Icon name="chevronDown" size={20} color={night.ink} />
        </PressScale>
        <View style={styles.headerCenter}>
          <Text
            style={styles.headerTitle}
            accessibilityRole="header"
            numberOfLines={1}
          >
            {agentName ?? t(m.live)}
          </Text>
          <Text style={styles.headerStatus} accessibilityLiveRegion="polite">
            {error
              ? t(m.stopped)
              : muted && status === "listening"
                ? t(m.muted)
                : t(statusText[status])}
          </Text>
        </View>
        <View style={styles.headerSide} />
      </View>
      <View style={styles.stage}>
        <LiveFace
          agentId={agentId}
          level={Math.max(
            muted ? 0 : (call?.micLevel ?? 0),
            call?.replyLevel ?? 0,
          )}
          replying={(call?.replyLevel ?? 0) > 0.02}
          dimmed={status !== "listening" || !!error}
        />
      </View>
      {/* The Agent speaks in large type on the left under its name; the
          Human's words sit in a quiet bubble on the right, as in the chat. */}
      <View style={styles.subtitles} accessibilityLiveRegion="polite">
        {youText && !youNewer ? youBubble : null}
        {lastLive ? (
          <View style={styles.replyBlock}>
            <Text style={styles.replyName}>{agentName ?? t(m.live)}</Text>
            <Text style={styles.reply} numberOfLines={6}>
              {lastLive.text}
            </Text>
          </View>
        ) : null}
        {youText && youNewer ? youBubble : null}
        {error ? (
          <Text style={styles.error} accessibilityRole="alert">
            {error}
          </Text>
        ) : null}
      </View>
      <View style={styles.controls}>
        {error ? null : (
          <PressScale
            accessibilityRole="button"
            accessibilityLabel={muted ? t(m.unmute) : t(m.mute)}
            disabled={status === "ending"}
            onPress={() => {
              tick();
              controls.setMuted(!muted);
            }}
            scale={0.94}
            style={[styles.round, muted && styles.roundOn]}
          >
            <Icon
              name={muted ? "micOff" : "mic"}
              size={24}
              color={muted ? night.canvas : night.ink}
            />
          </PressScale>
        )}
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={error ? t(m.close) : t(m.end)}
          accessibilityState={{ busy: status === "ending" && !error }}
          onPress={() => {
            if (!call) {
              leave();
              return;
            }
            thud();
            void controls.end().then(leave);
          }}
          scale={0.94}
          style={[styles.round, !error && styles.roundEnd]}
        >
          {status === "ending" && !error ? (
            <ActivityIndicator color={night.ink} />
          ) : (
            <Icon name="close" size={24} color={night.ink} />
          )}
        </PressScale>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: night.canvas,
    paddingHorizontal: space.xl,
    paddingBottom: space.lg,
  },
  waiting: {
    flex: 1,
    backgroundColor: colors.canvas,
    paddingHorizontal: space.xl,
    paddingBottom: space.lg,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: space.lg,
    gap: space.sm,
  },
  headerCenter: {
    flex: 1,
    alignItems: "center",
    gap: space.xs,
  },
  headerSide: {
    width: touchTarget,
  },
  minimize: {
    width: touchTarget,
    height: touchTarget,
    borderRadius: radius.pill,
    backgroundColor: night.fill,
    borderWidth: 1,
    borderColor: night.ring,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: { ...type.headline, color: night.ink },
  headerStatus: { ...type.small, color: night.muted },
  stage: { flex: 1, alignItems: "center", justifyContent: "center" },
  subtitles: { minHeight: 160, gap: space.lg, paddingBottom: space.xl },
  replyBlock: { gap: space.xs },
  replyName: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: colors.brand,
  },
  reply: { fontSize: 21, lineHeight: 29, color: night.ink },
  youBubble: {
    alignSelf: "flex-end",
    maxWidth: "85%",
    borderRadius: radius.xxl,
    borderBottomRightRadius: radius.sm,
    paddingHorizontal: space.md + 2,
    paddingVertical: space.sm,
    backgroundColor: night.fill,
  },
  you: { fontSize: 15, lineHeight: 22, color: night.body },
  youPartial: { color: night.faint },
  error: { fontSize: 15, color: night.danger, textAlign: "center" },
  controls: { flexDirection: "row", gap: space.xl, justifyContent: "center" },
  round: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: night.fill,
    alignItems: "center",
    justifyContent: "center",
  },
  roundOn: { backgroundColor: night.ink },
  roundEnd: { backgroundColor: colors.danger },
});
