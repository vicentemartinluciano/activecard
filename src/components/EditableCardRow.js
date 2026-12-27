// Fila de tarjeta en el modo edición del mazo: frente y dorso a la vista, sin
// tener que entrar a cada una.
//
// RESTRICCIÓN QUE MANDA EL DISEÑO: NotionField en nativo es un WebView por
// instancia. Montar veinte a la vez cuelga el teléfono. Por eso SOLO la fila
// activa monta editores de verdad; las demás muestran el texto con RichText
// dentro de una caja con pinta de input. Al tocar otra fila, el padre guarda la
// anterior y mueve el editor. No cambiar esto sin medirlo en un mazo grande.

import Feather from "@expo/vector-icons/Feather";
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { memo, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import NotionField from "./NotionField";
import RichText from "./RichText";
import { Pill } from "./ui";
import { useReducedMotion } from "./useReducedMotion";
import { colors, font, spacing, tabular, textColors, type } from "../theme";

const NATIVE_DRIVER = Platform.OS !== "web";

function EditableCardRow({
  card,
  index,
  total,
  active,
  draft,
  onActivate,
  onChangeDraft,
  onToggleStar,
  onOptions,
  onDuplicate,
  onGym,
  onMove,
}) {
  const front = active ? draft.front : card.front;
  const back = active ? draft.back : card.back;
  const reducedMotion = useReducedMotion();
  const canAnimate = typeof Animated?.Value === "function";
  const starPulse = useRef(canAnimate ? new Animated.Value(1) : null).current;
  const prevStarred = useRef(!!card.starred);
  // RN Web da zIndex 0 a cada View: la pill de una cara quedaba debajo de la
  // otra. La cara con foco pasa arriba para que su panel no se tape.
  const [focusedFace, setFocusedFace] = useState(null);
  const faceLayer = (face) => Platform.OS === "web" && { zIndex: focusedFace === face ? 2 : 1 };

  useEffect(() => {
    if (
      canAnimate &&
      starPulse &&
      !prevStarred.current &&
      card.starred &&
      !reducedMotion &&
      typeof Animated?.sequence === "function" &&
      typeof Animated?.timing === "function"
    ) {
      starPulse.setValue(1);
      Animated.sequence([
        Animated.timing(starPulse, {
          toValue: 1.24,
          duration: 85,
          ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
          useNativeDriver: NATIVE_DRIVER,
        }),
        Animated.timing(starPulse, {
          toValue: 1,
          duration: 105,
          ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
          useNativeDriver: NATIVE_DRIVER,
        }),
      ]).start();
    }
    prevStarred.current = !!card.starred;
  }, [card.starred, canAnimate, starPulse, reducedMotion]);

  return (
    <View style={[styles.row, active && styles.rowActive, Platform.OS === "web" && { breakInside: "avoid", display: "inline-flex", width: "100%", marginBottom: 20 }]}>
      <View style={styles.head}>
        {onGym && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Conversar sobre esta tarjeta"
            onPress={() => onGym(card.id)}
            style={({ pressed, hovered }) => [
              styles.action,
              hovered && styles.actionHover,
              pressed && styles.actionPressed,
            ]}
          >
            <Feather name="message-circle" size={18} color={colors.accentText} />
          </Pressable>
        )}
        {onToggleStar && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={card.starred ? "Quitar de destacadas" : "Destacar tarjeta"}
            accessibilityState={{ selected: !!card.starred }}
            onPress={() => onToggleStar(card.id)}
            hitSlop={2}
            style={({ pressed, hovered }) => [
              styles.action,
              hovered && styles.actionHover,
              pressed && styles.actionPressed,
            ]}
          >
            {canAnimate && Animated?.View ? (
              <Animated.View style={{ transform: [{ scale: starPulse }] }}>
                {card.starred ? (
                  <FontAwesome name="star" size={18} color="#FFC53D" />
                ) : (
                  <Feather name="star" size={18} color={colors.textMuted} />
                )}
              </Animated.View>
            ) : card.starred ? (
              <FontAwesome name="star" size={18} color="#FFC53D" />
            ) : (
              <Feather name="star" size={18} color={colors.textMuted} />
            )}
          </Pressable>
        )}
        {card.source === "hybrid" ? (
          <Pill icon="zap" label="Idea" color={textColors.violeta} style={styles.ideaPill} />
        ) : null}
        {card.source === "ai" ? (
          <Pill icon="cpu" label="Con IA" color={colors.accentText} style={styles.ideaPill} />
        ) : null}
        {card.suspended ? (
          <Pill
            icon="pause-circle"
            label="Suspendida"
            color={colors.textMuted}
            style={styles.ideaPill}
          />
        ) : null}
        <Text style={styles.counter}>
          {index + 1} / {total}
        </Text>
        {onMove ? <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Subir tarjeta"
            disabled={index === 0}
            onPress={() => onMove(card.id, -1)}
            style={({ pressed, hovered }) => [
              styles.move,
              hovered && index !== 0 && styles.actionHover,
              pressed && index !== 0 && styles.actionPressed,
              index === 0 && { opacity: .3 },
            ]}
          >
            <Feather name="arrow-up" size={16} color={colors.textMuted} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Bajar tarjeta"
            disabled={index === total - 1}
            onPress={() => onMove(card.id, 1)}
            style={({ pressed, hovered }) => [
              styles.move,
              hovered && index !== total - 1 && styles.actionHover,
              pressed && index !== total - 1 && styles.actionPressed,
              index === total - 1 && { opacity: .3 },
            ]}
          >
            <Feather name="arrow-down" size={16} color={colors.textMuted} />
          </Pressable>
        </> : null}
        {onDuplicate && card.id !== "new" && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Duplicar tarjeta"
            onPress={() => onDuplicate(card)}
            style={({ pressed, hovered }) => [
              styles.action,
              hovered && styles.actionHover,
              pressed && styles.actionPressed,
            ]}
          >
            <Feather name="copy" size={17} color={colors.textMuted} />
          </Pressable>
        )}
        {onOptions && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Opciones de la tarjeta"
            onPress={() => onOptions(card)}
            style={({ pressed, hovered }) => [
              styles.action,
              hovered && styles.actionHover,
              pressed && styles.actionPressed,
            ]}
          >
            <Feather name="more-horizontal" size={20} color={colors.textMuted} />
          </Pressable>
        )}
      </View>

      {active ? (
        <View style={styles.activeBody}>
          <View style={[styles.fieldGroup, faceLayer("front")]} onFocus={() => setFocusedFace("front")}>
            <Text style={styles.faceLabel}>Frente</Text>
            <NotionField
              value={draft.front}
              minHeight={56}
              onChangeText={(v) => onChangeDraft({ ...draft, front: v })}
              placeholder="Frente"
              defaultAlign="center"
            />
          </View>
          <View style={[styles.fieldGroup, styles.fieldGroupBack, faceLayer("back")]} onFocus={() => setFocusedFace("back")}>
            <Text style={styles.faceLabel}>Dorso</Text>
            <NotionField
              value={draft.back}
              minHeight={56}
              onChangeText={(v) => onChangeDraft({ ...draft, back: v })}
              placeholder="Dorso"
            />
          </View>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Editar frente y dorso de la tarjeta"
          onPress={() => onActivate(card.id)}
          style={({ pressed }) => pressed && { opacity: 0.7 }}
        >
          <View style={styles.box}>
            <Text style={styles.faceLabel}>Frente</Text>
            <RichText text={front} style={styles.boxTextFront} defaultAlign="center" />
          </View>
          <View style={[styles.box, styles.boxBack]}>
            <Text style={styles.faceLabel}>Dorso</Text>
            <RichText text={back} style={styles.boxText} defaultAlign="left" />
          </View>
        </Pressable>
      )}
    </View>
  );
}

// La lista puede tener decenas de filas y solo cambia la activa: sin memo, un
// tecleo en el editor re-renderiza todas.
export default memo(EditableCardRow);

const styles = StyleSheet.create({
  row: {
    minWidth: 0,
    backgroundColor: colors.surfaceHigh,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    borderRadius: 15,
    padding: spacing.sm + 4,
    gap: spacing.sm,
    ...(Platform.OS === 'web' ? { padding: 16, gap: 12 } : {}),
  },
  rowActive: {
    borderColor: "rgba(62,99,221,0.55)",
  },
  head: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.sm,
  },
  headLabel: {
    ...type.small,
    fontSize: 12,
    letterSpacing: 1,
    textTransform: "uppercase",
    ...font(700),
  },
  counter: {
    ...type.small,
    ...tabular,
    fontSize: 13,
    marginLeft: "auto",
  },
  ideaPill: {
    borderColor: "rgba(158,110,222,0.35)",
    backgroundColor: "rgba(158,110,222,0.10)",
    paddingVertical: 2,
  },
  action: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionHover: {
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  actionPressed: {
    transform: [{ scale: 0.92 }],
    opacity: 0.78,
  },
  move: { width: 44, height: 44, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  box: {
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
    ...(Platform.OS === 'web' ? { padding: 12 } : {}),
  },
  boxBack: {
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
  activeBody: {
    gap: 2,
  },
  fieldGroup: {
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
    ...(Platform.OS === 'web' ? { padding: 12 } : {}),
  },
  fieldGroupBack: {
    borderTopWidth: 1,
    borderTopColor: colors.cardBorder,
  },
  faceLabel: {
    fontSize: 11,
    letterSpacing: 0.8,
    textTransform: "uppercase",
    color: colors.textMuted,
    ...font(600),
  },
  boxTextFront: { ...type.body, fontSize: 16, lineHeight: 23.2 },
  boxText: { ...type.body, fontSize: 16, lineHeight: 23.2 },
});
