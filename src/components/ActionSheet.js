// Bottom sheet reutilizable para menús contextuales y acciones ("...", "+").
// Funciona en nativo y web (react-native-web soporta Modal).

import Feather from "@expo/vector-icons/Feather";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Keyboard, Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";

import { useReducedMotion } from "./useReducedMotion";
import { colors, radius, spacing, type } from "../theme";

const NATIVE_DRIVER = Platform.OS !== "web";
const MENU_WIDTH = 280;

export function computeAnchoredPosition(rect, viewportWidth, viewportHeight) {
  if (!rect) return null;
  const openUpward = rect.top > viewportHeight * 0.5;
  const alignRight = rect.left > viewportWidth - (MENU_WIDTH + 20);
  const left = Math.max(12, Math.min(alignRight ? rect.right - MENU_WIDTH : rect.left, viewportWidth - MENU_WIDTH - 12));
  const vertical = openUpward
    ? { bottom: Math.max(12, viewportHeight - rect.top + 8) }
    : { top: Math.max(12, Math.min(rect.bottom + 8, Math.max(12, viewportHeight - 160))) };
  return {
    left,
    ...vertical,
    openUpward,
    transformOrigin: `${openUpward ? "bottom" : "top"} ${alignRight ? "right" : "left"}`,
  };
}

export default function ActionSheet({ visible, onClose, title, options = [], children, anchorRef, closeOnSelect = true, floating = options.length > 0 && !children }) {
  const anchored = Platform.OS === 'web' && !!anchorRef;
  const { height } = useWindowDimensions();
  const entry = useRef(new Animated.Value(0)).current;
  const reducedMotion = useReducedMotion();
  const [anchor, setAnchor] = useState(null);
  const [focusedOption, setFocusedOption] = useState(null);

  useEffect(() => {
    if (!visible) { entry.setValue(0); setFocusedOption(null); return undefined; }
    if (reducedMotion || typeof Animated?.timing !== "function") { entry.setValue(1); return undefined; }
    const animation = Animated.timing(entry, {
      toValue: 1,
      duration: 165,
      ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
      useNativeDriver: NATIVE_DRIVER,
    });
    animation.start();
    return () => animation.stop?.();
  }, [visible, reducedMotion, entry]);
  useEffect(() => {
    if (!visible || Platform.OS !== 'web') return;
    const escape = (event) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [visible, onClose]);
  useEffect(() => {
    if (!visible || !anchored) return;
    const rect = anchorRef.current?.getBoundingClientRect?.();
    if (rect) {
      setAnchor(computeAnchoredPosition(rect, window.innerWidth, window.innerHeight));
    }
    const dismiss = () => onClose();
    window.addEventListener('resize', dismiss);
    return () => { window.removeEventListener('resize', dismiss); };
  }, [visible, anchored, anchorRef, onClose]);
  // El Modal de Android no se ajusta al teclado (adjustResize no aplica dentro
  // de Modals): subimos el sheet a mano con la altura reportada del teclado.
  // En web los listeners no disparan y kbHeight queda 0 — inofensivo.
  const [kbHeight, setKbHeight] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === "android" ? "keyboardDidShow" : "keyboardWillShow",
      (e) => setKbHeight(e.endCoordinates.height)
    );
    const hide = Keyboard.addListener(
      Platform.OS === "android" ? "keyboardDidHide" : "keyboardWillHide",
      () => setKbHeight(0)
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  const anchorOffsetY = anchored ? (anchor?.openUpward ? 6 : -6) : 10;
  const anchorPositionStyle = anchored && anchor
    ? {
        position: 'absolute',
        width: MENU_WIDTH,
        left: anchor.left,
        ...(anchor.bottom != null ? { bottom: anchor.bottom } : { top: anchor.top }),
        ...(Platform.OS === 'web' ? { transformOrigin: anchor.transformOrigin } : {}),
      }
    : null;

  return (
    <Modal
      transparent
      visible={visible}
      animationType={reducedMotion ? 'none' : 'fade'}
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable style={[styles.backdrop, floating && { justifyContent: 'center', padding: spacing.md }, anchored && { backgroundColor: 'transparent', padding: 0 }]} onPress={onClose}>
        <Animated.View
          style={{
            alignSelf: 'center',
            width: '100%',
            maxWidth: floating || anchored ? 320 : 480,
            flexShrink: 1,
            marginBottom: anchored ? 0 : kbHeight,
            opacity: entry,
            transform: [
              { translateY: entry.interpolate({ inputRange: [0, 1], outputRange: [anchorOffsetY, 0] }) },
              { scale: entry.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) },
            ],
            ...(anchorPositionStyle || (anchored ? { position: 'absolute', width: MENU_WIDTH } : {})),
          }}
        >
        <Pressable accessibilityRole={anchored ? 'menu' : undefined} accessibilityViewIsModal onAccessibilityEscape={onClose} style={[styles.sheet, { maxHeight: Math.max(80, height - kbHeight - spacing.lg * 2) }, floating && { borderRadius: 18 }, anchored && { padding: 14, borderRadius: 16, backgroundColor: colors.surfaceCard, boxShadow: '0 14px 40px rgba(0,0,0,0.58)' }]} onPress={() => {}}>
          {!anchored && !floating && <View style={styles.handle} />}
          {title ? <Text style={[styles.title, anchored && { fontSize: 13, color: colors.textMuted, marginBottom: 4 }]}>{title}</Text> : null}
          {options.map((opt) => (
            <Pressable
              accessibilityRole={anchored ? 'menuitem' : 'button'}
              key={opt.label}
              disabled={opt.disabled}
              accessibilityState={{ disabled: !!opt.disabled }}
              onFocus={(event) => {
                if (Platform.OS === 'web' && event.currentTarget?.matches?.(':focus-visible')) {
                  setFocusedOption(opt.label);
                }
              }}
              onBlur={() => setFocusedOption((prev) => (prev === opt.label ? null : prev))}
              onPointerDown={() => setFocusedOption(null)}
              style={({ pressed, hovered }) => [
                styles.option,
                Platform.OS === 'web' && focusedOption === opt.label && styles.optionFocus,
                hovered && !opt.disabled && styles.optionHover,
                pressed && { opacity: 0.75 },
                opt.disabled && { opacity: 0.4 },
              ]}
              onPress={() => {
                if (closeOnSelect) onClose();
                opt.onPress();
              }}
            >
              <Feather
                name={opt.icon}
                size={18}
                color={opt.destructive ? colors.danger : colors.text}
              />
              <Text style={[type.body, opt.destructive && { color: colors.danger }]}>
                {opt.label}
              </Text>
            </Pressable>
          ))}
          {children}
        </Pressable>
        </Animated.View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(3, 4, 8, 0.72)",
    justifyContent: Platform.OS === 'web' ? "center" : "flex-end",
    ...(Platform.OS === 'web' ? { padding: spacing.md, backdropFilter: "blur(6px)" } : {}),
  },
  sheet: {
    backgroundColor: colors.surfaceCard,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    ...(Platform.OS === 'web'
      ? {
          borderRadius: radius.lg,
          boxShadow: "0 20px 60px rgba(0,0,0,0.62), 0 1px 0 rgba(255,255,255,0.06) inset",
        }
      : {}),
    borderWidth: 1,
    borderColor: colors.cardBorder,
    borderTopColor: "rgba(255,255,255,0.12)",
    padding: spacing.lg,
    gap: spacing.xs,
    width: "100%",
    // A propósito NO usa layout.maxWidth: en web ese token vale 840 y un bottom
    // sheet tan ancho se ve mal. El sheet se queda angosto en todos lados.
    maxWidth: 480,
    alignSelf: "center",
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.border,
    alignSelf: "center",
    marginBottom: spacing.sm,
  },
  title: {
    ...type.heading,
    marginBottom: spacing.sm,
  },
  option: {
    minHeight: 46,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm + 2,
    paddingVertical: 10,
    paddingHorizontal: 10,
    marginHorizontal: -10,
    borderRadius: radius.sm,
  },
  optionHover: {
    backgroundColor: colors.surfaceHigh,
  },
  optionFocus: {
    outlineStyle: "solid",
    outlineWidth: 2,
    outlineColor: colors.accentText,
    outlineOffset: 1,
  },
});
