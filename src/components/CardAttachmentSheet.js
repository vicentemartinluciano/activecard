import Feather from "@expo/vector-icons/Feather";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { listAllCardsForSearch } from "../db/cards";
import { listDecks } from "../db/decks";
import { listFolders } from "../db/folders";
import { filterDeckCards } from "../lib/search";
import { toPlainText } from "../lib/richtext";
import { colors, font, radius, spacing, type } from "../theme";
import ActionSheet from "./ActionSheet";
import { Button, Chip, Field } from "./ui";

export default function CardAttachmentSheet({ visible, onClose, selected = [], onConfirm }) {
  const [cards, setCards] = useState([]);
  const [decks, setDecks] = useState([]);
  const [folders, setFolders] = useState([]);
  const [deckNames, setDeckNames] = useState({});
  const [query, setQuery] = useState("");
  const [draftIds, setDraftIds] = useState([]);
  const [folderFilter, setFolderFilter] = useState("all");
  const [deckFilter, setDeckFilter] = useState(null);
  const [tagFilters, setTagFilters] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    setDraftIds(selected.map((card) => card.id));
    setFolderFilter("all");
    setDeckFilter(null);
    setTagFilters([]);
    setLoading(true);
    Promise.all([listAllCardsForSearch(), listDecks(), listFolders()])
      .then(([allCards, allDecks, allFolders]) => {
        if (!alive) return;
        setCards(allCards);
        setDecks(allDecks);
        setFolders(allFolders);
        setDeckNames(Object.fromEntries(allDecks.map((deck) => [deck.id, deck.name])));
      })
      .catch(() => {
        if (alive) setCards([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selected, visible]);

  const visibleDecks = useMemo(() => decks.filter((deck) => {
    if (folderFilter === "loose" && deck.folder_id) return false;
    if (folderFilter !== "all" && folderFilter !== "loose" && Number(deck.folder_id) !== Number(folderFilter)) return false;
    return true;
  }), [decks, folderFilter]);
  const visibleTags = useMemo(() => {
    const byId = new Map();
    for (const deck of visibleDecks) {
      for (const tag of deck.tags || []) byId.set(tag.id, tag);
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [visibleDecks]);
  const visibleCards = useMemo(() => filterDeckCards(cards, query).filter((card) => {
    const deck = decks.find((item) => item.id === card.deck_id);
    if (!deck) return false;
    if (folderFilter === "loose" && deck.folder_id) return false;
    if (folderFilter !== "all" && folderFilter !== "loose" && Number(deck.folder_id) !== Number(folderFilter)) return false;
    if (deckFilter && deck.id !== deckFilter) return false;
    if (tagFilters.length && !(deck.tags || []).some((tag) => tagFilters.includes(tag.id))) return false;
    return true;
  }), [cards, deckFilter, decks, folderFilter, query, tagFilters]);
  const selectFolder = (value) => {
    setFolderFilter(value);
    setDeckFilter(null);
    setTagFilters([]);
  };
  const toggleTag = (id) => {
    setTagFilters((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  };
  const toggle = (id) => {
    setDraftIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  };
  const hasFilters = Boolean(query.trim()) || folderFilter !== "all" || deckFilter !== null || tagFilters.length > 0;
  const clearFilters = () => {
    setQuery("");
    setFolderFilter("all");
    setDeckFilter(null);
    setTagFilters([]);
  };
  const confirm = () => {
    const byId = new Map([...selected, ...cards].map((card) => [card.id, card]));
    onConfirm(draftIds.map((id) => {
      const card = byId.get(id);
      return card ? { ...card, deckName: deckNames[card.deck_id] || card.deckName || "Mazo" } : null;
    }).filter(Boolean));
    setQuery("");
    onClose();
  };

  return (
    <ActionSheet visible={visible} onClose={onClose} title="Adjuntar tarjetas">
      <View style={[styles.search, searchFocused && styles.searchFocused]}>
        <Feather name="search" size={17} color={searchFocused ? colors.accentText : colors.textMuted} />
        <Field
          bare
          value={query}
          onChangeText={setQuery}
          placeholder="Buscar tarjetas…"
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
          style={styles.searchField}
        />
        {query ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Limpiar búsqueda"
            onPress={() => setQuery("")}
            hitSlop={6}
            style={styles.clearSearchBtn}
          >
            <Feather name="x" size={15} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>

      <View style={styles.filterSection}>
        <Text style={styles.filterLabel}>Carpeta</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll} contentContainerStyle={styles.filterRow}>
          <Chip label="Todas" active={folderFilter === "all"} onPress={() => selectFolder("all")} style={styles.filterChip} />
          <Chip label="Sin carpeta" active={folderFilter === "loose"} onPress={() => selectFolder("loose")} style={styles.filterChip} />
          {folders.map((folder) => (
            <Chip key={folder.id} label={folder.name} active={Number(folderFilter) === folder.id} onPress={() => selectFolder(folder.id)} style={styles.filterChip} />
          ))}
        </ScrollView>
      </View>

      {visibleDecks.length ? (
        <View style={styles.filterSection}>
          <Text style={styles.filterLabel}>Mazo</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll} contentContainerStyle={styles.filterRow}>
            <Chip label="Todos" active={!deckFilter} onPress={() => setDeckFilter(null)} style={styles.filterChip} />
            {visibleDecks.map((deck) => (
              <Chip key={deck.id} label={deck.name} active={deckFilter === deck.id} onPress={() => setDeckFilter(deck.id)} style={styles.filterChip} />
            ))}
          </ScrollView>
        </View>
      ) : null}

      {visibleTags.length ? (
        <View style={styles.filterSection}>
          <Text style={styles.filterLabel}>Etiquetas</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll} contentContainerStyle={styles.filterRow}>
            {visibleTags.map((tag) => (
              <Chip key={tag.id} label={tag.name} active={tagFilters.includes(tag.id)} onPress={() => toggleTag(tag.id)} style={styles.filterChip} />
            ))}
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.metaBar}>
        <Text style={styles.metaCount}>
          {visibleCards.length} {visibleCards.length === 1 ? "tarjeta" : "tarjetas"}
        </Text>
        <View style={styles.metaActions}>
          {draftIds.length > 0 ? (
            <Text style={styles.metaSelected}>
              {draftIds.length} {draftIds.length === 1 ? "seleccionada" : "seleccionadas"}
            </Text>
          ) : null}
          {hasFilters ? (
            <Pressable accessibilityRole="button" onPress={clearFilters} hitSlop={6}>
              <Text style={styles.metaClear}>Limpiar</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {loading ? (
        <ActivityIndicator color={colors.accent} style={styles.loading} />
      ) : (
        <ScrollView style={styles.list} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
          {visibleCards.map((card) => {
            const active = draftIds.includes(card.id);
            return (
              <Pressable
                key={card.id}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => toggle(card.id)}
                style={({ pressed, hovered }) => [
                  styles.row,
                  active && styles.rowActive,
                  hovered && !active && styles.rowHovered,
                  pressed && { opacity: 0.8 },
                ]}
              >
                <View style={[styles.check, active && styles.checkActive]}>
                  {active ? <Feather name="check" size={14} color="#FFFFFF" /> : null}
                </View>
                <View style={styles.copy}>
                  <Text style={styles.front} numberOfLines={2}>{toPlainText(card.front)}</Text>
                  <Text style={styles.deck} numberOfLines={1}>{deckNames[card.deck_id] || "Mazo"}</Text>
                </View>
              </Pressable>
            );
          })}
          {visibleCards.length === 0 ? <Text style={styles.empty}>No encontré tarjetas.</Text> : null}
        </ScrollView>
      )}
      <View style={styles.footer}>
        <Button
          label={draftIds.length ? `Adjuntar ${draftIds.length}` : "Elegí al menos una"}
          kind={draftIds.length ? "primary" : "default"}
          onPress={confirm}
          disabled={draftIds.length === 0}
        />
      </View>
    </ActionSheet>
  );
}

const styles = StyleSheet.create({
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.cardBorder,
    backgroundColor: colors.pillBg,
  },
  searchFocused: {
    borderColor: colors.accent,
    ...(Platform.OS === "web" ? { boxShadow: "0 0 0 3px rgba(70,104,232,0.18)" } : {}),
  },
  searchField: {
    flex: 1,
    minHeight: 40,
    borderWidth: 0,
    backgroundColor: "transparent",
    paddingHorizontal: 0,
    paddingVertical: 6,
  },
  clearSearchBtn: {
    padding: 4,
  },
  filterSection: {
    gap: 6,
    marginTop: spacing.xs,
    flexShrink: 0,
  },
  filterLabel: { ...type.label },
  filterScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },
  filterRow: {
    gap: spacing.xs,
    paddingRight: spacing.md,
    alignItems: "center",
  },
  filterChip: {
    minHeight: 34,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  metaBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: spacing.xs,
    paddingBottom: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.cardBorder,
  },
  metaCount: {
    ...type.small,
    color: colors.textMuted,
  },
  metaActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  metaSelected: {
    ...type.small,
    ...font(600),
    color: colors.accentText,
  },
  metaClear: {
    ...type.small,
    ...font(600),
    color: colors.textMuted,
  },
  loading: { paddingVertical: spacing.xl },
  list: {
    flexShrink: 1,
    maxHeight: 300,
  },
  listContent: {
    gap: 4,
    paddingVertical: spacing.xs,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: 10,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "transparent",
  },
  rowHovered: {
    backgroundColor: colors.surfaceHigh,
  },
  rowActive: {
    backgroundColor: "rgba(70,104,232,0.12)",
    borderColor: "rgba(155,180,255,0.28)",
  },
  check: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: colors.pillBorder,
    alignItems: "center",
    justifyContent: "center",
  },
  checkActive: { backgroundColor: colors.accent, borderColor: colors.accent },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  front: { ...type.body, ...font(600), fontSize: 14, lineHeight: 20 },
  deck: { ...type.small, fontSize: 12.5, color: colors.textMuted },
  empty: { ...type.small, textAlign: "center", paddingVertical: spacing.xl },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.cardBorder,
    paddingTop: spacing.sm,
    marginTop: spacing.xs,
  },
});
