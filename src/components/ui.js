// Primitivas de UI compartidas — mantienen la estética minimalista consistente.

import Feather from "@expo/vector-icons/Feather";
import { forwardRef, useRef, useState } from "react";
import {
  Alert,
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";

import { SafeAreaView } from "react-native-safe-area-context";

import { colors, control, font, layout, radius, spacing, type } from "../theme";

// El contenedor externo pinta el fondo a todo el ancho y centra el contenido;
// el interno lo capa a layout.maxWidth (columna tipo móvil en web de escritorio).
// safeTop: para pantallas SIN header de navegación (tabs Crear/Biblioteca) —
// respeta el status bar sin sumar padding doble en las que sí tienen header.
export function Screen({ children, style, safeTop, variant, background }) {
  const { width } = useWindowDimensions();
  const contentStyle = [styles.screen, Platform.OS === 'web' && { padding: width >= 1000 ? spacing.lg : spacing.md }, variant === 'form' && { maxWidth: layout.formMaxWidth }, style];
  if (safeTop) {
    return (
      <SafeAreaView edges={["top"]} style={styles.screenOuter}>
        {background}
        <View style={contentStyle}>{children}</View>
      </SafeAreaView>
    );
  }
  return (
    <View style={styles.screenOuter}>
      {background}
      <View style={contentStyle}>{children}</View>
    </View>
  );
}

// Contenedor de superficie en capas (patrón Quizlet): toda "card" visual de la
// app sale de acá para no duplicar estilos por pantalla.
// level: "base" (surfaceCard, contenedores principales) | "high" (surfaceHigh,
// sub-superficies dentro de otra card).
function PressableCard({ children, onPress, base, onLayout, accessibilityLabel }) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onFocus={(event) => setFocused(!!event.currentTarget?.matches?.(':focus-visible'))}
      onBlur={() => setFocused(false)}
      onPointerDown={() => setFocused(false)}
      onPress={onPress}
      onLayout={onLayout}
      style={({ pressed, hovered }) => [
        ...base,
        hovered && styles.cardHovered,
        Platform.OS === "web" && focused && styles.focusRing,
        pressed && { opacity: 0.88, transform: [{ scale: 0.995 }] },
      ]}
    >
      {children}
    </Pressable>
  );
}

export function Card({ children, onPress, level = "base", style, onLayout, accessibilityLabel }) {
  const base = [styles.card, level === "high" && styles.cardHigh, style];
  if (onPress) {
    return (
      <PressableCard onPress={onPress} base={base} onLayout={onLayout} accessibilityLabel={accessibilityLabel}>
        {children}
      </PressableCard>
    );
  }
  return (
    <View style={base} onLayout={onLayout}>
      {children}
    </View>
  );
}

// Píldora semi-transparente para tags, contadores y badges.
export function Pill({ label, icon, color = colors.textMuted, onPress, style, labelStyle }) {
  const content = (
    <>
      {icon ? <Feather name={icon} size={12} color={color} /> : null}
      <Text style={[styles.pillLabel, { color }, labelStyle]}>{label}</Text>
    </>
  );
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPress}
        style={({ pressed, hovered }) => [
          styles.pill,
          { minHeight: control.minHeight },
          hovered && styles.pillHovered,
          pressed && { opacity: 0.75 },
          style,
        ]}
      >
        {content}
      </Pressable>
    );
  }
  return <View style={[styles.pill, style]}>{content}</View>;
}

// Animated.View externo (scale + style del caller) con Pressable interno:
// Animated.createAnimatedComponent(Pressable) con style-función pierde los
// fondos en Android new-arch — patrón prohibido en esta app.
//
// `halo`: resplandor que aparece SOLO mientras se toca (o con el mouse encima).
// Va en el Pressable interno, que no es Animated y sí admite style-función.
// onPressIn/onPressOut se exponen porque a veces el CONTENEDOR necesita saber
// que el botón se está apretando (el hero de Inicio se ilumina con el press de
// su propio botón, que si no se lo come el Pressable interno).
export function Button({
  label,
  onPress,
  onPressIn,
  onPressOut,
  kind = "default",
  size = "md",
  disabled,
  style,
  labelStyle,
  halo,
}) {
  const scale = useRef(new Animated.Value(1)).current;
  const [focused, setFocused] = useState(false);
  const pressIn = () => {
    Animated.spring(scale, { toValue: 0.97, useNativeDriver: Platform.OS !== 'web', speed: 48, bounciness: 0 }).start();
    onPressIn?.();
  };
  const pressOut = () => {
    Animated.spring(scale, { toValue: 1, useNativeDriver: Platform.OS !== 'web', speed: 42, bounciness: 2 }).start();
    onPressOut?.();
  };

  return (
    <Animated.View style={[{ transform: [{ scale }] }, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !!disabled }}
        onFocus={(event) => setFocused(!!event.currentTarget?.matches?.(':focus-visible'))}
        onBlur={() => setFocused(false)}
        onPointerDown={() => setFocused(false)}
        onPress={onPress}
        onPressIn={pressIn}
        onPressOut={pressOut}
        disabled={disabled}
        style={({ pressed, hovered }) => [
          styles.button,
          kind === "primary" && styles.buttonPrimary,
          kind === "danger" && styles.buttonDanger,
          kind === "ghost" && styles.buttonGhost,
          kind === "inverse" && styles.buttonInverse,
          size === "lg" && styles.buttonLg,
          Platform.OS === 'web' && focused && styles.focusRing,
          hovered && !disabled && (
            kind === "primary"
              ? styles.buttonPrimaryHover
              : kind === "inverse"
                ? styles.buttonInverseHover
                : kind === "ghost"
                  ? styles.buttonGhostHover
                  : kind === "danger"
                    ? styles.buttonDangerHover
                    : styles.buttonDefaultHover
          ),
          disabled && { opacity: 0.4 },
          pressed && { opacity: 0.88 },
          halo && (pressed || hovered) && !disabled && halo,
        ]}
      >
        <Text
          style={[
            styles.buttonLabel,
            kind === "primary" && { color: "#FFFFFF" },
            kind === "danger" && { color: colors.danger },
            kind === "ghost" && { color: colors.textMuted },
            kind === "inverse" && styles.buttonInverseLabel,
            size === "lg" && styles.buttonLgLabel,
            labelStyle,
          ]}
        >
          {label}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

export const Field = forwardRef(function Field(
  { value, onChangeText, placeholder, multiline, bare = false, style, ...rest },
  ref
) {
  const [focused, setFocused] = useState(false);
  const { onFocus, onBlur, ...inputProps } = rest;
  return (
    <TextInput
      ref={ref}
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.textMuted}
      multiline={multiline}
      style={[styles.field, multiline && styles.fieldMultiline, !bare && focused && styles.fieldFocused, style]}
      onFocus={(event) => { setFocused(true); onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); onBlur?.(event); }}
      {...inputProps}
    />
  );
});

export function Chip({ label, active, onPress, style }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      style={({ pressed, hovered }) => [
        styles.chip,
        active && styles.chipActive,
        hovered && !active && styles.chipHovered,
        pressed && { opacity: 0.78 },
        style,
      ]}
    >
      <Text style={[styles.chipLabel, active && { color: colors.accentText, ...font(600) }]}>{label}</Text>
    </Pressable>
  );
}

// text: acepta \n para cortar en varias líneas. full: ocupa todo el alto
// disponible del padre (pantallas de estudio vacías); sin full, variante
// compacta para listas (Biblioteca).
export function EmptyState({ text, icon, full }) {
  return (
    <View style={[styles.empty, full && styles.emptyFull]}>
      {icon ? <Feather name={icon} size={48} color={colors.textMuted} style={{ opacity: 0.3 }} /> : null}
      <Text style={[type.small, styles.emptyText]}>{text}</Text>
    </View>
  );
}

// Confirmación que funciona en nativo (Alert) y en web (window.confirm).
export function confirmAsync(title, message) {
  if (Platform.OS === "web") {
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }
  return new Promise((resolve) => {
    Alert.alert(title, message, [
      { text: "Cancelar", style: "cancel", onPress: () => resolve(false) },
      { text: "Confirmar", style: "destructive", onPress: () => resolve(true) },
    ]);
  });
}

// Fila de entrada "texto + botón agregar" reutilizada en mazos y etiquetas.
export function InlineAdd({ placeholder, buttonLabel = "Agregar", onSubmit }) {
  const [text, setText] = useState("");
  const submit = () => {
    const clean = text.trim();
    if (!clean) return;
    onSubmit(clean);
    setText("");
  };
  return (
    <View style={styles.inlineAdd}>
      <Field
        value={text}
        onChangeText={setText}
        placeholder={placeholder}
        style={{ flex: 1 }}
        onSubmitEditing={submit}
        returnKeyType="done"
      />
      <Button label={buttonLabel} kind="primary" onPress={submit} disabled={!text.trim()} />
    </View>
  );
}

const styles = StyleSheet.create({
  screenOuter: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: "center",
  },
  screen: {
    flex: 1,
    width: "100%",
    maxWidth: layout.maxWidth,
    padding: spacing.md,
  },
  button: {
    minHeight: control.minHeight,
    backgroundColor: "#141722",
    borderWidth: 1,
    borderColor: colors.cardBorder,
    borderRadius: radius.sm,
    paddingVertical: 10,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    ...(Platform.OS === 'web' ? { borderRadius: 10, paddingVertical: 10, paddingHorizontal: 20, minHeight: 44 } : {}),
  },
  buttonDefaultHover: {
    backgroundColor: colors.surfaceHigh,
    borderColor: colors.cardBorderHover,
  },
  buttonPrimary: {
    backgroundColor: colors.accent,
    borderColor: "rgba(255,255,255,0.16)",
    ...(Platform.OS === 'web' ? { boxShadow: "0 1px 0 rgba(255,255,255,0.16) inset, 0 4px 14px rgba(70,104,232,0.28)" } : {}),
  },
  buttonPrimaryHover: {
    backgroundColor: "#5476F2",
    borderColor: "rgba(255,255,255,0.24)",
    ...(Platform.OS === 'web' ? { boxShadow: "0 1px 0 rgba(255,255,255,0.22) inset, 0 6px 20px rgba(70,104,232,0.4)" } : {}),
  },
  buttonDanger: {
    backgroundColor: "rgba(224,99,105,0.11)",
    borderColor: "rgba(224,99,105,0.34)",
  },
  buttonDangerHover: {
    backgroundColor: "rgba(224,99,105,0.18)",
    borderColor: "rgba(224,99,105,0.5)",
  },
  buttonGhost: {
    backgroundColor: "transparent",
    borderColor: "transparent",
  },
  buttonGhostHover: {
    backgroundColor: colors.surfaceHigh,
    borderColor: "transparent",
  },
  buttonInverse: {
    backgroundColor: colors.text,
    borderColor: colors.text,
    ...(Platform.OS === 'web' ? { boxShadow: "0 4px 16px rgba(0,0,0,0.28)" } : {}),
  },
  buttonInverseHover: {
    backgroundColor: "#FFFFFF",
    borderColor: "#FFFFFF",
  },
  buttonLg: {
    paddingVertical: 15,
  },
  buttonLabel: {
    fontSize: 15,
    lineHeight: 20,
    textAlign: "center",
    textAlignVertical: "center",
    ...font(600),
    color: colors.text,
  },
  buttonInverseLabel: {
    color: colors.bg,
    ...font(700),
    letterSpacing: 0.4,
  },
  buttonLgLabel: {
    fontSize: 16,
    lineHeight: 22,
    ...font(700),
    letterSpacing: 0.4,
  },
  field: {
    minHeight: control.minHeight,
    ...font(400),
    backgroundColor: colors.surface,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    color: colors.text,
    paddingVertical: 10,
    paddingHorizontal: spacing.sm + 4,
    fontSize: 16,
    lineHeight: 20,
    textAlignVertical: "center",
    ...(Platform.OS === 'web' ? { outlineStyle: 'none' } : {}),
  },
  fieldFocused: {
    borderColor: colors.accent,
    ...(Platform.OS === 'web' ? { boxShadow: "0 0 0 3px rgba(70,104,232,0.2)" } : {}),
  },
  fieldMultiline: {
    minHeight: 100,
    textAlignVertical: "top",
  },
  card: {
    backgroundColor: colors.surfaceCard,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    borderTopColor: "rgba(255,255,255,0.10)",
    padding: spacing.md,
    ...(Platform.OS === 'web'
      ? {
          padding: 22,
          boxShadow: "0 1px 0 rgba(255,255,255,0.03) inset, 0 8px 24px rgba(0,0,0,0.28)",
        }
      : {}),
  },
  cardHigh: {
    backgroundColor: colors.surfaceHigh,
  },
  cardHovered: {
    backgroundColor: "#151822",
    borderColor: "rgba(155,180,255,0.28)",
  },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: radius.pill,
    backgroundColor: colors.pillBg,
    borderWidth: 1,
    borderColor: colors.pillBorder,
    paddingVertical: 4,
    paddingHorizontal: 10,
    alignSelf: "flex-start",
  },
  pillHovered: {
    backgroundColor: colors.surfaceHigh,
    borderColor: colors.cardBorderHover,
  },
  pillLabel: {
    fontSize: 12,
    lineHeight: 16,
    textAlignVertical: "center",
    ...font(600),
  },
  chip: {
    minHeight: control.minHeight,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    paddingVertical: 8,
    paddingHorizontal: spacing.sm + 5,
    backgroundColor: colors.surfaceCard,
  },
  chipHovered: {
    backgroundColor: colors.surfaceHigh,
    borderColor: colors.cardBorderHover,
  },
  chipActive: {
    borderColor: "rgba(155,180,255,0.42)",
    backgroundColor: colors.accentSoft,
  },
  chipLabel: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: "center",
    textAlignVertical: "center",
    ...font(400),
    color: colors.textMuted,
  },
  empty: {
    paddingVertical: spacing.xl,
    alignItems: "center",
    gap: spacing.md,
  },
  emptyFull: {
    flex: 1,
    justifyContent: "center",
  },
  emptyText: {
    textAlign: "center",
    letterSpacing: 0.3,
    lineHeight: 20,
  },
  inlineAdd: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  focusRing: {
    outlineStyle: 'solid',
    outlineWidth: 2,
    outlineColor: colors.accentText,
    outlineOffset: 3,
  },
});
