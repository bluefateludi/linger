// What a chat shows before its messages arrive: quiet bubble shapes where
// the conversation will be, and one small line saying what it waits for,
// instead of a spinner or a heading in the middle of an empty screen.
import { StyleSheet, View } from "react-native";

import { colors, radius, space, type } from "../theme";
import { Text } from "../ui/text";

const SHAPES: readonly {
  readonly mine: boolean;
  readonly width: `${number}%`;
}[] = [
  { mine: false, width: "62%" },
  { mine: true, width: "44%" },
  { mine: false, width: "74%" },
  { mine: true, width: "52%" },
];

export function ChatSkeleton(props: { readonly caption?: string }) {
  return (
    <View style={styles.screen} accessibilityLabel={props.caption}>
      <View style={styles.list}>
        {SHAPES.map((shape, index) => (
          <View
            key={index}
            style={[
              styles.bubble,
              shape.mine ? styles.mine : styles.other,
              { width: shape.width },
            ]}
          />
        ))}
      </View>
      {props.caption ? (
        <Text style={[type.small, styles.caption]} numberOfLines={1}>
          {props.caption}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: "flex-end" },
  list: { paddingHorizontal: space.lg, gap: space.md },
  bubble: { height: 40, borderRadius: radius.xl },
  mine: { alignSelf: "flex-end", backgroundColor: colors.sidebarMuted },
  other: { alignSelf: "flex-start", backgroundColor: colors.surfaceSoft },
  caption: {
    textAlign: "center",
    color: colors.muted,
    paddingVertical: space.lg,
  },
});
