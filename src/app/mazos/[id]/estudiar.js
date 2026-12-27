import Feather from "@expo/vector-icons/Feather";
import StarField from "../../../components/StarField";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";

import ConfettiOverlay from "../../../components/ConfettiOverlay";
import ChatAuditor from "../../../components/ChatAuditor";
import FlipCard from "../../../components/FlipCard";
import ProgressBar from "../../../components/ProgressBar";
import ReferenceNotesSheet from "../../../components/ReferenceNotesSheet";
import Skeleton from "../../../components/Skeleton";
import SwipeCard from "../../../components/SwipeCard";
import useDeckReferenceNotes from "../../../components/useDeckReferenceNotes";
import useStudyFullscreen from "../../../components/useStudyFullscreen";
import useStudyKeyboard from "../../../components/useStudyKeyboard";
import { useSyncRefresh } from "../../../components/useSyncRefresh";
import { Button, EmptyState, Pill, Screen } from "../../../components/ui";
import { getCard, listCardsByDeck, reviewCard, setCardStarred, snapshotFsrs, undoReview } from "../../../db/cards";
import { listDeckCardsNotReviewedToday } from "../../../db/progress";
import { listWeakCards } from "../../../db/stats";
import { syncReviewReminder } from "../../../lib/notifications";
import { previewIntervals } from "../../../lib/scheduler";
import { focusStudyCard } from "../../../lib/studyKeyboard";
import { buildFailedRound, shuffle } from "../../../lib/studySession";
import { loadStudySoundsEnabled, playStudySound, warmStudySounds } from "../../../lib/studySounds";
import {
  colors,
  font,
  glow,
  gradients,
  layout,
  radius,
  ratingColors,
  spacing,
  tabular,
  type,
} from "../../../theme";

// Vibración de éxito al entrar al resumen — montado solo ahí, no en cada
// render de la pantalla de estudio.
function SummaryHaptic() {
  useEffect(() => {
    playStudySound("complete");
    if (Platform.OS !== "web") {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
  }, []);
  return null;
}

// Modo Quizlet: se estudia el mazo deslizando. Alimenta el algoritmo FSRS
// igual que el repaso diario, con Gimnasio opcional para esa tarjeta. La
// sesión NO repite lo que ya estudiaste hoy en este modo (se deriva de
// review_logs, así que sobrevive a salir y volver a entrar) y, al terminar,
// ofrece una ronda extra opcional con lo que salió mal.
export default function Estudiar() {
  const { id, stars, ordered } = useLocalSearchParams();
  // "debiles" es un mazo VIRTUAL: las tarjetas con más lapses, de cualquier
  // mazo. Reusa este mismo motor (mismo swipe, mismas notas, misma ronda de
  // falladas) — solo cambia de dónde sale el pool.
  const esDebiles = id === "debiles";
  const deckId = Number(id);
  // Preferencias del sheet "¿Cómo estudiamos?": solo estrelladas / en mi orden.
  const starsOnly = stars === "1";
  const inMyOrder = ordered === "1";
  const router = useRouter();
  const { height: windowHeight } = useWindowDimensions();
  const goBack = () =>
    router.canGoBack() ? router.back() : router.replace(esDebiles ? "/progreso" : `/mazos/${deckId}`);

  // status: 'loading' | 'done-today' | 'empty' | 'empty-stars' | 'studying'
  const [status, setStatus] = useState("loading");
  const [round, setRound] = useState([]); // tarjetas de la ronda actual
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [gymArmed, setGymArmed] = useState(false);
  const [phase, setPhase] = useState("card");
  const [counts, setCounts] = useState({ good: 0, hard: 0, again: 0 });
  const [failedIds, setFailedIds] = useState([]);
  const [history, setHistory] = useState([]); // { index, cardId, prev, logId, rating }
  // Id de la tarjeta que se fue a editar: al volver a foco releemos SOLO esa.
  const pendingEditIdRef = useRef(null);
  const pendingNoteRefreshRef = useRef(false);
  const swipeRef = useRef(null);
  const [syncReload, setSyncReload] = useState(0);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [notesRefreshKey, setNotesRefreshKey] = useState(0);
  useSyncRefresh(useCallback(() => { setStatus("loading"); setSyncReload((value) => value + 1); setNotesRefreshKey((k) => k + 1); }, []));

  // keepOrder: respeta el orden manual (position) en vez de barajar.
  const startRound = useCallback((cards, keepOrder = false) => {
    setRound(
      keepOrder
        ? [...cards].sort((a, b) => (a.position ?? a.id) - (b.position ?? b.id) || a.id - b.id)
        : shuffle(cards)
    );
    setIndex(0);
    setFlipped(false);
    setGymArmed(false);
    setPhase("card");
    setCounts({ good: 0, hard: 0, again: 0 });
    setFailedIds([]);
    setHistory([]);
    setStatus("studying");
  }, []);

  useEffect(() => {
    loadStudySoundsEnabled().catch(() => {});
    warmStudySounds?.();
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      // Puntos débiles: el pool son las tarjetas que más fallaste, sin filtro
      // de "ya lo hice hoy" — la gracia es poder machacarlas.
      if (esDebiles) {
        const weak = await listWeakCards(50);
        if (!alive) return;
        if (weak.length === 0) setStatus("empty");
        else startRound(weak, false);
        return;
      }

      const [all, pool] = await Promise.all([
        listCardsByDeck(deckId),
        listDeckCardsNotReviewedToday(deckId),
      ]);
      if (!alive) return;
      const filtered = pool.filter((c) => !starsOnly || c.starred);
      if (all.length === 0) {
        setStatus("empty");
      } else if (pool.length === 0) {
        setStatus("done-today");
      } else if (filtered.length === 0) {
        setStatus("empty-stars");
      } else {
        startRound(filtered, inMyOrder);
      }
    })();
    return () => {
      alive = false;
    };
  }, [deckId, startRound, starsOnly, inMyOrder, esDebiles, syncReload]);

  const grade = async (rating) => {
    const card = round[index];
    const prev = snapshotFsrs(card);
    const updated = await reviewCard(card, rating, "quizlet");
    // Mismo motivo que en el repaso diario: la ronda de falladas se arma desde
    // `round`, así que el estado FSRS nuevo tiene que volver acá o al acertar en
    // la ronda extra se recalcula desde el estado pre-fallo y se pisa `lapses`.
    setRound((r) => r.map((c) => (c.id === card.id ? { ...c, ...updated } : c)));
    setHistory((h) => [...h, { index, cardId: card.id, prev, logId: updated.logId, rating }]);
    setCounts((c) => ({ ...c, [rating]: c[rating] + 1 }));
    if (rating === "again") setFailedIds((f) => [...f, card.id]);
    if (gymArmed) setPhase("gym");
    else next();
  };

  const next = () => {
    setFlipped(false);
    setGymArmed(false);
    setPhase("card");
    setIndex((i) => i + 1);
  };

  const undo = async () => {
    const last = history[history.length - 1];
    if (!last) return;
    await undoReview(last.cardId, last.prev, last.logId);
    playStudySound("undo");
    setHistory((h) => h.slice(0, -1));
    setCounts((c) => ({ ...c, [last.rating]: c[last.rating] - 1 }));
    if (last.rating === "again") {
      setFailedIds((f) => {
        const i = f.lastIndexOf(last.cardId);
        return i === -1 ? f : [...f.slice(0, i), ...f.slice(i + 1)];
      });
    }
    setIndex(last.index);
    setFlipped(false);
    setGymArmed(false);
    setPhase("card");
    if (Platform.OS === "web" && typeof document !== "undefined") {
      focusStudyCard(document.querySelector('[data-study-drag]'), null);
    }
  };

  const studyAgain = async () => {
    if (esDebiles) {
      startRound(await listWeakCards(50), false);
      return;
    }
    const all = await listCardsByDeck(deckId);
    const filtered = all.filter((c) => !starsOnly || c.starred);
    startRound(filtered.length > 0 ? filtered : all, inMyOrder);
  };

  const reviewFailed = () => {
    // La ronda de falladas siempre va barajada (buildFailedRound ya baraja).
    startRound(buildFailedRound(round, failedIds));
  };

  const toggleStar = async (card) => {
    const prev = card.starred ? 1 : 0;
    const v = prev ? 0 : 1;
    setRound((r) => r.map((c) => (c.id === card.id ? { ...c, starred: v } : c)));
    if (v === 1) playStudySound("star");
    if (Platform.OS !== "web") Haptics?.selectionAsync?.().catch?.(() => {});
    try {
      await setCardStarred(card.id, v);
    } catch {
      setRound((r) => r.map((c) => (c.id === card.id ? { ...c, starred: prev } : c)));
    }
  };

  // Editar la tarjeta actual sin salir del estudio: abre el editor existente y
  // marca el id para refrescarlo al volver (ver el useFocusEffect de abajo).
  const editCard = (card) => {
    pendingEditIdRef.current = card.id;
    // Se abre con el mazo de la PROPIA tarjeta: en puntos débiles la ronda
    // mezcla mazos, así que deckId no sirve como referencia.
    router.push(`/mazos/${card.deck_id}/tarjeta?cardId=${card.id}`);
  };

  // Al volver del editor, releemos SOLO la tarjeta editada y mergeamos su texto
  // en la ronda en memoria (front/back nada más, para no pisar el estado FSRS).
  // El ref evita cualquier lectura en focos normales.
  useFocusEffect(
    useCallback(() => {
      if (pendingNoteRefreshRef.current) {
        pendingNoteRefreshRef.current = false;
        setNotesRefreshKey((k) => k + 1);
      }
      const editedId = pendingEditIdRef.current;
      if (editedId == null) return;
      pendingEditIdRef.current = null;
      let alive = true;
      getCard(editedId).then((fresh) => {
        if (!alive) return;
        if (!fresh) {
          // La borró desde el editor: sale de la ronda (index cae en la siguiente).
          setRound((r) => r.filter((c) => c.id !== editedId));
          setFlipped(false);
        } else {
          setRound((r) =>
            r.map((c) => (c.id === editedId ? { ...c, front: fresh.front, back: fresh.back } : c))
          );
        }
      });
      return () => {
        alive = false;
      };
    }, [])
  );

  const sessionComplete = status === "studying" && round.length > 0 && index >= round.length;
  const activeCard = status === "studying" && index < round.length ? round[index] : null;
  const activeIntervals = useMemo(
    () => (activeCard ? previewIntervals(activeCard) : null),
    [activeCard]
  );
  const referenceNotes = useDeckReferenceNotes(activeCard?.deck_id || (!esDebiles && deckId ? deckId : null), notesRefreshKey);
  const fullscreen = useStudyFullscreen();
  const keyboardError = useStudyKeyboard({
    enabled: status === 'studying' && phase === 'card' && !sessionComplete && !referenceOpen && index < round.length,
    flipped,
    flip: () => { playStudySound("flip"); setFlipped((value) => !value); },
    grade: (rating) => swipeRef.current?.swipe(rating),
    isBusy: () => swipeRef.current?.isBusy(),
    toggleFullscreen: fullscreen.supported ? fullscreen.toggleFullscreen : undefined,
  });
  useEffect(() => {
    if (!sessionComplete) return;
    syncReviewReminder().catch(() => {});
  }, [sessionComplete]);

  if (status === "loading") {
    return (
      <Screen>
        <Stack.Screen options={{ title: "Estudiar" }} />
        <Skeleton height={8} style={{ borderRadius: 999, marginBottom: spacing.md }} />
        <Skeleton style={{ flex: 1, marginVertical: spacing.sm }} />
      </Screen>
    );
  }

  if (status === "empty") {
    return (
      <Screen>
        <Stack.Screen options={{ title: "Estudiar" }} />
        <EmptyState full icon="inbox" text="Este mazo no tiene tarjetas." />
        <Button label="Volver" kind="ghost" onPress={goBack} />
      </Screen>
    );
  }

  if (status === "empty-stars") {
    return (
      <Screen>
        <Stack.Screen options={{ title: "Estudiar" }} />
        <EmptyState full icon="star" text="No hay tarjetas con estrella para estudiar." />
        <Button label="Volver" kind="ghost" onPress={goBack} />
      </Screen>
    );
  }

  if (status === "done-today") {
    return (
      <Screen style={styles.center}>
        <Stack.Screen options={{ title: "Estudiar" }} />
        <Text style={type.title}>Ya completaste este mazo hoy</Text>
        <Text style={type.body}>Podés repasarlo de nuevo si querés reforzarlo.</Text>
        <Button label="Estudiar de nuevo" kind="primary" onPress={studyAgain} />
        <Button label="Volver" kind="ghost" onPress={goBack} />
      </Screen>
    );
  }

  if (index >= round.length) {
    const hasReviews = counts.good + counts.hard + counts.again > 0;
    return (
      <Screen style={styles.center}>
        <Stack.Screen options={{ title: "Estudiar" }} />
        <View style={styles.summaryNeon}>
          <Text style={styles.summaryTitle}>Ronda completa</Text>
          <View style={styles.summaryPills}>
            <Pill color={ratingColors.good} label={`Sabías: ${counts.good}`} />
            <Pill color={ratingColors.hard} label={`Más o menos: ${counts.hard}`} />
            <Pill color={ratingColors.again} label={`No sabías: ${counts.again}`} />
          </View>
          {failedIds.length > 0 ? (
            <Button
              label={`Repasar las falladas (${failedIds.length})`}
              kind="primary"
              onPress={reviewFailed}
            />
          ) : null}
          <Button label="Volver" onPress={goBack} />
          {history.length > 0 ? (
            <Button label="Deshacer última" kind="ghost" onPress={undo} />
          ) : null}
        </View>
        {hasReviews ? <ConfettiOverlay /> : null}
        {hasReviews ? <SummaryHaptic /> : null}
      </Screen>
    );
  }

  const card = round[index];
  const cardMaxWidth = Platform.OS === "web" ? 960 : undefined;
  const cardMaxHeight = Platform.OS === "web"
    ? Math.min(640, Math.max(420, Math.round(windowHeight * 0.8)))
    : Math.round(windowHeight * 0.82);

  if (phase === "gym") return (
    <Screen safeTop><Stack.Screen options={{ headerShown: false }} /><ChatAuditor card={card} onDone={next} /></Screen>
  );

  return (
    <Screen safeTop background={<StarField variant="study" />} style={{ maxWidth: layout.studyMaxWidth, paddingTop: spacing.xs, paddingBottom: spacing.md }}>
      <Stack.Screen options={{ title: "", headerShown: false }} />
      <View style={styles.topRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Volver"
          onPress={goBack}
          hitSlop={6}
          style={({ pressed, hovered }) => [
            styles.topIconBtn,
            hovered && styles.topIconHover,
            pressed && { opacity: 0.7 },
          ]}
        >
          <Feather name="arrow-left" size={20} color={colors.text} />
        </Pressable>
        <ProgressBar
          pct={(index / round.length) * 100}
          gradient={gradients.progress}
          style={{ flex: 1 }}
        />
        <Text style={styles.progress} numberOfLines={1}>
          {index + 1} / {round.length}
        </Text>
        {referenceNotes.length > 0 ? (
          <Pill
            icon="file-text"
            color={colors.accentText}
            label={referenceNotes.length > 1 ? `Notas (${referenceNotes.length})` : "Nota"}
            onPress={() => setReferenceOpen(true)}
            style={styles.notePill}
          />
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Deshacer calificación anterior"
          accessibilityState={{ disabled: history.length === 0 }}
          onPress={undo}
          disabled={history.length === 0}
          hitSlop={6}
          style={({ pressed, hovered }) => [
            styles.topIconBtn,
            hovered && history.length > 0 && styles.topIconHover,
            pressed && { opacity: 0.7 },
            { opacity: history.length === 0 ? 0.2 : 0.85 },
          ]}
        >
          <Feather name="rotate-ccw" size={18} color={colors.textMuted} />
        </Pressable>
        {fullscreen.supported ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={fullscreen.isFullscreen ? "Salir de pantalla completa" : "Pantalla completa"}
            accessibilityState={{ selected: fullscreen.isFullscreen }}
            onPress={() => {
              fullscreen.toggleFullscreen();
              if (Platform.OS === "web" && typeof document !== "undefined") {
                focusStudyCard(document.querySelector('[data-study-drag]'), null);
              }
            }}
            hitSlop={6}
            style={({ pressed, hovered }) => [
              styles.topIconBtn,
              hovered && styles.topIconHover,
              pressed && { opacity: 0.7 },
            ]}
          >
            <Feather
              name={fullscreen.isFullscreen ? "minimize-2" : "maximize-2"}
              size={18}
              color={fullscreen.isFullscreen ? colors.accentText : colors.textMuted}
            />
          </Pressable>
        ) : null}
      </View>
      {esDebiles && card.deck_name ? (
        <Text style={styles.deckCaption} numberOfLines={1}>
          {card.deck_name}
        </Text>
      ) : null}

      <View style={styles.cardStage}>
        <View style={[styles.cardFrame, ...(cardMaxWidth ? [{ maxWidth: cardMaxWidth }] : []), { maxHeight: cardMaxHeight }]}>
          <SwipeCard
            ref={swipeRef}
            cardId={card.id}
            intervals={activeIntervals}
            onSwipeStart={(rating) => playStudySound(rating)}
            onSwipeLeft={() => grade("again")}
            onSwipeRight={() => grade("good")}
            onSwipeUp={() => grade("hard")}
          >
            <FlipCard
              cardId={card.id}
              front={card.front}
              back={card.back}
              flipped={flipped}
              onFlip={() => {
                playStudySound("flip");
                setFlipped((f) => !f);
              }}
              starred={!!card.starred}
              onToggleStar={() => toggleStar(card)}
              onEdit={() => editCard(card)}
              gymArmed={gymArmed}
              onToggleGym={() => {
                setGymArmed((value) => {
                  if (!value) playStudySound("gym");
                  return !value;
                });
              }}
            />
          </SwipeCard>
        </View>
      </View>

      {flipped && (card.lapses || 0) >= 3 && !gymArmed ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Armar Gimnasio para reformular esta tarjeta con fallos"
          onPress={() => {
            playStudySound("gym");
            setGymArmed(true);
          }}
          style={({ pressed }) => [styles.leechHint, pressed && { opacity: 0.75 }]}
        >
          <Feather name="zap" size={14} color="#C9A8FF" />
          <Text style={styles.leechHintText}>
            {`Fallada ${card.lapses} veces · Tocá para reformularla en el Gimnasio al calificar`}
          </Text>
        </Pressable>
      ) : null}
      {gymArmed ? <Text style={{ ...type.small, textAlign: "center", color: colors.textMuted }}>Después de calificar, abrimos el Gimnasio para esta tarjeta.</Text> : null}
      {!!keyboardError && <Text style={{ color: colors.danger, textAlign: 'center' }}>{keyboardError}</Text>}
      <ReferenceNotesSheet
        visible={referenceOpen}
        notes={referenceNotes}
        deckName={card.deck_name || ""}
        onClose={() => setReferenceOpen(false)}
        onEditNote={(noteId) => {
          setReferenceOpen(false);
          pendingNoteRefreshRef.current = true;
          router.push(`/notas/${noteId}`);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.md,
  },
  topRow: {
    minHeight: 38,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  topIconBtn: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  topIconHover: {
    backgroundColor: colors.surfaceHigh,
  },
  notePill: {
    minHeight: 34,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  progress: {
    ...type.small,
    fontSize: 13,
    lineHeight: 18,
    ...font(600),
    ...tabular,
  },
  deckCaption: {
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
    textAlign: "center",
    marginBottom: spacing.xs,
  },
  cardStage: {
    flex: 1,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.sm,
  },
  cardFrame: {
    width: "100%",
    flex: 1,
  },
  leechHint: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    gap: 6,
    marginTop: spacing.sm,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: "rgba(158,110,222,0.35)",
    backgroundColor: "rgba(158,110,222,0.10)",
  },
  leechHintText: {
    fontSize: 12,
    color: "#C9A8FF",
    ...font(600),
    flexShrink: 1,
  },
  summaryNeon: {
    alignSelf: "stretch",
    alignItems: "center",
    gap: spacing.md,
    padding: spacing.lg,
    backgroundColor: colors.surfaceCard,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.cyanBorder,
    ...glow.cyan,
  },
  summaryTitle: {
    ...type.title,
  },
  summaryPills: {
    flexDirection: "row",
    gap: spacing.sm,
  },
});
