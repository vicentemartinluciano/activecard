// Slider custom (sin dependencias nativas). Track + relleno + arrastre/tap con
// Pan de react-native-gesture-handler (funciona en Android y web).
//
// Nació como slider de prioridad 0-100 en pasos de 5, y por eso esos son los
// defaults: los llamados viejos siguen andando sin tocar nada. Con min/max/step
// y formatLabel sirve también para los topes diarios, que tienen otro rango y
// no muestran "Pausado".

import { useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

import { colors, font, spacing, tabular } from "../theme";

const defaultLabel = (v) => (v === 0 ? "Pausado" : `${v}%`);

function triggerStepHaptic() {
  if (Platform.OS === "web") return;
  try {
    const Haptics = require("expo-haptics");
    Haptics?.selectionAsync?.().catch?.(() => {});
  } catch {
    // Opcional en entornos sin módulo nativo.
  }
}

export default function PercentSlider({
  value,
  onChange,
  min = 0,
  max = 100,
  step = 5,
  formatLabel = defaultLabel,
  accessibilityLabel = "Ajustar valor",
}) {
  const [width, setWidth] = useState(0);
  const [dragPct, setDragPct] = useState(null); // preview mientras se arrastra
  const [dragging, setDragging] = useState(false);
  const [focused, setFocused] = useState(false);
  const lastStepRef = useRef(value);
  const pct = dragPct != null ? dragPct : value;
  const ratio = max > min ? (pct - min) / (max - min) : 0;

  const pctFromX = (x) => {
    if (!width) return value;
    const raw = min + Math.max(0, Math.min(1, x / width)) * (max - min);
    return Math.max(min, Math.min(max, Math.round(raw / step) * step));
  };

  const applyStep = (next) => {
    const clamped = Math.max(min, Math.min(max, next));
    if (clamped !== value) {
      triggerStepHaptic();
      onChange?.(clamped);
    }
  };

  const handleAccessibilityAction = (event) => {
    const action = event?.nativeEvent?.actionName;
    if (action === "increment") applyStep(value + step);
    else if (action === "decrement") applyStep(value - step);
  };

  const handleKeyDown = (event) => {
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      applyStep(value + step);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      applyStep(value - step);
    } else if (event.key === "Home") {
      event.preventDefault();
      applyStep(min);
    } else if (event.key === "End") {
      event.preventDefault();
      applyStep(max);
    }
  };

  const pan = Gesture.Pan()
    .runOnJS(true)
    .minDistance(0)
    .onBegin((e) => {
      const next = pctFromX(e.x);
      lastStepRef.current = next;
      setDragging(true);
      setDragPct((prev) => (prev === next ? prev : next));
    })
    .onUpdate((e) => {
      const next = pctFromX(e.x);
      if (next !== lastStepRef.current) {
        lastStepRef.current = next;
        triggerStepHaptic();
      }
      setDragPct((prev) => (prev === next ? prev : next));
    })
    .onFinalize((e) => {
      const p = pctFromX(e.x);
      setDragging(false);
      setDragPct(null);
      if (p !== value) onChange?.(p);
    });

  return (
    <View style={styles.row}>
      <GestureDetector gesture={pan}>
        <View
          accessible
          focusable
          accessibilityRole="adjustable"
          accessibilityLabel={accessibilityLabel}
          accessibilityValue={{ min, max, now: pct, text: formatLabel(pct) }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={handleAccessibilityAction}
          onFocus={(event) => setFocused(!!event?.currentTarget?.matches?.(":focus-visible"))}
          onBlur={() => setFocused(false)}
          {...(Platform.OS === "web" ? { tabIndex: 0, onKeyDown: handleKeyDown } : {})}
          style={[styles.touchArea, Platform.OS === "web" && focused && styles.focusRing]}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        >
          <View style={styles.track}>
            <View
              style={[
                styles.fill,
                { width: `${ratio * 100}%` },
                pct === 0 && { backgroundColor: colors.textMuted },
              ]}
            />
          </View>
          <View
            pointerEvents="none"
            style={[
              styles.thumb,
              { left: `${ratio * 100}%`, transform: [{ scale: dragging ? 1.18 : 1 }] },
            ]}
          />
        </View>
      </GestureDetector>
      <Text style={[styles.label, pct === 0 && { color: colors.textMuted }]}>
        {formatLabel(pct)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  touchArea: {
    flex: 1,
    height: 44,
    justifyContent: "center",
    borderRadius: 8,
  },
  focusRing: {
    outlineStyle: "solid",
    outlineWidth: 2,
    outlineColor: colors.accentText,
    outlineOffset: 2,
  },
  track: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.surfaceHigh,
    overflow: "hidden",
  },
  fill: {
    height: "100%",
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  thumb: {
    position: "absolute",
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.text,
    marginLeft: -9,
    top: 13,
  },
  label: {
    color: colors.accentText,
    fontSize: 14,
    ...font(700),
    ...tabular,
    width: 64,
    textAlign: "right",
  },
});
