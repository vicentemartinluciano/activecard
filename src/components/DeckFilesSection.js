import Feather from "@expo/vector-icons/Feather";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { MAX_DECK_FILES, formatFileSize } from "../lib/files";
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

function fileIconName(file) {
  if (file?.mime_type?.startsWith("image/")) return "image";
  if (file?.kind === "text" || file?.mime_type === "application/pdf") return "file-text";
  return "file";
}

function fileBadgeLabel(file) {
  const name = String(file?.name || "");
  const ext = name.includes(".") ? name.split(".").pop().toUpperCase() : "";
  if (ext && ext.length <= 5) return ext;
  if (file?.mime_type?.startsWith("image/")) return "IMG";
  return file?.kind === "text" ? "TXT" : "ARCHIVO";
}

export default function DeckFilesSection({
  files = [],
  maxFiles = MAX_DECK_FILES,
  busy = false,
  onAttach,
  onDelete,
}) {
  const [expanded, setExpanded] = useState(true);
  const reducedMotion = useReducedMotion();
  const full = files.length >= maxFiles;

  if (!files.length) {
    if (!onAttach) return null;
    return (
      <View style={styles.container}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Adjuntar archivo al mazo"
          disabled={busy}
          onPress={onAttach}
          style={({ pressed, hovered }) => [
            styles.ghostCreateRow,
            hovered && !busy && styles.rowHover,
            (pressed || busy) && { opacity: 0.7 },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={colors.accentText} />
          ) : (
            <Feather name="paperclip" size={15} color={colors.textMuted} />
          )}
          <Text style={styles.ghostCreateText}>
            {busy ? "Adjuntando archivo…" : "Adjuntar archivo al mazo"}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${expanded ? "Plegar" : "Desplegar"} Archivos`}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)}
          style={styles.headerToggle}
        >
          <Text style={styles.headerLabel}>
            ARCHIVOS · {files.length}/{maxFiles}
          </Text>
          <SectionChevron expanded={expanded} reducedMotion={reducedMotion} />
        </Pressable>
        {onAttach ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Adjuntar archivo al mazo"
            disabled={full || busy}
            onPress={onAttach}
            hitSlop={6}
            style={({ pressed, hovered }) => [
              styles.addGhost,
              hovered && !full && !busy && styles.rowHover,
              (full || busy) && { opacity: 0.4 },
              pressed && { opacity: 0.7 },
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={colors.accentText} />
            ) : (
              <Feather name="plus" size={14} color={colors.textMuted} />
            )}
            <Text style={styles.addGhostText}>Adjuntar</Text>
          </Pressable>
        ) : null}
      </View>

      {expanded ? (
        <View style={styles.list}>
          {files.map((file) => (
            <View key={file.id} style={styles.itemRow}>
              <View style={styles.iconWrap}>
                <Feather name={fileIconName(file)} size={16} color={colors.accentText} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.itemTitle} numberOfLines={1}>
                  {file.name}
                </Text>
                <Text style={styles.itemDesc} numberOfLines={1}>
                  {fileBadgeLabel(file)} · {formatFileSize(file.size_bytes)}
                </Text>
              </View>
              {onDelete ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Quitar archivo ${file.name}`}
                  onPress={() => onDelete(file)}
                  hitSlop={8}
                  style={({ pressed, hovered }) => [
                    styles.deleteBtn,
                    hovered && styles.deleteHover,
                    pressed && { opacity: 0.7 },
                  ]}
                >
                  <Feather name="trash-2" size={15} color={colors.textMuted} />
                </Pressable>
              ) : null}
            </View>
          ))}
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
  iconWrap: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: "rgba(70,104,232,0.12)",
    alignItems: "center",
    justifyContent: "center",
  },
  itemTitle: {
    ...font(500),
    color: colors.text,
    fontSize: 14.5,
  },
  itemDesc: {
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 1,
  },
  deleteBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  deleteHover: {
    backgroundColor: "rgba(224,99,105,0.14)",
  },
});
