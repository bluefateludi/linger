// The recording's waveform: the room's loudness over the last few seconds,
// one bar per reading, newest on the right. Live shows a face that reacts to
// a conversation; a recording shows the sound it is keeping, as a recorder
// does. Paused or stopped, the bars settle to a flat line.
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import { colors, night } from "../theme";

const BARS = 40;
const HEIGHT = 64;

export function RecordWave(props: {
  /** 0 to 1: how loud the room is now. */
  readonly level: number;
  readonly active: boolean;
}) {
  const [bars, setBars] = useState<readonly number[]>(() =>
    Array.from({ length: BARS }, () => 0),
  );
  const latest = useRef(props.level);
  latest.current = props.active ? props.level : 0;

  // A fixed pace, not one bar per level update, so the wave scrolls evenly
  // however often the microphone reports.
  useEffect(() => {
    const timer = setInterval(() => {
      // Once the line is flat and stays flat, keep the same array so the
      // bars stop re-rendering.
      setBars((current) =>
        latest.current === 0 && current.every((value) => value === 0)
          ? current
          : [...current.slice(1), latest.current],
      );
    }, 80);
    return () => clearInterval(timer);
  }, []);

  return (
    <View
      style={styles.wave}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {bars.map((value, index) => (
        <View
          key={index}
          style={[
            styles.bar,
            {
              height: Math.max(3, Math.min(1, value * 4) * HEIGHT),
              backgroundColor: props.active ? colors.danger : night.ring,
              opacity: 0.35 + (index / BARS) * 0.65,
            },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wave: {
    height: HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  bar: { width: 3, borderRadius: 1.5 },
});
