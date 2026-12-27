import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Switch, View } from "react-native";

import { colors, radius } from "../theme";
import { useReducedMotion } from "./useReducedMotion";

const NATIVE_DRIVER = Platform.OS !== "web";
const TRACK_WIDTH = 46;
const TRACK_HEIGHT = 26;
const THUMB_SIZE = 20;
const TRAVEL = TRACK_WIDTH - THUMB_SIZE - 6; // 3px padding por lado

function triggerSelectionHaptic() {
  if (Platform.OS === "web") return;
  try {
    const Haptics = require("expo-haptics");
    Haptics?.selectionAsync?.().catch?.(() => {});
  } catch {
    // Opcional en entornos sin módulo nativo.
  }
}

/**
 * Toggle táctil con "squash & stretch" en GPU (translateX + scaleX/scaleY).
 * Mantiene compatibilidad de props con <Switch> y cae al Switch nativo cuando
 * corre bajo mocks minimalistas de Jest que no definen Animated.Value.
 */
export default function SquashSwitch({
  value = false,
  onValueChange,
  disabled = false,
  accessibilityLabel,
  trackColor,
  thumbColor,
}) {
  const reducedMotion = useReducedMotion();
  const [focused, setFocused] = useState(false);
  const canAnimate = typeof Animated?.Value === "function";

  const progress = useRef(canAnimate ? new Animated.Value(value ? 1 : 0) : null).current;
  const squash = useRef(canAnimate ? new Animated.Value(0) : null).current;
  const didMount = useRef(false);

  useEffect(() => {
    if (!canAnimate || !progress || !squash) return undefined;
    const target = value ? 1 : 0;
    if (!didMount.current) {
      didMount.current = true;
      progress.setValue(target);
      squash.setValue(0);
      return undefined;
    }
    if (reducedMotion || typeof Animated?.timing !== "function") {
      progress.setValue(target);
      squash.setValue(0);
      return undefined;
    }
    const move = Animated.timing(progress, {
      toValue: target,
      duration: 180,
      ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
      useNativeDriver: NATIVE_DRIVER,
    });
    const pulse =
      typeof Animated.sequence === "function"
        ? Animated.sequence([
            Animated.timing(squash, {
              toValue: 1,
              duration: 75,
              ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
              useNativeDriver: NATIVE_DRIVER,
            }),
            Animated.timing(squash, {
              toValue: 0,
              duration: 105,
              ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
              useNativeDriver: NATIVE_DRIVER,
            }),
          ])
        : null;
    const run =
      pulse && typeof Animated.parallel === "function"
        ? Animated.parallel([move, pulse])
        : move;
    run.start();
    return () => run.stop?.();
  }, [value, reducedMotion, canAnimate, progress, squash]);

  if (!canAnimate || !Animated?.View) {
    return (
      <Switch
        accessibilityLabel={accessibilityLabel}
        value={!!value}
        onValueChange={onValueChange}
        disabled={disabled}
        trackColor={trackColor}
        thumbColor={thumbColor}
      />
    );
  }

  const toggle = () => {
    if (disabled) return;
    triggerSelectionHaptic();
    onValueChange?.(!value);
  };

  const translateX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, TRAVEL],
  });
  const scaleX = squash.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.24],
  });
  const scaleY = squash.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.86],
  });

  const activeTrack = trackColor?.true || colors.accentSoft;
  const inactiveTrack = trackColor?.false || colors.surfaceHigh;
  const activeThumb = thumbColor || colors.accentText;
  const inactiveThumb = colors.textMuted;

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: !!value, disabled: !!disabled }}
      {...(Platform.OS === "web" ? { "aria-checked": !!value, "aria-disabled": !!disabled } : {})}
      disabled={disabled}
      onPress={toggle}
      onFocus={(event) => setFocused(!!event.currentTarget?.matches?.(":focus-visible"))}
      onBlur={() => setFocused(false)}
      onPointerDown={() => setFocused(false)}
      style={({ pressed }) => [
        styles.hitTarget,
        disabled && { opacity: 0.45 },
        pressed && !disabled && { opacity: 0.88 },
      ]}
    >
      <View
        pointerEvents="none"
        style={[
          styles.track,
          {
            backgroundColor: value ? activeTrack : inactiveTrack,
            borderColor: value ? "rgba(155,180,255,0.45)" : colors.cardBorder,
          },
          Platform.OS === "web" && focused && styles.focusRing,
        ]}
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.thumb,
            {
              backgroundColor: value ? activeThumb : inactiveThumb,
              transform: [{ translateX }, { scaleX }, { scaleY }],
            },
          ]}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  hitTarget: {
    minWidth: 52,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: radius.pill,
    borderWidth: 1,
    paddingHorizontal: 2,
    justifyContent: "center",
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
  },
  focusRing: {
    outlineStyle: "solid",
    outlineWidth: 2,
    outlineColor: colors.accentText,
    outlineOffset: 3,
  },
});
