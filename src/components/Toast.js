// Aviso breve abajo de la pantalla. Existe porque hasta ahora varios fallos
// morían en un `.catch(() => setEstado(null))`: la pantalla quedaba vacía y no
// había forma de saber que algo había salido mal, ni de reintentar.
//
// Se usa vía el hook useToast() de un contenedor, o montando <Toast/> suelto.

import Feather from "@expo/vector-icons/Feather";
import { useEffect, useRef } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text } from "react-native";

import { useReducedMotion } from "./useReducedMotion";
import { colors, font, radius, spacing, type } from "../theme";

const DURACION = 5000;
const NATIVE_DRIVER = Platform.OS !== "web";

export default function Toast({ message, tone = "error", onRetry, onDismiss, onAction, actionLabel = 'Abrir destino' }) {
  const y = useRef(new Animated.Value(40)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!message) return undefined;
    if (reducedMotion || typeof Animated?.parallel !== "function" || typeof Animated?.timing !== "function") {
      y.setValue(0);
      opacity.setValue(1);
    } else {
      const anim = Animated.parallel([
        Animated.timing(y, {
          toValue: 0,
          duration: 180,
          ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
          useNativeDriver: NATIVE_DRIVER,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 180,
          ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
          useNativeDriver: NATIVE_DRIVER,
        }),
      ]);
      anim.start();
    }
    // Los avisos con acción no se van solos: si ofrecemos "Reintentar", el
    // usuario tiene que llegar a tocarlo.
    if (onRetry || onAction) return undefined;
    const t = setTimeout(() => onDismiss && onDismiss(), DURACION);
    return () => clearTimeout(t);
  }, [message, onRetry, onAction, onDismiss, y, opacity, reducedMotion]);

  if (!message) return null;

  const esError = tone === "error";

  return (
    <Animated.View
      accessibilityRole={esError ? "alert" : "status"}
      accessibilityLiveRegion={esError ? "assertive" : "polite"}
      style={[
        styles.wrap,
        esError ? styles.error : styles.ok,
        { opacity, transform: [{ translateY: y }] },
      ]}
    >
      <Feather
        name={esError ? "alert-triangle" : "check-circle"}
        size={16}
        color={esError ? "#FFC9CB" : colors.successBright}
      />
      <Text style={[styles.text, esError && { color: "#FFC9CB" }]}>{message}</Text>
      {onRetry || onAction ? (
        <Pressable accessibilityRole="button" onPress={onRetry || onAction} style={styles.actionBtn}>
          <Text style={styles.action}>{onRetry ? 'Reintentar' : actionLabel}</Text>
        </Pressable>
      ) : null}
      {onDismiss ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cerrar aviso"
          onPress={onDismiss}
          style={styles.closeBtn}
        >
          <Feather name="x" size={16} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: "absolute",
    left: spacing.md,
    right: spacing.md,
    bottom: Platform.OS === "web" ? spacing.lg : spacing.xl,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    paddingVertical: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    zIndex: 50,
  },
  error: {
    backgroundColor: "#2A1416",
    borderColor: "rgba(229,72,77,0.35)",
  },
  ok: {
    backgroundColor: colors.surfaceHigh,
    borderColor: colors.cardBorder,
  },
  text: {
    ...type.small,
    color: colors.text,
    flex: 1,
    lineHeight: 18,
  },
  actionBtn: {
    minHeight: 44,
    paddingHorizontal: 8,
    justifyContent: "center",
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
  },
  action: {
    ...type.small,
    ...font(700),
    color: colors.accentText,
  },
});
