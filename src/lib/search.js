// Búsqueda de la Biblioteca (lógica pura, en memoria): filtra carpetas,
// mazos y tarjetas por texto. Las tarjetas se comparan por su texto plano
// (toPlainText) para que el markup de rich text ([[verde:...]], **...**)
// no genere falsos positivos ni corte coincidencias.

import { endOfDay } from "./queue";
import { toPlainText } from "./richtext";

export const MAX_CARD_RESULTS = 20;

const NORMALIZE_CACHE_MAX = 4000;
const NORMALIZE_MAX_LEN = 4096;
const normalizeCache = new Map();

// Normaliza para comparar: minúsculas y sin tildes/diacríticos.
export function normalizeSearch(s) {
  const raw = s || "";
  if (!raw) return "";
  const canCache = raw.length <= NORMALIZE_MAX_LEN;
  if (canCache && normalizeCache.has(raw)) {
    const cached = normalizeCache.get(raw);
    normalizeCache.delete(raw);
    normalizeCache.set(raw, cached);
    return cached;
  }
  const normalized = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  if (canCache) {
    if (normalizeCache.size >= NORMALIZE_CACHE_MAX) {
      normalizeCache.delete(normalizeCache.keys().next().value);
    }
    normalizeCache.set(raw, normalized);
  }
  return normalized;
}

// Devuelve { folders, decks, cards } con lo que matchea la query.
// - Carpetas: por nombre.
// - Mazos: por nombre o por nombre de alguna de sus etiquetas.
// - Tarjetas: por el texto plano del frente o del dorso (máx. MAX_CARD_RESULTS).
// Query vacía o solo espacios → todo vacío.
export function searchLibrary(query, { folders = [], decks = [], cards = [] } = {}) {
  const q = normalizeSearch((query || "").trim());
  if (!q) return { folders: [], decks: [], cards: [] };

  const matches = (text) => normalizeSearch(text).includes(q);

  return {
    folders: folders.filter((f) => matches(f.name)),
    decks: decks.filter(
      (d) => matches(d.name) || (d.tags || []).some((t) => matches(t.name))
    ),
    cards: cards
      .filter((c) => matches(toPlainText(c.front)) || matches(toPlainText(c.back)))
      .slice(0, MAX_CARD_RESULTS),
  };
}

export function filterDeckCards(cards = [], query = "", filter = null, now = new Date()) {
  const q = normalizeSearch(query.trim());
  return cards.filter((card) => {
    const matchesQuery =
      !q ||
      normalizeSearch(toPlainText(card.front)).includes(q) ||
      normalizeSearch(toPlainText(card.back)).includes(q);
    if (!matchesQuery) return false;
    if (filter === "starred") return !!card.starred;
    if (filter === "idea") return card.source === "hybrid";
    if (filter === "unreviewed") return card.source === "ai";
    if (filter === "suspended") return !!card.suspended;
    if (filter === "weak") return (card.lapses || 0) > 0 && !card.suspended;
    if (filter === "new") return (card.reps || 0) === 0 && card.id !== "new" && !card.suspended;
    if (filter === "due") {
      return (
        !card.suspended &&
        card.id !== "new" &&
        (card.reps || 0) > 0 &&
        card.due != null &&
        new Date(card.due) <= endOfDay(now)
      );
    }
    return true;
  });
}
