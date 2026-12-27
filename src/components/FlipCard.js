// Tarjeta de estudio: una sola cara con layout natural. El "giro" es un
// aplastado horizontal (scaleX) — robusto en Android new-arch, donde el
// enfoque de dos caras absolutas con rotateY/opacity se rompía.

import Feather from "@expo/vector-icons/Feather";
import FontAwesome from "@expo/vector-icons/FontAwesome";
import { useContext, useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";

import RichText from "./RichText";
import { StudyInteractionContext } from "./StudyInteractionContext";
import { useReducedMotion } from "./useReducedMotion";
import { colors, radius, spacing, textColors, type } from "../theme";
import { isStudyControl } from "../lib/studyControls";
import { focusStudyCard } from "../lib/studyKeyboard";

const NATIVE_DRIVER = Platform.OS !== "web";

function triggerPulse(value, reducedMotion) {
  if (reducedMotion || typeof Animated?.sequence !== "function" || typeof Animated?.timing !== "function") {
    return;
  }
  value.setValue(1);
  Animated.sequence([
    Animated.timing(value, {
      toValue: 1.22,
      duration: 85,
      ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
      useNativeDriver: NATIVE_DRIVER,
    }),
    Animated.timing(value, {
      toValue: 1,
      duration: 105,
      ...(Easing?.out ? { easing: Easing.out(Easing.cubic) } : {}),
      useNativeDriver: NATIVE_DRIVER,
    }),
  ]).start();
}

// RN Web convierte Pressable + role button en BUTTON. La superficie contiene
// otros botones, por lo que usamos un DIV accesible para evitar HTML anidado
// inválido. Android conserva su Pressable y su gestión de toques.
function WebFlipSurface({ children, onPress, accessibilityLabel, style }) {
  return <div role="button" tabIndex={0} data-study-flip="true" aria-label={accessibilityLabel}
    onClick={(event) => { if (!isStudyControl(event.target)) onPress(); }}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
      const key = event.nativeEvent || event;
      if (key.ctrlKey || key.metaKey || key.altKey || key.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) onPress();
    }}
    style={{ display: 'flex', flexDirection: 'column', cursor: 'pointer', outline: 'none', ...StyleSheet.flatten(style) }}>
    {children}
  </div>;
}

// gymArmed/onToggleGym: rayo ⚡ opcional (repaso diario) — al armarlo, DESPUÉS
// de calificar esta tarjeta se abre el Gimnasio Mental. Decisión del momento:
// no persiste, cada tarjeta arranca apagada.
export default function FlipCard({
  cardId,
  front,
  back,
  flipped,
  onFlip,
  starred,
  onToggleStar,
  gymArmed,
  onToggleGym,
  onEdit,
}) {
  const { height } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const interactionRef = useContext(StudyInteractionContext);
  const handleFlip = (event) => {
    if (interactionRef?.current || interactionRef?.suppressFlipUntil > Date.now()) return;
    if (Platform.OS === "web" && isStudyControl(event?.target)) return;
    onFlip();
  };
  const returnStudyFocus = (event) => {
    if (Platform.OS !== "web") return;
    const frame =
      event?.currentTarget?.closest?.('[data-study-drag]') ||
      (typeof document !== "undefined" ? document.querySelector?.('[data-study-drag]') : null);
    if (frame) focusStudyCard(frame, null);
  };
  const scaleX = useRef(new Animated.Value(1)).current;
  const starPulse = useRef(new Animated.Value(1)).current;
  const gymPulse = useRef(new Animated.Value(1)).current;
  const prevStarred = useRef(!!starred);
  const prevGym = useRef(!!gymArmed);
  const [showBack, setShowBack] = useState(flipped);
  const scrollRef = useRef(null);
  const prevCardId = useRef(cardId);

  useEffect(() => {
    if (!prevStarred.current && starred) triggerPulse(starPulse, reducedMotion);
    prevStarred.current = !!starred;
  }, [starred, starPulse, reducedMotion]);

  useEffect(() => {
    if (!prevGym.current && gymArmed) triggerPulse(gymPulse, reducedMotion);
    prevGym.current = !!gymArmed;
  }, [gymArmed, gymPulse, reducedMotion]);

  // Un solo efecto para evitar carreras entre "cambió la tarjeta" y "giro".
  // - Nueva tarjeta (sin `key`, este componente ya NO se remonta): resetear al
  //   frente AL INSTANTE, sin animar, y volver el scroll arriba.
  // - Misma tarjeta: animar el giro (colapsar/expandir scaleX). showBack en las
  //   deps es clave: si tocás de nuevo durante la animación, el efecto vuelve a
  //   disparar hasta converger y la tarjeta nunca queda "sorda".
  useEffect(() => {
    if (prevCardId.current !== cardId) {
      prevCardId.current = cardId;
      scaleX.setValue(1);
      setShowBack(flipped);
      scrollRef.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    if (showBack === flipped) return;
    if (reducedMotion || typeof Animated?.timing !== "function") {
      scaleX.setValue(1);
      setShowBack(flipped);
      scrollRef.current?.scrollTo({ y: 0, animated: false });
      return;
    }
    const half = (to) => Animated.timing(scaleX, {
      toValue: to,
      duration: 120,
      useNativeDriver: NATIVE_DRIVER,
      easing: to === 0 ? Easing.in(Easing.cubic) : Easing.out(Easing.cubic),
    });
    half(0).start(({ finished }) => {
      if (!finished) return;
      setShowBack(flipped);
      scrollRef.current?.scrollTo({ y: 0, animated: false });
      half(1).start();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, flipped, showBack, reducedMotion]);

  const faceText = showBack ? back : front;
  const Surface = Platform.OS === 'web' ? WebFlipSurface : Pressable;

  return (
    <Surface onPress={handleFlip} accessibilityRole="button" accessibilityLabel={showBack ? "Volver a la pregunta" : "Mostrar respuesta"} style={[styles.wrapper, height < 700 && { minHeight: 220 }]}>
      <Animated.View style={[styles.card, { transform: [{ scaleX }, { scaleY: scaleX.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] }]}>
        <View style={styles.face}>
            {/* ScrollView: el dorso (o el frente) largo se lee scrolleando en
                vertical. El swipe horizontal lo sigue tomando el PanResponder del
                SwipeCard (exige dx>dy). El tap para girar va en un Pressable PROPIO
                adentro del scroll: un ScrollView se queda con el toque y no deja
                que suba al Pressable de afuera. contentContainerStyle centra el
                texto corto y deja crecer el largo; el paddingTop deja libre la
                esquina de la estrella/rayo. El frente arranca centrado por
                defecto; el dorso, izquierda (defaultAlign). */}
            <ScrollView
              ref={scrollRef}
              style={styles.textBox}
              contentContainerStyle={styles.textContent}
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
              {...(Platform.OS === "web" ? { dataSet: { hideScrollbar: "true" } } : {})}
            >
              <Pressable
                onPress={handleFlip}
                style={[
                  styles.textInner,
                  Platform.OS === "web" && { outlineStyle: "none" },
                ]}
                {...(Platform.OS === "web" ? {
                  tabIndex: -1,
                  dataSet: { studyFlipText: "true" },
                } : {})}
              >
                <RichText
                  key={`${cardId}:${showBack}`}
                  text={faceText}
                  style={styles.text}
                  defaultAlign={showBack ? "left" : "center"}
                />
              </Pressable>
            </ScrollView>
            {/* Estrella y rayo AL FINAL del JSX: así se dibujan por ENCIMA del
                texto (en Android el orden de render gana; sin esto el ScrollView
                los tapaba). Absolutos en la esquina superior derecha. */}
            {onToggleStar ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={starred ? "Quitar de destacadas" : "Destacar tarjeta"}
                accessibilityState={{ selected: !!starred }}
                dataSet={{ studyAction: 'star' }}
                onPress={(event) => {
                  onToggleStar(event);
                  returnStudyFocus(event);
                }}
                hitSlop={4}
                style={({ pressed, hovered }) => [
                  styles.star,
                  hovered && styles.actionHover,
                  pressed && styles.actionPressed,
                ]}
              >
                <Animated.View style={{ transform: [{ scale: starPulse }] }}>
                  {starred ? (
                    <FontAwesome name="star" size={20} color="#FFC53D" />
                  ) : (
                    <Feather name="star" size={20} color={colors.textMuted} />
                  )}
                </Animated.View>
              </Pressable>
            ) : null}
            {onToggleGym ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Abrir Gimnasio después de calificar"
                accessibilityState={{ selected: !!gymArmed }}
                dataSet={{ studyAction: 'gym' }}
                onPress={(event) => {
                  onToggleGym(event);
                  returnStudyFocus(event);
                }}
                hitSlop={4}
                style={({ pressed, hovered }) => [
                  styles.gym,
                  hovered && styles.actionHover,
                  pressed && styles.actionPressed,
                ]}
              >
                <Animated.View style={{ transform: [{ scale: gymPulse }] }}>
                  <Feather
                    name="zap"
                    size={20}
                    color={gymArmed ? textColors.violeta : colors.textMuted}
                  />
                </Animated.View>
              </Pressable>
            ) : null}
            {/* Lápiz de edición: esquina superior IZQUIERDA (la estrella y el rayo
                van a la derecha). Abre el editor de la tarjeta sin salir del
                estudio. Mismo patrón absoluto: el tap no dispara flip ni swipe. */}
            {onEdit ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Editar tarjeta"
                dataSet={{ studyAction: 'edit' }}
                onPress={onEdit}
                hitSlop={4}
                style={({ pressed, hovered }) => [
                  styles.edit,
                  hovered && styles.actionHover,
                  pressed && styles.actionPressed,
                ]}
              >
                <Feather name="edit-2" size={20} color={colors.textMuted} />
              </Pressable>
            ) : null}
        </View>
      </Animated.View>
    </Surface>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    flex: 1,
    minHeight: 300,
  },
  card: {
    flex: 1,
  },
  face: {
    flex: 1,
    borderRadius: radius.lg - 2,
    backgroundColor: "#090B11",
    borderWidth: 1,
    borderColor: "rgba(120,148,220,0.14)",
    borderTopColor: "rgba(186,208,255,0.26)",
    borderLeftColor: "rgba(155,180,255,0.16)",
    borderBottomColor: "rgba(255,255,255,0.05)",
    padding: spacing.lg,
    justifyContent: "center",
    alignItems: "center",
    overflow: "hidden",
    ...(Platform.OS === "web"
      ? {
          backgroundImage: "linear-gradient(160deg, #0D1018 0%, #080A0F 58%, #06070B 100%)",
          boxShadow:
            "0 20px 56px rgba(0,0,0,0.72), 0 1px 0 rgba(205,222,255,0.14) inset, 0 0 0 1px rgba(130,162,255,0.06) inset",
        }
      : {}),
  },
  star: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    position: "absolute",
    top: spacing.xs + 2,
    right: spacing.xs + 2,
    zIndex: 2,
  },
  gym: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    position: "absolute",
    top: spacing.xs + 2,
    right: spacing.xs + 50,
    zIndex: 2,
  },
  edit: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    position: "absolute",
    top: spacing.xs + 2,
    left: spacing.xs + 2,
    zIndex: 2,
  },
  actionHover: {
    backgroundColor: "rgba(255,255,255,0.06)",
  },
  actionPressed: {
    transform: [{ scale: 0.92 }],
    opacity: 0.8,
  },
  textBox: {
    flex: 1,
    alignSelf: "stretch",
  },
  textContent: {
    flexGrow: 1,
    justifyContent: "center",
    // Deja libre la franja superior derecha donde van la estrella y el rayo,
    // así el texto (largo o pegado arriba) no arranca debajo de ellos.
    paddingTop: spacing.xl,
    paddingBottom: spacing.lg,
  },
  textInner: {
    width: "100%",
    maxWidth: Platform.OS === "web" ? 700 : undefined,
    alignSelf: "center",
    paddingHorizontal: Platform.OS === "web" ? spacing.md : 0,
  },
  text: {
    ...type.body,
    fontSize: 20,
    lineHeight: 30,
    // Sin textAlign fijo: la alineación la decide cada bloque (RichText la
    // aplica según cómo se creó), con el default por cara (dorso = centro).
  },
});
