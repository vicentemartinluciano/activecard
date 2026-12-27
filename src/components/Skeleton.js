// Caja fantasma con shimmer de opacidad para estados de carga.
import { useEffect, useRef, useState } from "react";
import { Animated, Platform } from "react-native";

import { useReducedMotion } from "./useReducedMotion";
import { colors, radius } from "../theme";

const NATIVE_DRIVER = Platform.OS !== "web";

export default function Skeleton({ height = 16, delayMs = 0, style }) {
  const reducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(delayMs <= 0);
  const opacity = useRef(new Animated.Value(delayMs > 0 ? 0 : 0.35)).current;

  useEffect(() => {
    if (delayMs <= 0) {
      setVisible(true);
      return undefined;
    }
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);

  useEffect(() => {
    if (!visible) {
      opacity.setValue(0);
      return undefined;
    }
    if (reducedMotion || typeof Animated?.loop !== "function" || typeof Animated?.timing !== "function") {
      opacity.setValue(0.45);
      return undefined;
    }
    opacity.setValue(0.35);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.65, duration: 700, useNativeDriver: NATIVE_DRIVER }),
        Animated.timing(opacity, { toValue: 0.35, duration: 700, useNativeDriver: NATIVE_DRIVER }),
      ])
    );
    loop.start();
    return () => loop.stop?.();
  }, [opacity, visible, reducedMotion]);

  return (
    <Animated.View
      accessible={false}
      pointerEvents="none"
      style={[{ height, borderRadius: radius.md, backgroundColor: colors.surfaceHigh, opacity }, style]}
    />
  );
}
