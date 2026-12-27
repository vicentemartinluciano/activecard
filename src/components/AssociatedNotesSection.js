import Feather from "@expo/vector-icons/Feather";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { useReducedMotion } from "./useReducedMotion";
import { colors, font, spacing } from "../theme";

const NATIVE_DRIVER = Platform.OS !== "web";

function SectionChevron({ expanded, reducedMotion }) {
  const canAnimate = typeof Animated?.Value === "function";
  const progress = useRef(canAnimate ? new Animated.Value(expanded ? 1 : 0) : null).current;

  useEffect(() => {
    if (!canAnimate || !progress) return undefined;
    const toValue = expanded ? 1 : 0;
    if (reducedMotion || typeof Animated?.timing !== "function") {
      progress.setValue(toValue);
      return undefined;
    }
    const anim = Animated.timing(progress, {
      toValue,
      duration: 160,
      ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
      useNativeDriver: NATIVE_DRIVER,
    });
    anim.start();
    return () => anim.stop?.();
  }, [expanded, reducedMotion, canAnimate, progress]);

  if (!canAnimate || !Animated?.View) {
    return <Feather name={expanded ? "chevron-down" : "chevron-right"} size={14} color={colors.textMuted} />;
  }

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        transform: [{ rotate: progress.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "90deg"] }) }],
      }}
    >
      <Feather name="chevron-right" size={14} color={colors.textMuted} />
    </Animated.View>
  );
}

export default function AssociatedNotesSection({
  notes = [],
  title = "Notas",
  onOpenNote,
  onCreateNote,
}) {
  const [expanded, setExpanded] = useState(true);
  const reducedMotion = useReducedMotion();

  if (!notes.length) {
    if (!onCreateNote) return null;
    return (
      <View style={styles.container}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Nueva nota asociada"
          onPress={onCreateNote}
          style={({ pressed, hovered }) => [
            styles.ghostCreateRow,
            hovered && styles.rowHover,
            pressed && { opacity: 0.7 },
          ]}
        >
          <Feather name="plus" size={16} color={colors.textMuted} />
          <Text style={styles.ghostCreateText}>Nueva nota</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? "Plegar" : "Desplegar"} ${title}`}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
          style={styles.headerToggle}
        >
          <Text style={styles.headerLabel}>
            {title.toUpperCase()} · {notes.length}
          </Text>
          <SectionChevron expanded={expanded} reducedMotion={reducedMotion} />
        </Pressable>
        {onCreateNote ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Nueva nota asociada"
            onPress={onCreateNote}
            hitSlop={6}
            style={({ pressed, hovered }) => [
              styles.addGhost,
              hovered && styles.rowHover,
              pressed && { opacity: 0.7 },
            ]}
          >
            <Feather name="plus" size={14} color={colors.textMuted} />
            <Text style={styles.addGhostText}>Nueva</Text>
          </Pressable>
        ) : null}
      </View>

      {expanded ? (
        <View style={styles.list}>
          {notes.map((note) => {
            const originText =
              note.origin?.kind && note.origin.kind !== "direct" && note.origin.label
                ? note.origin.label
                : "";
            return (
              <Pressable
                key={note.id}
                accessibilityRole="button"
                accessibilityLabel={`Abrir nota ${note.title || "sin título"}`}
                onPress={() => onOpenNote?.(note.id)}
                style={({ pressed, hovered }) => [
                  styles.itemRow,
                  hovered && styles.rowHover,
                  pressed && { opacity: 0.75 },
                ]}
              >
                <Text style={styles.itemEmoji}>{note.icon || "📄"}</Text>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={styles.itemTitle} numberOfLines={1}>
                    {note.title?.trim() || "Sin título"}
                  </Text>
                  {note.description?.trim() ? (
                    <Text style={styles.itemDesc} numberOfLines={1}>
                      {note.description.trim()}
                    </Text>
                  ) : null}
                </View>
                {originText ? (
                  <Text style={styles.originTag} numberOfLines={1}>
                    {originText}
                  </Text>
                ) : null}
                <Feather name="chevron-right" size={15} color={colors.textMuted} style={{ opacity: 0.55 }} />
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 10,
    gap: 6,
  },
  ghostCreateRow: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    borderRadius: 8,
    alignSelf: "flex-start",
  },
  ghostCreateText: {
    ...font(500),
    fontSize: 14.5,
    color: colors.textMuted,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  headerToggle: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 4,
  },
  headerLabel: {
    ...font(600),
    fontSize: 12,
    letterSpacing: 0.7,
    color: colors.textMuted,
  },
  addGhost: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
  },
  addGhostText: {
    ...font(500),
    fontSize: 13.5,
    color: colors.textMuted,
  },
  list: {
    gap: 4,
  },
  itemRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  rowHover: {
    backgroundColor: colors.surfaceHigh,
  },
  itemEmoji: {
    fontSize: 18,
    lineHeight: 22,
    width: 22,
    textAlign: "center",
  },
  itemTitle: {
    ...font(500),
    color: colors.text,
    fontSize: 15,
  },
  itemDesc: {
    fontSize: 12.5,
    color: colors.textMuted,
    marginTop: 1,
  },
  originTag: {
    fontSize: 12.5,
    color: colors.textMuted,
    maxWidth: 120,
  },
});
