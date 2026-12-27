import Feather from "@expo/vector-icons/Feather";
import { LinearGradient } from "expo-linear-gradient";
import { Stack, useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { databaseErrorMessage } from "../../../lib/databaseError";
import ActionSheet from "../../../components/ActionSheet";
import AssociatedNotesSection from "../../../components/AssociatedNotesSection";
import DeckFilesSection from "../../../components/DeckFilesSection";
import CardActions from "../../../components/CardActions";
import { moveManagedCard, removeManagedCard } from "../../../lib/cardManagement";
import DeckMoveSheet from "../../../components/DeckMoveSheet";
import LibraryBreadcrumbs from "../../../components/LibraryBreadcrumbs";
import Collapsible from "../../../components/Collapsible";
import ConfirmDeleteSheet from "../../../components/ConfirmDeleteSheet";
import useCardAutosaveLifecycle from "../../../components/useCardAutosaveLifecycle";
import EditableCardRow from "../../../components/EditableCardRow";
import GlowPressable from "../../../components/GlowPressable";
import IconPicker from "../../../components/IconPicker";
import PercentSlider from "../../../components/PercentSlider";
import ProgressBar from "../../../components/ProgressBar";
import Stagger from "../../../components/Stagger";
import Toast from "../../../components/Toast";
import { Button, Chip, EmptyState, Field, InlineAdd, Pill, Screen, confirmAsync } from "../../../components/ui";
import { useDesktopBeforeNavigate } from "../../../components/DesktopShell";
import {
  createCard,
  getCard,
  listCardsByDeck,
  setCardPositions,
  setCardStarred,
  setCardSuspended,
} from "../../../db/cards";
import {
  deleteDeck,
  ensureTag,
  getDeck,
  listTags,
  renameDeck,
  setDeckTags,
  updateDeckIcon,
  updateDeckPriority,
} from "../../../db/decks";
import { listFolders } from "../../../db/folders";
import { addDeckFiles, deleteDeckFile, listDeckFilesMeta, MAX_DECK_FILES } from "../../../db/deckFiles";
import { createNote, listNotesForDeck } from "../../../db/notes";
import { getDeckDailyProgress } from "../../../db/progress";
import { getDeckRecallScore } from "../../../db/stats";
import { getSetting, setSetting, listCardDrafts } from "../../../db/settings";
import { createCardAutosave, readCardDraft } from "../../../lib/cardAutosave";
import { exportDeck } from "../../../lib/backupIO";
import { pickDeckFiles } from "../../../lib/files";
import { filterDeckCards } from "../../../lib/search";
import { colors, font, glow, gradients, radius, spacing, type } from "../../../theme";

// Botón destacado con la visual del hero de Inicio (degradado azul).
// Se usa arriba del mazo y como "Empezar" del sheet de estudio. El halo cobalto
// aparece SOLO al tocarlo (o con el mouse encima en la web).
export function HeroButton({ label, onPress, style }) {
  return (
    <GlowPressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={[styles.heroBtnOuter, style]}>
      <LinearGradient
        colors={gradients.hero}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.heroBtn}
      >
        <Text style={styles.heroBtnLabel}>{label}</Text>
      </LinearGradient>
    </GlowPressable>
  );
}

export default function DetalleMazo() {
  const { id } = useLocalSearchParams();
  const deckId = Number(id);
  const router = useRouter();
  const navigation = useNavigation();

  const [deck, setDeck] = useState(null);
  const [cards, setCards] = useState([]);
  const [allTags, setAllTags] = useState([]);
  const [folders, setFolders] = useState([]);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState(null);
  const [moveResult, setMoveResult] = useState(null);
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState("");
  const [showIconPicker, setShowIconPicker] = useState(false);
  const [progress, setProgress] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [studySheet, setStudySheet] = useState(false);
  const [starsOnly, setStarsOnly] = useState(false);
  const [ordered, setOrdered] = useState(false);
  const [recallScore, setRecallScore] = useState(null);
  // Modo edición: todas las tarjetas abiertas, se editan sin entrar a cada una.
  // activeId es la única que monta editores de verdad (ver EditableCardRow).
  const [twoColumns, setTwoColumns] = useState(false);
  const [cardsWidth, setCardsWidth] = useState(0);
  const [activeId, setActiveId] = useState(null);
  const [draft, setDraft] = useState({ front: "", back: "" });
  const [editError, setEditError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loadedDeckId, setLoadedDeckId] = useState(null);
  const [cardQuery, setCardQuery] = useState("");
  const [cardFilter, setCardFilter] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [cardMenu, setCardMenu] = useState(null);
  const [deckNotes, setDeckNotes] = useState([]);
  const [deckFiles, setDeckFiles] = useState([]);
  const [attachingFiles, setAttachingFiles] = useState(false);
  const allowNavigationRef = useRef(false);
  const savingDraftRef = useRef(false);
  const cardsRef = useRef(cards);
  const activeIdRef = useRef(activeId);
  const draftRef = useRef(draft);
  const autosaveRef = useRef(null);
  const activationRef = useRef(0);

  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);
  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  const load = useCallback(async () => {
    try {
      if (autosaveRef.current && !await autosaveRef.current.flush()) return;
      const d = await getDeck(deckId);
      setDeck(d);
      if (!d) {
        setLoadError("Este mazo ya no está disponible.");
        return;
      }
      setName(d.name);
      const [
        rawCards,
        localDrafts,
        newDraft,
        tags,
        folderList,
        deckProgress,
        score,
        notesResult,
        filesMeta,
      ] = await Promise.all([
        listCardsByDeck(deckId),
        listCardDrafts(deckId),
        readCardDraft(deckId),
        listTags(),
        listFolders(),
        getDeckDailyProgress(deckId),
        getDeckRecallScore(deckId),
        listNotesForDeck(deckId),
        listDeckFilesMeta(deckId),
      ]);
      const loadedCards = rawCards.map((card) => ({
        ...card,
        localKey: cardsRef.current.find((item) => item.id === card.id)?.localKey,
      }));
      for (const card of loadedCards) {
        const local = localDrafts.find((draft) => (draft.cardId || draft.keyId) === card.id);
        if (local) { card.front = local.front; card.back = local.back; }
      }
      if (newDraft && !newDraft.cardId) {
        loadedCards.push({
          id: "new",
          localKey: cardsRef.current.find((item) => item.id === "new")?.localKey || "restored-new",
          deck_id: deckId,
          source: "manual",
          front: newDraft.front,
          back: newDraft.back,
        });
      }
      cardsRef.current = loadedCards;
      setCards(loadedCards);
      setLoadedDeckId(deckId);
      setAllTags(tags);
      setFolders(folderList);
      setProgress(deckProgress);
      setRecallScore(score);
      setDeckNotes(notesResult?.all || []);
      setDeckFiles(filesMeta || []);
      setLoadError("");
    } catch (error) {
      setLoadError(databaseErrorMessage(error, "No pudimos cargar este mazo."));
    }
  }, [deckId]);

  const refresh = useCallback(() => {
    allowNavigationRef.current = false;
    load();
  }, [load]);

  useFocusEffect(refresh);

  // Última elección del sheet de estudio (persistida en settings).
  useEffect(() => {
    if (Platform.OS === 'web') getSetting('desktopDeckColumns', 1).then((columns) => setTwoColumns(columns === 2));
    getSetting("studyPrefs", { starsOnly: false, ordered: false }).then((p) => {
      setStarsOnly(!!p.starsOnly);
      setOrdered(!!p.ordered);
    });
  }, []);

  const commitDraft = useCallback(async () => autosaveRef.current ? autosaveRef.current.flush() : true, []);
  useCardAutosaveLifecycle(autosaveRef);

  useDesktopBeforeNavigate(commitDraft);

  useEffect(() => {
    const unsubscribe = navigation.addListener("beforeRemove", (event) => {
      if (activeId == null || allowNavigationRef.current) return;
      event.preventDefault();
      if (savingDraftRef.current) return;
      savingDraftRef.current = true;
      commitDraft()
        .then((saved) => {
          if (!saved) return;
          allowNavigationRef.current = true;
          navigation.dispatch(event.data.action);
        })
        .finally(() => {
          savingDraftRef.current = false;
        });
    });
    return unsubscribe;
  }, [activeId, commitDraft, navigation]);

  const handleAttachDeckFiles = async () => {
    if (attachingFiles || deckFiles.length >= MAX_DECK_FILES) return;
    setAttachingFiles(true);
    setEditError("");
    try {
      const picked = await pickDeckFiles({ maxCount: MAX_DECK_FILES - deckFiles.length });
      if (picked.length) {
        await addDeckFiles(deckId, picked);
        setDeckFiles(await listDeckFilesMeta(deckId));
      }
    } catch (error) {
      setEditError(databaseErrorMessage(error, "No pudimos adjuntar el archivo al mazo."));
    } finally {
      setAttachingFiles(false);
    }
  };

  const handleDeleteDeckFile = async (file) => {
    const ok = await confirmAsync(
      "Quitar archivo",
      `¿Querés quitar "${file.name}" de este mazo?`
    );
    if (!ok) return;
    try {
      await deleteDeckFile(file.id);
      setDeckFiles(await listDeckFilesMeta(deckId));
    } catch (error) {
      setEditError(databaseErrorMessage(error, "No pudimos quitar el archivo del mazo."));
    }
  };

  const toggleStar = useCallback(async (cardId) => {
    const item = cardsRef.current.find((card) => card.id === cardId);
    if (!item) return;
    const prev = item.starred ? 1 : 0;
    const starred = prev ? 0 : 1;
    setCards((current) => {
      const next = current.map((card) =>
        card.id === cardId ? { ...card, starred } : card
      );
      cardsRef.current = next;
      return next;
    });
    try {
      await setCardStarred(cardId, starred);
    } catch (error) {
      setCards((current) => {
        const next = current.map((card) =>
          card.id === cardId ? { ...card, starred: prev } : card
        );
        cardsRef.current = next;
        return next;
      });
      setEditError(databaseErrorMessage(error, "No pudimos actualizar la tarjeta destacada."));
    }
  }, []);

  const toggleSuspended = useCallback(async (cardId) => {
    const item = cardsRef.current.find((card) => card.id === cardId);
    if (!item) return;
    const suspended = item.suspended ? 0 : 1;
    await setCardSuspended(cardId, suspended);
    setCards((current) => {
      const next = current.map((card) =>
        card.id === cardId ? { ...card, suspended } : card
      );
      cardsRef.current = next;
      return next;
    });
    getDeckDailyProgress(deckId).then(setProgress).catch(() => {});
    getDeckRecallScore(deckId).then(setRecallScore).catch(() => {});
  }, [deckId]);

  const cardKey = (card) => card.localKey || card.id;
  const managedOperation = async (target, targetDeckId) => {
    activationRef.current++;
    const key = cardKey(target);
    const resolveCard = () => cardsRef.current.find((item) => cardKey(item) === key);
    const current = resolveCard();
    const active = current && current.id === activeIdRef.current;
    const autosave = active ? autosaveRef.current : null;
    const options = { deckId, autosave, resolveCard, targetDeckId };
    const removed = targetDeckId == null ? await removeManagedCard(options) : await moveManagedCard(options);
    if (active) {
      activationRef.current++;
      autosaveRef.current = null; activeIdRef.current = null; setActiveId(null);
    }
    cardsRef.current = cardsRef.current.filter((item) => cardKey(item) !== cardKey(removed));
    setCards(cardsRef.current); setEditError("");
    if (targetDeckId != null) setMoveResult({ targetDeckId });
    getDeckDailyProgress(deckId).then(setProgress).catch(() => {});
    getDeckRecallScore(deckId).then(setRecallScore).catch(() => {});
  };

  const activateRow = useCallback(async (cardId) => {
    if (cardId === activeIdRef.current) return;
    const activation = ++activationRef.current;
    if (!await commitDraft()) return;
    setCards([...cardsRef.current]);
    const card = cardsRef.current.find((candidate) => candidate.id === cardId);
    if (!card) return;
    const restored = await readCardDraft(deckId, cardId === "new" ? null : cardId);
    if (activation !== activationRef.current) return;
    const nextDraft = restored || { front: card.front, back: card.back };
    autosaveRef.current = createCardAutosave({ deckId, card: cardId === "new" ? null : card, restored,
      onStatus: (_status, error) => setEditError(error || ""),
      onSaved: (saved) => {
        const created = cardId === "new" && cardsRef.current.some((item) => item.id === "new");
        const next = cardsRef.current.map((item) => item.id === cardId || item.id === saved.id ? {
          ...item, id: saved.id, deck_id: saved.deck_id, source: saved.source, front: saved.front, back: saved.back,
        } : item);
        cardsRef.current = next;
        setCards(next);
        if (created) getDeckDailyProgress(deckId).then(setProgress).catch(() => {});
        if (activeIdRef.current === cardId) { activeIdRef.current = saved.id; setActiveId(saved.id); }
      },
    });
    activeIdRef.current = cardId;
    draftRef.current = nextDraft;
    setActiveId(cardId); setDraft(nextDraft);
    if (restored) autosaveRef.current.change(nextDraft);
  }, [commitDraft, deckId]);

  const changeDraft = useCallback((nextDraft) => {
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    autosaveRef.current?.change(nextDraft);
    // Actualiza cardsRef sin llamar setCards en cada tecla para que React.memo
    // mantenga congeladas las demás filas en mazos grandes.
    cardsRef.current = cardsRef.current.map((card) =>
      card.id === activeIdRef.current ? { ...card, ...nextDraft } : card
    );
  }, []);

  const addInlineCard = async () => {
    if (!await commitDraft()) return;
    setCardQuery(""); setCardFilter(null);
    if (!cardsRef.current.some((card) => card.id === "new")) {
      const next = [...cardsRef.current, { id: "new", localKey: `draft-${Date.now()}`, source: "manual", front: "", back: "" }];
      cardsRef.current = next; setCards(next);
    }
    await activateRow("new");
  };

  const duplicateCard = useCallback(async (targetCard) => {
    if (!targetCard || targetCard.id === "new") return;
    if (!await commitDraft()) return;
    const source = cardsRef.current.find((item) => item.id === targetCard.id) || targetCard;
    try {
      const newId = await createCard({
        deckId,
        front: source.front,
        back: source.back,
        source: "manual",
      });
      const created = (await getCard(newId)) || {
        id: newId,
        deck_id: deckId,
        source: "manual",
        front: source.front,
        back: source.back,
      };
      const pending = cardsRef.current.filter((item) => item.id === "new");
      const persisted = cardsRef.current.filter((item) => item.id !== "new");
      const next = [...persisted, created, ...pending];
      cardsRef.current = next;
      setCards(next);
      setCardQuery("");
      setCardFilter(null);
      getDeckDailyProgress(deckId).then(setProgress).catch(() => {});
      await activateRow(created.id);
    } catch (error) {
      setEditError(databaseErrorMessage(error, "No pudimos duplicar la tarjeta."));
    }
  }, [activateRow, commitDraft, deckId]);

  const openGym = useCallback(async (cardId) => {
    if (await commitDraft()) router.push(`/gimnasio/nueva?cardId=${cardId}`);
  }, [commitDraft, router]);

  const shareDeck = async () => {
    if (!await commitDraft()) return;
    try { await exportDeck(deckId); }
    catch (error) { setEditError(error.message || "No pudimos exportar el mazo."); }
  };

  const toggleDetails = () => {
    setShowDetails((value) => !value);
  };

  const visibleCards = useMemo(
    () => filterDeckCards(cards, cardQuery, cardFilter),
    [cards, cardQuery, cardFilter]
  );

  const moveCard = useCallback(async (cardId, offset) => {
    if (!await commitDraft()) return;
    const pending = cardsRef.current.filter((card) => card.id === "new");
    const next = cardsRef.current.filter((card) => card.id !== "new");
    const from = next.findIndex((card) => card.id === cardId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= next.length) return;
    [next[from], next[to]] = [next[to], next[from]];
    try {
      await setCardPositions(deckId, next.map((card) => card.id));
      cardsRef.current = [...next, ...pending];
      setCards(cardsRef.current);
    } catch {
      setEditError("No pudimos guardar el orden.");
    }
  }, [commitDraft, deckId]);

  if (!deck || loadedDeckId !== deckId) {
    return (
      <Screen>
        <Stack.Screen options={{ title: "Mazo" }} />
        {!loadError && <EmptyState text="Cargando tarjetas…" icon="layers" full />}
        <Toast message={loadError} onRetry={load} />
      </Screen>
    );
  }

  const deckTagIds = deck.tags.map((t) => t.id);
  const starredCount = cards.filter((c) => c.starred).length;
  const filteringCards = !!cardQuery.trim() || cardFilter != null;
  const gridColumns = twoColumns && cardsWidth >= 740 ? 2 : 1;
  const cardGrid = (children) => Platform.OS === 'web'
    ? <View onLayout={(event) => setCardsWidth(event.nativeEvent.layout.width)}><div data-deck-columns={gridColumns} style={{ columnCount: gridColumns, columnGap: 20 }}>{children}</div></View>
    : <View style={{ gap: spacing.sm }}>{children}</View>;
  const toggleColumns = async () => {
    const next = !twoColumns;
    setTwoColumns(next);
    try { await setSetting('desktopDeckColumns', next ? 2 : 1); }
    catch { setEditError('No pudimos recordar la vista elegida.'); }
  };

  const toggleTag = async (tagId) => {
    const prevTags = deck.tags;
    const hasTag = deckTagIds.includes(tagId);
    const nextIds = hasTag ? deckTagIds.filter((t) => t !== tagId) : [...deckTagIds, tagId];
    const nextTags = hasTag
      ? prevTags.filter((t) => t.id !== tagId)
      : [...prevTags, allTags.find((t) => t.id === tagId)].filter(Boolean);
    setDeck((current) => (current ? { ...current, tags: nextTags } : current));
    try {
      await setDeckTags(deckId, nextIds);
      load();
    } catch (error) {
      setDeck((current) => (current ? { ...current, tags: prevTags } : current));
      setEditError(databaseErrorMessage(error, "No pudimos actualizar las etiquetas."));
    }
  };

  const addTag = async (tagName) => {
    const tagId = await ensureTag(tagName);
    if (!deckTagIds.includes(tagId)) await setDeckTags(deckId, [...deckTagIds, tagId]);
    load();
  };

  const saveName = async () => {
    try {
      if (name.trim()) await renameDeck(deckId, name);
      setEditingName(false); await load();
    } catch { setEditError("No pudimos renombrar el mazo. El nombre sigue abierto para reintentar."); }
  };

  const onDelete = () => setDeleteOpen(true);

  const startStudy = async () => {
    if (!await commitDraft()) return;
    const stars = starsOnly && starredCount > 0;
    await setSetting("studyPrefs", { starsOnly: stars, ordered });
    setStudySheet(false);
    router.push(`/mazos/${deckId}/estudiar?stars=${stars ? 1 : 0}&ordered=${ordered ? 1 : 0}`);
  };


  return (
    <Screen>
      <Stack.Screen
        options={{
          headerShown: Platform.OS !== 'web',
          title: deck.name,
          headerTitle: () => (
            <Pressable accessibilityRole="button" accessibilityLabel="Renombrar mazo" onPress={() => setEditingName(true)} style={styles.headerTitleBtn}>
              <Text style={styles.headerTitleText} numberOfLines={1}>{deck.name}</Text>
              <Feather name="edit-2" size={14} color={colors.textMuted} />
            </Pressable>
          ),
          headerRight: () => <View style={{ flexDirection: "row" }}>
            <Pressable accessibilityRole="button" accessibilityLabel="Opciones del mazo" onPress={() => setMenuOpen(true)} style={styles.cardAction}><Feather name="more-horizontal" size={22} color={colors.text} /></Pressable>
          </View>,
        }}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: spacing.xl }}>
        <LibraryBreadcrumbs folders={folders} folderId={deck.folder_id} deckName={deck.name} onNavigate={async (route) => { if (await commitDraft()) router.dismissTo(route); }} />
        {Platform.OS === "web" && <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 20 }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Renombrar mazo" style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 }} onPress={() => setEditingName(true)}>
            <Text style={[type.heading, { fontSize: 28, flexShrink: 1 }]} numberOfLines={2}>{deck.name}</Text>
            <Feather name="edit-2" size={16} color={colors.textMuted} />
          </Pressable>
          <Button label="Estudiar" kind="primary" onPress={() => setStudySheet(true)} />
          <Pressable accessibilityRole="button" accessibilityLabel="Opciones del mazo" onPress={() => setMenuOpen(true)} style={{ padding: 10 }}><Feather name="more-horizontal" size={20} color={colors.textMuted} /></Pressable>
        </View>}
        <View style={{ gap: spacing.md }}>
          <Stagger>
          {editingName ? (
            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              <Field value={name} onChangeText={setName} style={{ flex: 1 }} autoFocus onBlur={saveName} onSubmitEditing={saveName} />
            </View>
          ) : Platform.OS !== "web" ? (
            <HeroButton
              label="ESTUDIAR AHORA"
              onPress={() => setStudySheet(true)}
              style={{ marginTop: 4, marginBottom: 12 }}
            />
          ) : null}

          {progress && progress.total > 0 ? (
            <View style={styles.progressPanel}>
              <View style={styles.progressHead}>
                <View style={{ gap: 2 }}>
                  <Text style={type.label}>Progreso de hoy</Text>
                  <Text style={type.small}>
                    {progress.reviewedToday}/{progress.total} tarjetas repasadas
                  </Text>
                </View>
                {recallScore != null ? (
                  <Pill label={`Recuerdo ${recallScore}%`} color={colors.successBright} labelStyle={Platform.OS === 'web' ? { fontSize: 14 } : undefined} style={Platform.OS === 'web' ? { paddingHorizontal: 14, paddingVertical: 8 } : undefined} />
                ) : null}
              </View>
              <ProgressBar pct={progress.pct} gradient={gradients.progress} glowStyle={glow.green} />
            </View>
          ) : null}

          <Collapsible triggerHidden open={showDetails}>
              <View style={{ gap: spacing.sm }}>
                <Text style={type.label}>Etiquetas</Text>
                <View style={styles.tagRow}>
                  {allTags.map((t) => (
                    <Chip
                      key={t.id}
                      label={t.name}
                      active={deckTagIds.includes(t.id)}
                      onPress={() => toggleTag(t.id)}
                    />
                  ))}
                </View>
                <InlineAdd placeholder="Etiqueta nueva…" onSubmit={addTag} />
              </View>

              <View style={{ gap: spacing.sm }}>
                <Text style={type.label}>Prioridad en el repaso diario</Text>
                <PercentSlider
                  value={deck.priority}
                  onChange={async (p) => {
                    await updateDeckPriority(deckId, p);
                    load();
                  }}
                />
              </View>

              <View style={{ gap: spacing.sm }}>
                <Pressable
                  onPress={() => setShowIconPicker((s) => !s)}
                  style={({ pressed }) => [styles.iconRow, pressed && { opacity: 0.7 }]}
                >
                  <Feather name={deck.icon || "book"} size={20} color={colors.accentText} />
                  <Text style={type.small}>
                    {showIconPicker ? "Elegí un ícono para el mazo" : "Cambiar ícono"}
                  </Text>
                </Pressable>
                {showIconPicker ? (
                  <IconPicker
                    value={deck.icon || "book"}
                    onChange={async (icon) => {
                      await updateDeckIcon(deckId, icon);
                      setShowIconPicker(false);
                      load();
                    }}
                  />
                ) : null}
              </View>
          </Collapsible>

          <AssociatedNotesSection
            notes={deckNotes}
            emptyText="Todavía no hay notas vinculadas a este mazo o a su carpeta."
            onOpenNote={async (noteId) => {
              if (await commitDraft()) router.push(`/notas/${noteId}`);
            }}
            onCreateNote={async () => {
              if (!(await commitDraft())) return;
              try {
                const noteId = await createNote({ deckIds: [deckId] });
                router.push(`/notas/${noteId}`);
              } catch (error) {
                setEditError(databaseErrorMessage(error, "No pudimos crear la nota."));
              }
            }}
          />

          <DeckFilesSection
            files={deckFiles}
            maxFiles={MAX_DECK_FILES}
            busy={attachingFiles}
            onAttach={handleAttachDeckFiles}
            onDelete={handleDeleteDeckFile}
          />

          {cards.length > 0 ? (
            <View style={{ gap: spacing.sm }}>
              <View style={styles.searchFilterRow}>
                <View style={[styles.cardSearch, { flex: 1, minWidth: 0 }]}>
                  <Feather name="search" size={17} color={colors.textMuted} />
                  <Field
                    value={cardQuery}
                    onChangeText={setCardQuery}
                    placeholder="Buscar dentro del mazo…"
                    style={styles.cardSearchField}
                  />
                  {cardQuery ? (
                    <Pressable accessibilityRole="button" accessibilityLabel="Limpiar búsqueda" onPress={() => setCardQuery("")} hitSlop={8}>
                      <Feather name="x" size={17} color={colors.textMuted} />
                    </Pressable>
                  ) : null}
                </View>
                <Button label={`Filtros${cardFilter ? " (1)" : ""}`} kind={filtersOpen || cardFilter != null ? "primary" : "ghost"} onPress={() => setFiltersOpen((open) => !open)} />
              </View>
              {filtersOpen || cardFilter != null ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: spacing.sm, paddingRight: spacing.md }}
                >
                  <Chip
                    label="Todas"
                    active={cardFilter == null}
                    onPress={() => setCardFilter(null)}
                  />
                  <Chip
                    label="⭐"
                    accessibilityLabel="Destacadas"
                    active={cardFilter === "starred"}
                    onPress={() => setCardFilter(cardFilter === "starred" ? null : "starred")}
                  />
                  <Chip
                    label="⚡ Ideas"
                    accessibilityLabel="Ideas del Gimnasio"
                    active={cardFilter === "idea"}
                    onPress={() => setCardFilter(cardFilter === "idea" ? null : "idea")}
                  />
                  <Chip
                    label="Con IA"
                    active={cardFilter === "unreviewed"}
                    onPress={() =>
                      setCardFilter(cardFilter === "unreviewed" ? null : "unreviewed")
                    }
                  />
                  <Chip
                    label="Con fallos"
                    active={cardFilter === "weak"}
                    onPress={() => setCardFilter(cardFilter === "weak" ? null : "weak")}
                  />
                  <Chip
                    label="Nuevas"
                    active={cardFilter === "new"}
                    onPress={() => setCardFilter(cardFilter === "new" ? null : "new")}
                  />
                  <Chip
                    label="Vencidas hoy"
                    active={cardFilter === "due"}
                    onPress={() => setCardFilter(cardFilter === "due" ? null : "due")}
                  />
                  <Chip
                    label="Suspendidas"
                    active={cardFilter === "suspended"}
                    onPress={() =>
                      setCardFilter(cardFilter === "suspended" ? null : "suspended")
                    }
                  />
                </ScrollView>
              ) : null}
              <View style={styles.cardsToolbar}>
                <Text style={type.label}>
                  {filteringCards
                    ? `${visibleCards.length} de ${cards.length} ${cards.length === 1 ? "tarjeta" : "tarjetas"}`
                    : `${cards.length} ${cards.length === 1 ? "tarjeta" : "tarjetas"}`}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Agregar tarjeta al mazo"
                  onPress={addInlineCard}
                  hitSlop={6}
                  style={({ pressed }) => [styles.quickAddBtn, pressed && { opacity: 0.7 }]}
                >
                  <Feather name="plus" size={15} color={colors.accentText} />
                  <Text style={styles.quickAddLabel}>Nueva</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {reordering && <View style={styles.tagRow}><Text style={type.small}>Usá las flechas para ordenar las tarjetas.</Text><Button label="Listo" kind="ghost" onPress={() => setReordering(false)} /></View>}
          {cards.length === 0 ? (
            <EmptyState text="Este mazo no tiene tarjetas todavía." />
          ) : visibleCards.length === 0 ? (
            <EmptyState text="No hay tarjetas que coincidan con este filtro." icon="search" />
          ) : cardGrid(visibleCards.map((item, i) => (
            <EditableCardRow key={item.localKey || item.id} card={item} index={i} total={visibleCards.length}
              active={activeId === item.id} draft={activeId === item.id ? draft : null}
              onActivate={activateRow} onChangeDraft={changeDraft}
              onToggleStar={item.id === "new" ? null : toggleStar}
              onOptions={setCardMenu}
              onDuplicate={item.id === "new" ? null : duplicateCard}
              onGym={item.id === "new" ? null : openGym}
              onMove={reordering && !filteringCards && item.id !== "new" ? moveCard : null} />
          )))}

          <Pressable
            accessibilityRole="button" accessibilityLabel="Nueva tarjeta"
            onPress={addInlineCard}
            style={({ pressed }) => [styles.addRow, pressed && { opacity: 0.7 }]}
          >
            <Feather name="plus" size={22} color={colors.accentText} />
          </Pressable>
          </Stagger>
        </View>
      </ScrollView>

      <CardActions card={cardMenu} onClose={() => setCardMenu(null)} onDelete={(card) => managedOperation(card)} onMove={managedOperation} onSuspend={(card) => toggleSuspended(card.id)} onError={setEditError} />
      <ConfirmDeleteSheet visible={deleteOpen} name={deck.name} description={`Se borrará el mazo con sus ${cards.length} tarjetas. No se puede deshacer.`} onClose={() => setDeleteOpen(false)} onConfirm={async () => {
        const autosave = autosaveRef.current;
        activationRef.current++; await autosave?.pause();
        try { await deleteDeck(deckId); autosave?.forget(); }
        catch (error) { autosave?.resume(); throw error; }
        autosaveRef.current = null; allowNavigationRef.current = true; activeIdRef.current = null; setActiveId(null);
        if (router.canGoBack()) router.back(); else router.replace("/biblioteca");
      }} />
      <ActionSheet
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        title={deck.name}
        options={[
          ...(Platform.OS === "web" ? [{ icon: twoColumns ? "list" : "columns", label: twoColumns ? "Mostrar en lista" : "Mostrar en dos columnas", onPress: toggleColumns }] : []),
          { icon: "share-2", label: "Compartir / Exportar", onPress: shareDeck },
          { icon: "folder", label: "Mover mazo", onPress: async () => { if (await commitDraft()) { setMoveTarget(deck.folder_id ?? null); setMoveOpen(true); } } },
          { icon: "list", label: "Ordenar tarjetas", onPress: () => { setCardQuery(""); setCardFilter(null); setReordering(true); } },
          { icon: "cpu", label: "Generar tarjetas con IA", onPress: async () => { if (await commitDraft()) router.push(`/crear/ia?deckId=${deckId}`); } },
          {
            icon: "sliders",
            label: showDetails ? "Ocultar detalles" : "Editar detalles",
            onPress: toggleDetails,
          },
          ...(cards.length > 0
            ? [
                {
                  icon: "message-circle",
                  label: "Pensar una tarjeta",
                  onPress: () => router.push(`/gimnasio/nueva?deckId=${deckId}`),
                },
              ]
            : []),
          { icon: "trash-2", label: "Borrar mazo", destructive: true, onPress: onDelete },
        ]}
      />

      <DeckMoveSheet visible={moveOpen} deckId={deckId} targetFolderId={moveTarget} onClose={() => setMoveOpen(false)} onMoved={async (result) => { setMoveResult(result); await load(); }} />
      <ActionSheet
        visible={studySheet}
        onClose={() => setStudySheet(false)}
        title="¿Cómo estudiamos?"
      >
        <Text style={type.label}>Tarjetas</Text>
        <View style={styles.tagRow}>
          <Chip label="Todas" active={!starsOnly} onPress={() => setStarsOnly(false)} />
          <View style={{ opacity: starredCount === 0 ? 0.4 : 1 }}>
            <Chip
              label={`Solo ⭐ (${starredCount})`}
              accessibilityLabel={`Solo destacadas (${starredCount})`}
              active={starsOnly && starredCount > 0}
              onPress={() => starredCount > 0 && setStarsOnly(true)}
            />
          </View>
        </View>
        <Text style={[type.label, { marginTop: spacing.sm }]}>Orden</Text>
        <View style={styles.tagRow}>
          <Chip label="Barajado" active={!ordered} onPress={() => setOrdered(false)} />
          <Chip label="Mi orden" active={ordered} onPress={() => setOrdered(true)} />
        </View>
        <HeroButton label="Empezar" onPress={startStudy} style={{ marginTop: spacing.md }} />
      </ActionSheet>

      <Toast message={moveResult ? moveResult.targetDeckId ? 'Tarjeta movida. Su historial se conservó.' : 'Mazo movido. Sus tarjetas e historial se conservaron.' : ''} tone="success" onDismiss={() => setMoveResult(null)} onAction={moveResult ? () => { const route = moveResult.targetDeckId ? `/mazos/${moveResult.targetDeckId}` : moveResult.targetFolderId == null ? '/biblioteca' : `/carpetas/${moveResult.targetFolderId}`; setMoveResult(null); router.push(route); } : undefined} />
      <Toast
        message={editError || loadError}
        onRetry={!editError && loadError ? load : undefined}
        onDismiss={() => {
          setEditError("");
          setLoadError("");
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  headerTitleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    maxWidth: "78%",
  },
  headerTitleText: {
    fontSize: 17,
    ...font(600),
    color: colors.text,
    flexShrink: 1,
  },
  cardAction: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tagRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  progressPanel: {
    backgroundColor: colors.surfaceCard,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    borderTopColor: "rgba(255,255,255,0.10)",
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.sm,
  },
  progressHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  searchFilterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  cardsToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: spacing.xs,
  },
  quickAddBtn: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: radius.pill,
    backgroundColor: "rgba(70,104,232,0.15)",
    borderWidth: 1,
    borderColor: "rgba(155,180,255,0.24)",
  },
  quickAddLabel: {
    fontSize: 13,
    ...font(600),
    color: colors.accentText,
  },
  doneLabel: {
    ...type.body,
    fontSize: 16,
    ...font(700),
    color: colors.accentText,
  },
  iconRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  card: {
    borderRadius: radius.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    ...(Platform.OS === 'web' ? { minHeight: 120, padding: 20, gap: 16 } : {}),
  },
  cardFront: {
    ...type.body,
    ...font(500),
    ...(Platform.OS === 'web' ? { fontSize: 18, lineHeight: 27 } : {}),
  },
  cardPills: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  cardSearch: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.pillBg,
    borderWidth: 1,
    borderColor: colors.pillBorder,
    borderRadius: radius.pill,
    paddingHorizontal: spacing.md,
  },
  cardSearchField: {
    flex: 1,
    backgroundColor: "transparent",
    borderWidth: 0,
    paddingHorizontal: 0,
  },
  cardActions: {
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  ideaPill: {
    borderColor: "rgba(158,110,222,0.35)",
    backgroundColor: "rgba(158,110,222,0.10)",
  },
  // El contenedor externo lleva el halo y NO recorta; el degradé interno se
  // redondea solo (si el externo tuviera overflow hidden, se comería el halo).
  heroBtnOuter: {
    borderRadius: 14,
  },
  heroBtn: {
    borderRadius: 14,
    paddingVertical: 15,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "rgba(155,180,255,0.28)",
    borderTopColor: "rgba(196,214,255,0.40)",
    ...(Platform.OS === "web" ? { boxShadow: "0 10px 28px rgba(10,16,42,0.45)" } : {}),
  },
  heroBtnLabel: {
    color: "#FFFFFF",
    ...font(700),
    fontSize: 15.5,
    letterSpacing: 0.7,
  },
  addRow: {
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: "rgba(155,180,255,0.28)",
    backgroundColor: "rgba(70,104,232,0.05)",
    borderRadius: radius.md,
    alignItems: "center",
    paddingVertical: 14,
    marginTop: spacing.sm,
  },
});
