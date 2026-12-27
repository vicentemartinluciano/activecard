import Feather from "@expo/vector-icons/Feather";
import { useContext, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, View } from "react-native";
import { colors } from "../theme";
import { StudyInteractionContext } from "./StudyInteractionContext";
import { useReducedMotion } from "./useReducedMotion";

const NATIVE_DRIVER = Platform.OS !== "web";

export default function RichToggle({ title, children, arrowOffset = 0 }) {
  const [open, setOpen] = useState(false);
  const reducedMotion = useReducedMotion();
  const interactionRef = useContext(StudyInteractionContext);
  const canAnimate = typeof Animated?.Value === "function";
  const progress = useRef(canAnimate ? new Animated.Value(0) : null).current;

  useEffect(() => {
    if (!canAnimate || !progress) return undefined;
    const toValue = open ? 1 : 0;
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
  }, [open, reducedMotion, canAnimate, progress]);

  const guard = (active) => {
    if (!interactionRef) return;
    interactionRef.current = active;
    interactionRef.suppressFlipUntil = Date.now() + 400;
  };
  return (
    <View style={styles.block}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
        accessibilityHint={open ? "Contraer contenido" : "Expandir contenido"}
        onTouchStart={() => guard(true)} onTouchEnd={() => guard(false)} onTouchCancel={() => guard(false)}
        onPress={(event) => { event.stopPropagation(); guard(false); setOpen((value) => !value); }}
        style={({ pressed }) => [styles.title, pressed && styles.pressed]}>
        {canAnimate && Animated?.View ? (
          <Animated.View
            style={[
              styles.arrow,
              {
                marginTop: arrowOffset,
                transform: [
                  {
                    rotate: progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: ["0deg", "90deg"],
                    }),
                  },
                ],
              },
            ]}
            pointerEvents="none"
          >
            <Feather name="chevron-right" size={15} color={colors.textMuted} />
          </Animated.View>
        ) : (
          <View style={[styles.arrow, { marginTop: arrowOffset }]} pointerEvents="none">
            <Feather name={open ? "chevron-down" : "chevron-right"} size={15} color={colors.textMuted} />
          </View>
        )}
        <View style={styles.text}>{title}</View>
      </Pressable>
      {open && (
        canAnimate && Animated?.View ? (
          <Animated.View
            style={[
              styles.content,
              {
                opacity: progress,
                transform: [
                  {
                    translateY: progress.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-4, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            {children}
          </Animated.View>
        ) : (
          <View style={styles.content}>{children}</View>
        )
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginVertical: 5, width: "100%" },
  title: { minHeight: 44, flexDirection: "row", alignItems: "flex-start", paddingVertical: 10, borderRadius: 4 },
  pressed: { backgroundColor: "#FFFFFF08" },
  arrow: { width: 20, minHeight: 24, justifyContent: "center", alignItems: "center", opacity: 0.4 },
  text: { flex: 1 },
  content: { paddingLeft: 20, paddingTop: 2, paddingBottom: 4 },
});
