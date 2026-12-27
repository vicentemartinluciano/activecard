// Sección plegable para Ajustes: cabecera siempre visible (ícono + título +
// resumen de una línea) y cuerpo que se abre al tocarla.
//
// El resumen existe para que plegado siga diciendo algo útil ("40 repasos · 15
// nuevas"): una sección cerrada que no informa nada es solo una puerta más.

import Feather from "@expo/vector-icons/Feather";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { Card } from "./ui";
import { useReducedMotion } from "./useReducedMotion";
import { colors, font, radius, spacing, type } from "../theme";

const NATIVE_DRIVER = Platform.OS !== "web";

function AnimatedChevron({ open, reducedMotion }) {
  const canAnimate = typeof Animated?.Value === "function";
  const progress = useRef(canAnimate ? new Animated.Value(open ? 1 : 0) : null).current;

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

  if (!canAnimate || !Animated?.View) {
    return (
      <Feather
        name={open ? "chevron-down" : "chevron-right"}
        size={18}
        color={colors.textMuted}
      />
    );
  }

  return (
    <Animated.View
      pointerEvents="none"
      style={{
        transform: [
          {
            rotate: progress.interpolate({
              inputRange: [0, 1],
              outputRange: ["0deg", "90deg"],
            }),
          },
        ],
      }}
    >
      <Feather name="chevron-right" size={18} color={colors.textMuted} />
    </Animated.View>
  );
}

function RevealBody({ children, reducedMotion, animateOnMount, style }) {
  const canAnimate = typeof Animated?.Value === "function";
  const progress = useRef(canAnimate ? new Animated.Value(animateOnMount && !reducedMotion ? 0 : 1) : null).current;

  useEffect(() => {
    if (!canAnimate || !progress) return undefined;
    if (!animateOnMount || reducedMotion || typeof Animated?.timing !== "function") {
      progress.setValue(1);
      return undefined;
    }
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: 160,
      ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
      useNativeDriver: NATIVE_DRIVER,
    });
    anim.start();
    return () => anim.stop?.();
  }, [animateOnMount, reducedMotion, canAnimate, progress]);

  if (!canAnimate || !Animated?.View) {
    return <View style={style}>{children}</View>;
  }

  return (
    <Animated.View
      style={[
        style,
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
  );
}

export default function Collapsible({ icon, title, summary, defaultOpen = false, children, open: controlledOpen, onToggle, triggerHidden = false }) {
  const [internalOpen, setOpen] = useState(defaultOpen);
  const [focused, setFocused] = useState(false);
  const reducedMotion = useReducedMotion();
  const open = controlledOpen ?? internalOpen;
  const didToggleRef = useRef(false);

  const toggle = () => {
    didToggleRef.current = true;
    if (onToggle) onToggle();
    else setOpen((o) => !o);
  };

  if (triggerHidden) {
    return Platform.OS === "web" ? (
      <div
        aria-hidden={!open}
        inert={!open}
        style={{
          display: "grid",
          gridTemplateRows: open ? "1fr" : "0fr",
          opacity: open ? 1 : 0,
          transition: reducedMotion ? "none" : "grid-template-rows 180ms cubic-bezier(0.23, 1, 0.32, 1), opacity 160ms ease",
        }}
      >
        <div style={{ minHeight: 0, overflow: "hidden" }}><Card style={{ gap: spacing.md }}>{children}</Card></div>
      </div>
    ) : open ? (
      <RevealBody reducedMotion={reducedMotion} animateOnMount>
        <Card style={{ gap: spacing.md }}>{children}</Card>
      </RevealBody>
    ) : null;
  }

  return (
    <Card style={{ gap: 0 }}>
      <Pressable
        onPress={toggle}
        onFocus={(event) => setFocused(!!event.currentTarget?.matches?.(":focus-visible"))}
        onBlur={() => setFocused(false)}
        onPointerDown={() => setFocused(false)}
        style={({ pressed, hovered }) => [
          styles.head,
          Platform.OS === "web" && focused && styles.headFocus,
          hovered && styles.headHover,
          pressed && { opacity: 0.75 },
        ]}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        {icon ? <Feather name={icon} size={18} color={colors.accentText} /> : null}
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{title}</Text>
          {summary ? <Text style={type.small}>{summary}</Text> : null}
        </View>
        <AnimatedChevron open={open} reducedMotion={reducedMotion} />
      </Pressable>
      {Platform.OS === "web" ? (
        <div
          aria-hidden={!open}
          inert={!open}
          style={{
            display: "grid",
            gridTemplateRows: open ? "1fr" : "0fr",
            opacity: open ? 1 : 0,
            transition: reducedMotion ? "none" : "grid-template-rows 180ms cubic-bezier(0.23, 1, 0.32, 1), opacity 160ms ease",
          }}
        >
          <div style={{ overflow: "hidden", minHeight: 0 }}><View style={styles.body}>{children}</View></div>
        </div>
      ) : open ? (
        <RevealBody style={styles.body} reducedMotion={reducedMotion} animateOnMount={didToggleRef.current}>
          {children}
        </RevealBody>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm + 2,
    borderRadius: radius.sm,
    paddingHorizontal: 4,
    marginHorizontal: -4,
  },
  headHover: {
    backgroundColor: "rgba(255,255,255,0.03)",
  },
  headFocus: {
    outlineStyle: "solid",
    outlineWidth: 2,
    outlineColor: colors.accentText,
    outlineOffset: 2,
  },
  title: {
    ...type.body,
    fontSize: 16,
    ...font(600),
  },
  body: {
    gap: spacing.md,
    paddingTop: spacing.md,
    marginTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
});
