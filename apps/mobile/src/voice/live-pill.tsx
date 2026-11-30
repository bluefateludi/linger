// A Live call folded away: a dark pill floating under the status bar on
// every screen but Live itself. Tapping it opens Live again; its End button
// ends the call without opening it.
import { router, usePathname } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useTranslation } from "../i18n/use-translation";
import { colors, night, radius, shadow, space, type } from "../theme";
import { AgentAvatar } from "../ui/avatar";
import { thud } from "../ui/haptics";
import { Icon } from "../ui/icon";
import { PressScale } from "../ui/press-scale";
import { Text } from "../ui/text";
import { useLiveCall, useLiveControls } from "./live-context";
import { voiceLiveMessages as m } from "./live-screen.messages";

export function LivePill() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const call = useLiveCall();
  const controls = useLiveControls();
  if (!call || pathname === "/voice/live") return null;
  const name = call.agentName ?? t(m.live);
  const speaking = Math.max(call.muted ? 0 : call.micLevel, call.replyLevel);
  const ending = call.status === "ending";
  return (
    <View
      pointerEvents="box-none"
      style={[styles.layer, { top: insets.top + space.xs }]}
    >
      <PressScale
        accessibilityRole="button"
        accessibilityLabel={t(m.pill, { name })}
        onPress={() =>
          router.push({
            pathname: "/voice/[mode]",
            params: { mode: "live", roomId: call.roomId },
          })
        }
        style={styles.pill}
      >
        {call.agentId ? <AgentAvatar actorId={call.agentId} size={24} /> : null}
        <View style={styles.text}>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
        </View>
        {/* The dot swells with whoever is speaking, as the face does. */}
        <View
          style={[
            styles.dot,
            call.muted && styles.dotMuted,
            { transform: [{ scale: 1 + Math.min(speaking, 1) * 0.8 }] },
          ]}
        />
        <PressScale
          accessibilityRole="button"
          accessibilityLabel={t(m.end)}
          disabled={ending}
          hitSlop={8}
          onPress={() => {
            thud();
            void controls.end();
          }}
          scale={0.9}
          style={styles.end}
        >
          {ending ? (
            <ActivityIndicator color={night.ink} size="small" />
          ) : (
            <Icon name="close" size={16} color={night.ink} />
          )}
        </PressScale>
      </PressScale>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: 40,
    maxWidth: 280,
    paddingLeft: space.sm,
    paddingRight: space.xs,
    borderRadius: radius.pill,
    backgroundColor: night.canvas,
    ...shadow.md,
  },
  text: { flexShrink: 1 },
  name: { ...type.small, color: night.ink, fontWeight: "600" },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.success,
  },
  dotMuted: { backgroundColor: night.muted },
  end: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.danger,
  },
});
