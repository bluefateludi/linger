// Calm, zero-jump loading placeholders for chat screens: a breathing stage
// header (matching AgentStage's exact geometry), realistic Agent/Human message
// shapes, a quiet status pill when waiting on the computer, and an optional
// resting composer shell before the Room ID arrives.
import { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

import { colors, radius, shadow, space, type } from "../theme";
import { useReducedMotion } from "../ui/motion";
import { SidebarButton } from "../ui/sidebar-button";
import { Text } from "../ui/text";

/** Gentle breathing opacity shared by skeleton shapes; still under Reduce Motion. */
function useSkeletonPulse(): Animated.Value {
  const opacity = useRef(new Animated.Value(1)).current;
  const reduced = useReducedMotion();
  useEffect(() => {
    if (reduced) {
      opacity.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.45,
          duration: 750,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 750,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [opacity, reduced]);
  return opacity;
}

/**
 * Placeholder header while Another Me or a Room's details are still loading,
 * sized to AgentStage so real content lands without jumping.
 */
export function StageSkeleton() {
  const opacity = useSkeletonPulse();
  return (
    <View>
      <View style={styles.bar}>
        <SidebarButton />
      </View>
      <Animated.View
        style={[styles.stage, { opacity }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View style={styles.avatar} />
        <View style={styles.stageName} />
        <View style={styles.stageSlot}>
          <View style={styles.stageSubtitle} />
        </View>
      </Animated.View>
    </View>
  );
}

interface SkeletonRow {
  readonly mine: boolean;
  readonly width: `${number}%`;
  readonly lines?: readonly `${number}%`[];
}

const ROWS: readonly SkeletonRow[] = [
  { mine: false, width: "76%", lines: ["88%", "54%"] },
  { mine: true, width: "44%" },
  { mine: false, width: "84%", lines: ["92%", "76%", "42%"] },
  { mine: true, width: "54%" },
];

export function ChatSkeleton(props: {
  readonly caption?: string;
  readonly showComposer?: boolean;
}) {
  const opacity = useSkeletonPulse();
  return (
    <View style={styles.screen} accessibilityLabel={props.caption}>
      <Animated.View
        style={[styles.list, { opacity }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {ROWS.map((row, index) =>
          row.mine ? (
            <View key={index} style={[styles.mine, { width: row.width }]} />
          ) : (
            <View key={index} style={[styles.agent, { width: row.width }]}>
              {(row.lines ?? []).map((lineWidth, lineIndex) => (
                <View
                  key={lineIndex}
                  style={[styles.line, { width: lineWidth }]}
                />
              ))}
            </View>
          ),
        )}
      </Animated.View>
      {props.caption ? (
        <View style={styles.captionWrap} accessibilityLiveRegion="polite">
          <View style={styles.captionPill}>
            <Animated.View style={[styles.captionDot, { opacity }]} />
            <Text style={[type.small, styles.captionText]} numberOfLines={1}>
              {props.caption}
            </Text>
          </View>
        </View>
      ) : (
        <View style={styles.bottomPad} />
      )}
      {props.showComposer ? (
        <View
          style={styles.composerWrap}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <View style={styles.composerDock}>
            <View style={styles.composerCircle} />
            <Animated.View style={[styles.composerBar, { opacity }]} />
            <View style={styles.composerCircle} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 52,
    paddingRight: space.md,
  },
  stage: { alignItems: "center", paddingBottom: space.lg, gap: 2 },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 14,
    backgroundColor: colors.sidebarMuted,
  },
  stageName: {
    width: 96,
    height: 16,
    borderRadius: radius.pill,
    backgroundColor: colors.sidebarMuted,
    marginTop: space.sm + 3,
    marginBottom: 3,
  },
  stageSlot: { height: 28, justifyContent: "center" },
  stageSubtitle: {
    width: 128,
    height: 11,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSoft,
  },
  screen: { flex: 1, justifyContent: "flex-end" },
  list: { paddingHorizontal: space.lg, gap: space.md },
  agent: {
    alignSelf: "flex-start",
    backgroundColor: colors.agentBubble,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    gap: space.sm,
  },
  line: {
    height: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.sidebarMuted,
  },
  mine: {
    alignSelf: "flex-end",
    height: 38,
    borderRadius: radius.xxl,
    borderBottomRightRadius: radius.sm,
    backgroundColor: colors.sidebarMuted,
  },
  captionWrap: { alignItems: "center", paddingVertical: space.md },
  captionPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSoft,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    maxWidth: "86%",
  },
  captionDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.brand,
  },
  captionText: { color: colors.secondary, flexShrink: 1 },
  bottomPad: { height: space.md },
  composerWrap: {
    paddingHorizontal: space.md,
    paddingTop: space.xs,
    paddingBottom: space.sm,
  },
  composerDock: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.xxl,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    ...shadow.md,
  },
  composerCircle: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSoft,
  },
  composerBar: {
    flex: 1,
    height: 12,
    maxWidth: 140,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceSoft,
    marginRight: "auto",
  },
});
