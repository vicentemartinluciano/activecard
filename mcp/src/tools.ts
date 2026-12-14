import { canMoveFolder, flattenFolders, folderPath } from "../../src/lib/folderTree";
import { compileGeneratedBack } from "../../src/lib/generatedCardFormat";
import { buildDailyQueue, endOfDay, startOfDay } from "../../src/lib/queue";
import { hasRichContent, toPlainText } from "../../src/lib/richtext";
import { newCardState } from "../../src/lib/scheduler";
import { normalizeSearch } from "../../src/lib/search";
import { countStreak } from "../../src/lib/streak";
import { canonical } from "../../src/lib/syncDocument";
import type { McpToolDefinition } from "./protocol";
import type { ActiveCardStore } from "./store";
import type { CardRow, DeckFileRow, DeckRow, FolderRow, LinkPair, NoteRow, SyncDocument } from "./types";

export const MCP_TOOL_COUNT = 13;

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const STATE_WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const ACTIVECARD_MCP_INSTRUCTIONS =
  "ActiveCard soporta en frente/dorso de tarjetas y cuerpo de notas: " +
  "(1) LaTeX matemático/financiero ($...$ inline y $$...$$ en bloque, ej. \\frac, \\sqrt, \\sum, \\boxed{}, \\cancel{}, \\underbrace{}, \\angl{n}; nunca envuelvas dinero como $100 en $...$); " +
  "(2) marcas inline (**negrita**, *cursiva*, __subrayado__, ==resaltado==, ~~tachado~~, `código`, [[rojo|naranja|amarillo|verde|azul|violeta:texto]], [texto](url)); " +
  "(3) bloques JSON ricos en `front`, `back` y `note.body`: paragraph, heading, quote, separator, math, code, callout, link, bullets, numbered, toggle, table y spans. " +
  "Para operaciones frecuentes usá preferentemente las herramientas tipadas `activecard_create_card`, `activecard_update_card`, `activecard_upsert_note` y `activecard_update_deck_state`. " +
  "Los repasos y la programación FSRS son exclusivos de la app. Antes de ejecutar borrados (`delete_folder`, `delete_deck`, `delete_card`, `delete_note`, `delete_deck_file`) o reescrituras amplias —especialmente por voz desde el celular—, confirmá explícitamente con el usuario.";

const textEncoder = new TextEncoder();
const DEFAULT_MAX_REVIEWS = 40;
const DEFAULT_MAX_NEW = 15;
const MAX_DECK_FILES = 6;
const MAX_DECK_FILE_BYTES = 10 * 1024 * 1024;
const RECALL_POINTS: Record<"good" | "hard" | "again", number> = { good: 1, hard: 0.5, again: 0 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function asLimit(value: unknown, fallback = 100, max = 500): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > max) {
    throw new Error(`limit debe ser un entero entre 1 y ${max}.`);
  }
  return n;
}

function dayKeyForMs(ms: number, tzOffsetMinutes?: number): string {
  if (typeof tzOffsetMinutes === "number" && Number.isFinite(tzOffsetMinutes)) {
    const shifted = new Date(ms + tzOffsetMinutes * 60_000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
    const day = String(shifted.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfDayMs(nowMs: number, tzOffsetMinutes?: number): number {
  if (typeof tzOffsetMinutes === "number" && Number.isFinite(tzOffsetMinutes)) {
    const shifted = new Date(nowMs + tzOffsetMinutes * 60_000);
    return (
      Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 0, 0, 0, 0) -
      tzOffsetMinutes * 60_000
    );
  }
  return startOfDay(new Date(nowMs)).getTime();
}

function endOfDayMs(nowMs: number, tzOffsetMinutes?: number): number {
  if (typeof tzOffsetMinutes === "number" && Number.isFinite(tzOffsetMinutes)) {
    const shifted = new Date(nowMs + tzOffsetMinutes * 60_000);
    return (
      Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 23, 59, 59, 999) -
      tzOffsetMinutes * 60_000
    );
  }
  return endOfDay(new Date(nowMs)).getTime();
}

function daysAgoStartMs(days: number, nowMs: number, tzOffsetMinutes?: number): number {
  if (typeof tzOffsetMinutes === "number" && Number.isFinite(tzOffsetMinutes)) {
    return startOfDayMs(nowMs, tzOffsetMinutes) - days * 86_400_000;
  }
  const d = startOfDay(new Date(nowMs));
  d.setDate(d.getDate() - days);
  return d.getTime();
}

function readDailyLimits(doc: SyncDocument): { maxReviews: number; maxNew: number } {
  const row = doc.study_preferences?.dailyLimits;
  return {
    maxReviews: Number.isInteger(row?.max_reviews) ? row.max_reviews : DEFAULT_MAX_REVIEWS,
    maxNew: Number.isInteger(row?.max_new) ? row.max_new : DEFAULT_MAX_NEW,
  };
}

function compileMcpRichField(raw: unknown, fieldName: string, { allowEmpty = false } = {}): string {
  if (raw === undefined || raw === null) {
    if (allowEmpty) return "";
    throw new Error(`${fieldName} es obligatorio.`);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!allowEmpty && !trimmed) {
      throw new Error(`${fieldName} no puede quedar vacío.`);
    }
    return trimmed;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      if (allowEmpty) return "";
      throw new Error(`${fieldName} no puede ser una lista vacía de bloques.`);
    }
    try {
      const compiled = compileGeneratedBack(raw);
      if (!allowEmpty && !hasRichContent(compiled)) {
        throw new Error(`${fieldName} requiere contenido válido.`);
      }
      return compiled;
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (message.includes("requiere contenido válido")) throw error;
      throw new Error(
        `${fieldName} contiene bloques ricos inválidos. Bloques válidos: paragraph, heading, quote, separator, bullets, numbered, toggle, table, math, code, callout, link (y spans con bold, italic, underline, strike, highlight, code, color, link).`
      );
    }
  }
  throw new Error(`${fieldName} debe ser un string o una lista de bloques JSON ricos.`);
}

function buildExcerpt(body: string): string {
  return toPlainText(String(body || ""))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function computeRecallScore(logs: { rating: "again" | "hard" | "good" }[]): number | null {
  if (!logs.length) return null;
  let points = 0;
  for (const row of logs) {
    points += RECALL_POINTS[row.rating] ?? 0;
  }
  return Math.round((points / logs.length) * 100);
}

function normalizeLinkPairs(pairs: LinkPair[]): LinkPair[] {
  const dedup = new Map<string, LinkPair>();
  for (const pair of pairs) {
    dedup.set(canonical(pair), [pair[0], pair[1]]);
  }
  return Array.from(dedup.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, pair]) => pair);
}

function pruneUnusedTags(doc: SyncDocument): void {
  const used = new Set<string>();
  for (const [, tagId] of doc.deck_tags) used.add(tagId);
  for (const [, tagId] of doc.note_tags) used.add(tagId);
  for (const tagId of Object.keys(doc.tags)) {
    if (!used.has(tagId)) delete doc.tags[tagId];
  }
}

function ensureTagId(doc: SyncDocument, rawName: string): string {
  const clean = rawName.trim();
  if (!clean) {
    throw new Error("El nombre de la etiqueta no puede quedar vacío.");
  }
  const normalized = clean.toLowerCase();
  for (const [tagId, row] of Object.entries(doc.tags)) {
    if (row.name.trim().toLowerCase() === normalized) {
      return tagId;
    }
  }
  const tagId = `tag:${clean}`;
  doc.tags[tagId] = { name: clean };
  return tagId;
}

function resolveTagIds(doc: SyncDocument, rawNames: unknown): string[] {
  if (!Array.isArray(rawNames)) {
    throw new Error("tagNames debe ser una lista de nombres de etiquetas.");
  }
  const ids = new Set<string>();
  for (const raw of rawNames) {
    if (typeof raw !== "string") {
      throw new Error("Cada etiqueta en tagNames debe ser texto.");
    }
    const trimmed = raw.trim();
    if (!trimmed) continue;
    ids.add(ensureTagId(doc, trimmed));
  }
  return [...ids];
}

function resolveRefId(rawId: unknown, refMap: Map<string, string>): string {
  if (typeof rawId !== "string" || !rawId.trim()) {
    throw new Error("Se esperaba un identificador de texto válido.");
  }
  const trimmed = rawId.trim();
  if (trimmed.startsWith("$ref:")) {
    const key = trimmed.slice(5).trim();
    const mapped = refMap.get(key);
    if (!mapped) throw new Error(`Referencia $ref:${key} no encontrada en este lote.`);
    return mapped;
  }
  return refMap.get(trimmed) || trimmed;
}

function resolveOptionalRefId(rawId: unknown, refMap: Map<string, string>): string | null {
  if (rawId === null || rawId === undefined) return null;
  return resolveRefId(rawId, refMap);
}

function folderListWithIds(doc: SyncDocument): (FolderRow & { id: string })[] {
  return Object.entries(doc.folders).map(([id, row]) => ({ id, ...row }));
}

function summarizeNoteLinks(doc: SyncDocument, noteId: string) {
  const decks = doc.note_decks
    .filter(([nid]) => nid === noteId)
    .map(([, deckId]) => ({ id: deckId, name: doc.decks[deckId]?.name || "", folder_id: doc.decks[deckId]?.folder_id ?? null }))
    .filter((d) => d.name);
  const folders = doc.note_folders
    .filter(([nid]) => nid === noteId)
    .map(([, folderId]) => ({
      id: folderId,
      name: doc.folders[folderId]?.name || "",
      parent_id: doc.folders[folderId]?.parent_id ?? null,
    }))
    .filter((f) => f.name);
  const tags = doc.note_tags
    .filter(([nid]) => nid === noteId)
    .map(([, tagId]) => ({ id: tagId, name: doc.tags[tagId]?.name || "" }))
    .filter((t) => t.name);
  return { decks, folders, tags };
}

function serializeNoteSummary(doc: SyncDocument, id: string, note: NoteRow) {
  const links = summarizeNoteLinks(doc, id);
  return {
    id,
    title: note.title,
    description: note.description || "",
    excerpt: note.excerpt,
    icon: note.icon,
    pinned: Boolean(note.pinned),
    createdAt: note.created_at,
    updatedAt: note.updated_at,
    deckIds: links.decks.map((d) => d.id),
    folderIds: links.folders.map((f) => f.id),
    tagNames: links.tags.map((t) => t.name),
  };
}

function serializeGymChatSummary(doc: SyncDocument, id: string, chat: SyncDocument["gym_chats"][string]) {
  const messages = Object.values(doc.gym_messages).filter((m) => m.chat_id === id);
  return {
    id,
    title: chat.title,
    originCardId: chat.origin_card_id ?? null,
    messageCount: messages.length,
    createdAt: chat.created_at,
    updatedAt: chat.updated_at,
  };
}

function notesForDeck(doc: SyncDocument, deckId: string) {
  const deck = doc.decks[deckId];
  if (!deck) return { direct: [], fromFolder: [], byTag: [], all: [] };
  const folders = folderListWithIds(doc);
  const ancestors = [...folderPath(folders, deck.folder_id)].reverse();
  const ancestorIndex = new Map(ancestors.map((folder, index) => [folder.id, index]));
  const deckTagIds = new Set(doc.deck_tags.filter(([did]) => did === deckId).map(([, tid]) => tid));

  const direct: unknown[] = [];
  const fromFolder: unknown[] = [];
  const byTag: unknown[] = [];

  const sortedNotes = Object.entries(doc.notes).sort(([, a], [, b]) => {
    if ((b.pinned || 0) !== (a.pinned || 0)) return (b.pinned || 0) - (a.pinned || 0);
    return b.updated_at.localeCompare(a.updated_at);
  });

  for (const [noteId, note] of sortedNotes) {
    const summary = serializeNoteSummary(doc, noteId, note);
    if (summary.deckIds.includes(deckId)) {
      direct.push({ ...summary, origin: { kind: "direct", label: "Mazo" } });
      continue;
    }
    const matchedFolders = summary.folderIds
      .filter((fid) => ancestorIndex.has(fid))
      .sort((a, b) => (ancestorIndex.get(a) ?? 0) - (ancestorIndex.get(b) ?? 0));
    if (matchedFolders.length) {
      const folderId = matchedFolders[0];
      fromFolder.push({
        ...summary,
        origin: {
          kind: "folder",
          folderId,
          folderName: doc.folders[folderId]?.name || "",
          label: `Carpeta · ${doc.folders[folderId]?.name || ""}`,
        },
      });
      continue;
    }
    const matchedTagId = doc.note_tags.find(([nid, tid]) => nid === noteId && deckTagIds.has(tid))?.[1];
    if (matchedTagId) {
      const tagName = doc.tags[matchedTagId]?.name || "";
      byTag.push({
        ...summary,
        origin: { kind: "tag", tagId: matchedTagId, tagName, label: `#${tagName}` },
      });
    }
  }

  return { direct, fromFolder, byTag, all: [...direct, ...fromFolder, ...byTag] };
}

function notesForFolder(doc: SyncDocument, folderId: string) {
  if (!doc.folders[folderId]) return { direct: [], fromAncestor: [], fromDescendants: [], all: [] };
  const folders = folderListWithIds(doc);
  const ancestors = folderPath(folders, folderId).filter((f) => f.id !== folderId).reverse();
  const ancestorIndex = new Map(ancestors.map((f, index) => [f.id, index]));
  const subtree = new Set(
    folders
      .filter((f) => f.id === folderId || folderPath(folders, f.id).some((part) => part.id === folderId))
      .map((f) => f.id)
  );
  const descendantFolderIds = new Set([...subtree].filter((id) => id !== folderId));
  const subtreeDeckIds = new Set(
    Object.entries(doc.decks)
      .filter(([, d]) => d.folder_id && subtree.has(d.folder_id))
      .map(([id]) => id)
  );

  const direct: unknown[] = [];
  const fromAncestor: unknown[] = [];
  const fromDescendants: unknown[] = [];

  const sortedNotes = Object.entries(doc.notes).sort(([, a], [, b]) => {
    if ((b.pinned || 0) !== (a.pinned || 0)) return (b.pinned || 0) - (a.pinned || 0);
    return b.updated_at.localeCompare(a.updated_at);
  });

  for (const [noteId, note] of sortedNotes) {
    const summary = serializeNoteSummary(doc, noteId, note);
    if (summary.folderIds.includes(folderId)) {
      direct.push({ ...summary, origin: { kind: "direct", label: "Esta carpeta" } });
      continue;
    }
    const matchedAncestors = summary.folderIds
      .filter((fid) => ancestorIndex.has(fid))
      .sort((a, b) => (ancestorIndex.get(a) ?? 0) - (ancestorIndex.get(b) ?? 0));
    if (matchedAncestors.length) {
      const fid = matchedAncestors[0];
      fromAncestor.push({
        ...summary,
        origin: {
          kind: "folder",
          folderId: fid,
          folderName: doc.folders[fid]?.name || "",
          label: `Carpeta · ${doc.folders[fid]?.name || ""}`,
        },
      });
      continue;
    }
    const matchedDeckId = summary.deckIds.find((did) => subtreeDeckIds.has(did));
    const matchedSubfolderId = summary.folderIds.find((fid) => descendantFolderIds.has(fid));
    if (matchedDeckId || matchedSubfolderId) {
      const label = matchedDeckId
        ? `Mazo · ${doc.decks[matchedDeckId]?.name || ""}`
        : `Subcarpeta · ${doc.folders[matchedSubfolderId!]?.name || ""}`;
      fromDescendants.push({
        ...summary,
        origin: { kind: "descendant", label },
      });
    }
  }

  return { direct, fromAncestor, fromDescendants, all: [...direct, ...fromAncestor, ...fromDescendants] };
}

function computeDailyStats(doc: SyncDocument, nowMs: number, tzOffsetMinutes?: number) {
  const startMs = startOfDayMs(nowMs, tzOffsetMinutes);
  const endMs = endOfDayMs(nowMs, tzOffsetMinutes);
  const now = new Date(nowMs);
  const limits = readDailyLimits(doc);

  const logsByCardToday = new Map<string, { rating: "again" | "hard" | "good"; reviewed_at: string }[]>();
  const firstReviewByCard = new Map<string, number>();

  for (const log of Object.values(doc.review_logs)) {
    const ts = Date.parse(log.reviewed_at);
    if (!Number.isFinite(ts)) continue;
    const prevFirst = firstReviewByCard.get(log.card_id);
    if (prevFirst === undefined || ts < prevFirst) {
      firstReviewByCard.set(log.card_id, ts);
    }
    if (ts >= startMs) {
      const list = logsByCardToday.get(log.card_id) || [];
      list.push({ rating: log.rating, reviewed_at: log.reviewed_at });
      logsByCardToday.set(log.card_id, list);
    }
  }

  const retryIds: string[] = [];
  for (const [cardId, entries] of logsByCardToday.entries()) {
    entries.sort((a, b) => Date.parse(b.reviewed_at) - Date.parse(a.reviewed_at));
    if (entries[0]?.rating === "again" && doc.cards[cardId] && !doc.cards[cardId].suspended) {
      retryIds.push(cardId);
    }
  }

  const reviewedToday = logsByCardToday.size;
  let newIntroducedToday = 0;
  for (const firstTs of firstReviewByCard.values()) {
    if (firstTs >= startMs) newIntroducedToday += 1;
  }

  const advancedToday = Math.max(0, reviewedToday - retryIds.length);
  const remainingLimits = {
    maxReviews: Math.max(0, limits.maxReviews - advancedToday),
    maxNew: Math.max(0, limits.maxNew - newIntroducedToday),
  };

  const deckPriorities: Record<string, number> = {};
  for (const [deckId, deck] of Object.entries(doc.decks)) {
    deckPriorities[deckId] = deck.priority;
  }

  const allCards: (CardRow & { id: string })[] = Object.entries(doc.cards).map(([id, card]) => ({
    id,
    ...card,
  }));
  const buildQueue = buildDailyQueue as unknown as (
    cards: (CardRow & { id: string })[],
    options: {
      deckPriorities: Record<string, number>;
      now: Date;
      retryIds: string[];
      limits: { maxReviews: number; maxNew: number };
      endOfDayMs?: number;
    }
  ) => (CardRow & { id: string })[];
  const queue = buildQueue(allCards, {
    deckPriorities,
    now,
    retryIds,
    limits: remainingLimits,
    endOfDayMs: endMs,
  });

  const done = advancedToday;
  const remaining = queue.length;
  const total = done + remaining;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;

  return {
    limits,
    done,
    remaining,
    total,
    pct,
    retryCount: retryIds.length,
    queue,
  };
}

function serializeCard(doc: SyncDocument, id: string, card: CardRow) {
  return {
    id,
    deckId: card.deck_id,
    deckName: doc.decks[card.deck_id]?.name || "",
    front: card.front,
    back: card.back,
    frontPlain: toPlainText(card.front),
    backPlain: toPlainText(card.back),
    source: card.source,
    starred: Boolean(card.starred),
    suspended: Boolean(card.suspended),
    position: card.position,
    due: card.due,
    state: card.state,
    reps: card.reps,
    lapses: card.lapses,
    stability: card.stability,
    difficulty: card.difficulty,
    scheduledDays: card.scheduled_days,
    lastReview: card.last_review,
    createdAt: card.created_at,
  };
}

function serializeDeckFileSummary(doc: SyncDocument, id: string, file: DeckFileRow) {
  const rawExcerpt = file.kind === "text" && file.text_content
    ? file.text_content.replace(/\s+/g, " ").trim().slice(0, 240)
    : "";
  return {
    id,
    deckId: file.deck_id,
    deckName: doc.decks[file.deck_id]?.name || "",
    name: file.name,
    mimeType: file.mime_type,
    kind: file.kind,
    sizeBytes: file.size_bytes,
    createdAt: file.created_at,
    ...(rawExcerpt ? { excerpt: rawExcerpt } : {}),
  };
}

function serializeDeck(doc: SyncDocument, id: string, deck: DeckRow, nowMs: number, tzOffsetMinutes?: number) {
  const endMs = endOfDayMs(nowMs, tzOffsetMinutes);
  const cards = Object.values(doc.cards).filter((c) => c.deck_id === id);
  const fileCount = Object.values(doc.deck_files || {}).filter((f) => f.deck_id === id).length;
  const activeCards = cards.filter((c) => !c.suspended);
  const dueCount =
    deck.priority > 0 ? activeCards.filter((c) => Date.parse(c.due) <= endMs).length : 0;
  const tagNames = doc.deck_tags
    .filter(([did]) => did === id)
    .map(([, tid]) => doc.tags[tid]?.name || "")
    .filter(Boolean);
  return {
    id,
    name: deck.name,
    folderId: deck.folder_id,
    folderName: deck.folder_id ? doc.folders[deck.folder_id]?.name || null : null,
    priority: deck.priority,
    paused: deck.priority === 0,
    icon: deck.icon,
    createdAt: deck.created_at,
    cardCount: cards.length,
    activeCardCount: activeCards.length,
    dueCount,
    fileCount,
    tagNames,
  };
}

function deleteCardFromDoc(doc: SyncDocument, cardId: string): void {
  if (!doc.cards[cardId]) {
    throw new Error(`La tarjeta ${cardId} no existe.`);
  }
  for (const [logId, log] of Object.entries(doc.review_logs)) {
    if (log.card_id === cardId) delete doc.review_logs[logId];
  }
  for (const [connId, conn] of Object.entries(doc.connections)) {
    if (conn.card_id === cardId) {
      delete doc.connections[connId];
    } else if (conn.hybrid_card_id === cardId) {
      conn.hybrid_card_id = null;
    }
  }
  for (const card of Object.values(doc.cards)) {
    if (card.origin_card_id === cardId) card.origin_card_id = null;
  }
  for (const chat of Object.values(doc.gym_chats)) {
    if (chat.origin_card_id === cardId) chat.origin_card_id = null;
  }
  delete doc.cards[cardId];
}

function deleteDeckFromDoc(doc: SyncDocument, deckId: string): number {
  if (!doc.decks[deckId]) {
    throw new Error(`El mazo ${deckId} no existe.`);
  }
  const cardIds = Object.entries(doc.cards)
    .filter(([, card]) => card.deck_id === deckId)
    .map(([id]) => id);
  for (const cardId of cardIds) {
    deleteCardFromDoc(doc, cardId);
  }
  for (const [fileId, file] of Object.entries(doc.deck_files || {})) {
    if (file.deck_id === deckId) delete doc.deck_files[fileId];
  }
  doc.deck_tags = doc.deck_tags.filter(([did]) => did !== deckId);
  doc.note_decks = doc.note_decks.filter(([, did]) => did !== deckId);
  pruneUnusedTags(doc);
  delete doc.decks[deckId];
  return cardIds.length;
}

const ACTION_TYPES = [
  "create_folder",
  "rename_folder",
  "move_folder",
  "delete_folder",
  "create_deck",
  "update_deck",
  "delete_deck",
  "attach_deck_file",
  "delete_deck_file",
  "create_card",
  "update_card",
  "delete_card",
  "create_note",
  "update_note",
  "delete_note",
  "update_daily_limits",
] as const;

const ACTION_SCHEMAS: Record<string, string> = {
  create_folder: '{ "type": "create_folder", "name": string, "parentId"?: string|null, "refId"?: string }',
  rename_folder: '{ "type": "rename_folder", "folderId": string, "name": string }',
  move_folder: '{ "type": "move_folder", "folderId": string, "parentId": string|null }',
  delete_folder:
    '{ "type": "delete_folder", "folderId": string, "confirmName": "<nombre exacto>", "deleteDeckIds"?: string[] }',
  create_deck:
    '{ "type": "create_deck", "name": string, "folderId"?: string|null, "priority"?: 0..100, "icon"?: string|null, "tagNames"?: string[], "refId"?: string }',
  update_deck:
    '{ "type": "update_deck", "deckId": string, "name"?: string, "folderId"?: string|null, "priority"?: 0..100, "paused"?: boolean, "icon"?: string|null, "tagNames"?: string[] } (o usá activecard_update_deck_state)',
  delete_deck: '{ "type": "delete_deck", "deckId": string, "confirmName": "<nombre exacto>" }',
  attach_deck_file:
    '{ "type": "attach_deck_file", "deckId": string, "name": string, "kind": "text"|"file", "mimeType"?: string, "textContent"?: string, "base64Content"?: string }',
  delete_deck_file: '{ "type": "delete_deck_file", "fileId": string, "confirmDelete": true }',
  create_card:
    '{ "type": "create_card", "deckId": string, "front": string|blocks[], "back": string|blocks[], "source"?: "manual"|"ai"|"hybrid", "starred"?: boolean, "suspended"?: boolean, "position"?: number|null } (o usá activecard_create_card)',
  update_card:
    '{ "type": "update_card", "cardId": string, "deckId"?: string, "front"?: string|blocks[], "back"?: string|blocks[], "starred"?: boolean, "suspended"?: boolean, "position"?: number|null } (o usá activecard_update_card)',
  delete_card: '{ "type": "delete_card", "cardId": string, "confirmDelete": true }',
  create_note:
    '{ "type": "create_note", "title"?: string, "description"?: string, "body"?: string|blocks[], "icon"?: string|null, "pinned"?: boolean, "deckIds"?: string[], "folderIds"?: string[], "tagNames"?: string[] } (o usá activecard_upsert_note)',
  update_note:
    '{ "type": "update_note", "noteId": string, "title"?: string, "description"?: string, "body"?: string|blocks[], "icon"?: string|null, "pinned"?: boolean, "deckIds"?: string[], "folderIds"?: string[], "tagNames"?: string[] } (o usá activecard_upsert_note)',
  delete_note: '{ "type": "delete_note", "noteId": string, "confirmDelete": true }',
  update_daily_limits: '{ "type": "update_daily_limits", "maxReviews"?: 0..100, "maxNew"?: 0..50 }',
};

const FSRS_FORBIDDEN_FIELDS = [
  "rating",
  "review",
  "lapses",
  "reps",
  "stability",
  "difficulty",
  "due",
  "elapsed_days",
  "scheduled_days",
  "state",
  "last_review",
] as const;

function pickDefined(source: Record<string, unknown>, keys: string[]): { found: boolean; value: unknown } {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
      return { found: true, value: source[key] };
    }
  }
  return { found: false, value: undefined };
}

function copyIfDefined(
  target: Record<string, unknown>,
  targetKey: string,
  source: Record<string, unknown>,
  sourceKeys: string[]
) {
  const picked = pickDefined(source, sourceKeys);
  if (picked.found) {
    target[targetKey] = picked.value;
  }
}

function normalizeActionInput(rawInput: unknown): { type: string; normalized: Record<string, unknown> } {
  if (!isRecord(rawInput) || typeof rawInput.type !== "string" || !rawInput.type.trim()) {
    throw new Error(
      `Cada acción debe ser un objeto con campo string \`type\`. Tipos válidos: ${ACTION_TYPES.join(", ")}.`
    );
  }

  let flat: Record<string, unknown> = { ...rawInput };
  if (rawInput.payload !== undefined) {
    if (!isRecord(rawInput.payload)) {
      throw new Error("El campo opcional `payload` debe ser un objeto JSON.");
    }
    const rest = { ...rawInput };
    delete rest.payload;
    flat = { ...rawInput.payload, ...rest };
  }

  const originalType = String(flat.type).trim();
  const refPick = pickDefined(flat, ["refId", "ref_id"]);
  const targetPick = pickDefined(flat, ["target_id", "targetId"]);

  let canonicalType = originalType;
  let forcePaused: boolean | undefined;
  let defaultSuspended: boolean | undefined;
  let defaultStarred: boolean | undefined;

  if (originalType === "edit_deck" || originalType === "rename_deck" || originalType === "move_deck") {
    canonicalType = "update_deck";
  } else if (originalType === "pause_deck") {
    canonicalType = "update_deck";
    forcePaused = true;
  } else if (originalType === "resume_deck") {
    canonicalType = "update_deck";
    forcePaused = false;
  } else if (originalType === "edit_card" || originalType === "move_card") {
    canonicalType = "update_card";
  } else if (originalType === "suspend_card") {
    canonicalType = "update_card";
    defaultSuspended = true;
  } else if (originalType === "star_card") {
    canonicalType = "update_card";
    defaultStarred = true;
  } else if (originalType === "edit_note") {
    canonicalType = "update_note";
  } else if (originalType === "edit_folder") {
    const hasName = pickDefined(flat, ["name", "title", "nombre", "newName", "new_name"]).found;
    const hasParent = pickDefined(flat, [
      "parentId",
      "parent_id",
      "targetFolderId",
      "target_folder_id",
    ]).found;
    if (hasName && hasParent) {
      throw new Error(
        "edit_folder no puede renombrar y mover en un solo paso; usá rename_folder y move_folder (o activecard_batch_actions)."
      );
    }
    canonicalType = hasParent ? "move_folder" : "rename_folder";
  } else if (originalType === "set_daily_limits") {
    canonicalType = "update_daily_limits";
  }

  const out: Record<string, unknown> = { type: canonicalType };
  if (refPick.found) out.refId = refPick.value;

  switch (canonicalType) {
    case "create_folder": {
      copyIfDefined(out, "name", flat, ["name", "title", "nombre"]);
      copyIfDefined(out, "parentId", flat, ["parentId", "parent_id", "parentFolderId", "parent_folder_id"]);
      break;
    }
    case "rename_folder": {
      copyIfDefined(out, "folderId", flat, ["folderId", "folder_id", "id"]);
      if (out.folderId === undefined && targetPick.found) out.folderId = targetPick.value;
      copyIfDefined(out, "name", flat, ["name", "title", "nombre", "newName", "new_name"]);
      break;
    }
    case "move_folder": {
      copyIfDefined(out, "folderId", flat, ["folderId", "folder_id", "id"]);
      if (out.folderId === undefined && targetPick.found) out.folderId = targetPick.value;
      copyIfDefined(out, "parentId", flat, [
        "parentId",
        "parent_id",
        "parentFolderId",
        "parent_folder_id",
        "targetFolderId",
        "target_folder_id",
      ]);
      break;
    }
    case "delete_folder": {
      copyIfDefined(out, "folderId", flat, ["folderId", "folder_id", "id"]);
      if (out.folderId === undefined && targetPick.found) out.folderId = targetPick.value;
      copyIfDefined(out, "confirmName", flat, ["confirmName", "confirm_name"]);
      copyIfDefined(out, "deleteDeckIds", flat, ["deleteDeckIds", "delete_deck_ids"]);
      break;
    }
    case "create_deck": {
      copyIfDefined(out, "name", flat, ["name", "title", "nombre"]);
      copyIfDefined(out, "folderId", flat, ["folderId", "folder_id", "parentId", "parent_id"]);
      copyIfDefined(out, "priority", flat, ["priority"]);
      copyIfDefined(out, "icon", flat, ["icon", "icono"]);
      copyIfDefined(out, "tagNames", flat, ["tagNames", "tag_names", "tags"]);
      const pausedPick = pickDefined(flat, ["paused", "pausado"]);
      if (out.priority === undefined && pausedPick.found) {
        if (typeof pausedPick.value !== "boolean") {
          throw new Error("paused debe ser booleano (true para priority: 0, false para priority: 100).");
        }
        out.priority = pausedPick.value ? 0 : 100;
      }
      break;
    }
    case "update_deck": {
      copyIfDefined(out, "deckId", flat, ["deckId", "deck_id", "id"]);
      if (out.deckId === undefined && targetPick.found) out.deckId = targetPick.value;
      copyIfDefined(out, "name", flat, ["name", "title", "nombre", "newName", "new_name"]);
      copyIfDefined(out, "folderId", flat, [
        "folderId",
        "folder_id",
        "parentId",
        "parent_id",
        "targetFolderId",
        "target_folder_id",
      ]);
      copyIfDefined(out, "priority", flat, ["priority"]);
      copyIfDefined(out, "icon", flat, ["icon", "icono"]);
      copyIfDefined(out, "tagNames", flat, ["tagNames", "tag_names", "tags"]);
      const pausedPick = pickDefined(flat, ["paused", "pausado"]);
      if (out.priority === undefined) {
        if (pausedPick.found) {
          if (typeof pausedPick.value !== "boolean") {
            throw new Error("paused debe ser booleano (true para priority: 0, false para priority: 100).");
          }
          out.priority = pausedPick.value ? 0 : 100;
        } else if (forcePaused !== undefined) {
          out.priority = forcePaused ? 0 : 100;
        }
      }
      break;
    }
    case "delete_deck": {
      copyIfDefined(out, "deckId", flat, ["deckId", "deck_id", "id"]);
      if (out.deckId === undefined && targetPick.found) out.deckId = targetPick.value;
      copyIfDefined(out, "confirmName", flat, ["confirmName", "confirm_name"]);
      break;
    }
    case "create_card": {
      for (const forbidden of FSRS_FORBIDDEN_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(flat, forbidden) && flat[forbidden] !== undefined) {
          throw new Error(
            `El campo "${forbidden}" pertenece al estado/repaso FSRS: los repasos y la programación FSRS son exclusivos de la app y no se editan por MCP.`
          );
        }
      }
      copyIfDefined(out, "deckId", flat, ["deckId", "deck_id"]);
      copyIfDefined(out, "front", flat, ["front", "question", "pregunta", "frente"]);
      copyIfDefined(out, "back", flat, ["back", "answer", "respuesta", "dorso"]);
      copyIfDefined(out, "source", flat, ["source"]);
      copyIfDefined(out, "starred", flat, ["starred", "favorite", "favorita", "destacada"]);
      copyIfDefined(out, "suspended", flat, ["suspended", "paused", "suspendida"]);
      copyIfDefined(out, "position", flat, ["position"]);
      break;
    }
    case "update_card": {
      for (const forbidden of FSRS_FORBIDDEN_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(flat, forbidden) && flat[forbidden] !== undefined) {
          throw new Error(
            `El campo "${forbidden}" pertenece al estado/repaso FSRS: los repasos y la programación FSRS son exclusivos de la app y no se editan por MCP.`
          );
        }
      }
      copyIfDefined(out, "cardId", flat, ["cardId", "card_id", "id"]);
      if (out.cardId === undefined && targetPick.found) out.cardId = targetPick.value;
      copyIfDefined(out, "deckId", flat, ["deckId", "deck_id", "targetDeckId", "target_deck_id"]);
      copyIfDefined(out, "front", flat, ["front", "question", "pregunta", "frente"]);
      copyIfDefined(out, "back", flat, ["back", "answer", "respuesta", "dorso"]);
      copyIfDefined(out, "starred", flat, ["starred", "favorite", "favorita", "destacada"]);
      copyIfDefined(out, "suspended", flat, ["suspended", "paused", "suspendida"]);
      copyIfDefined(out, "position", flat, ["position"]);
      if (out.suspended === undefined && defaultSuspended !== undefined) out.suspended = defaultSuspended;
      if (out.starred === undefined && defaultStarred !== undefined) out.starred = defaultStarred;
      break;
    }
    case "delete_card": {
      copyIfDefined(out, "cardId", flat, ["cardId", "card_id", "id"]);
      if (out.cardId === undefined && targetPick.found) out.cardId = targetPick.value;
      copyIfDefined(out, "confirmDelete", flat, ["confirmDelete", "confirm_delete"]);
      break;
    }
    case "create_note": {
      copyIfDefined(out, "title", flat, ["title", "titulo", "name"]);
      copyIfDefined(out, "description", flat, ["description", "descripcion", "summary", "resumen"]);
      copyIfDefined(out, "body", flat, ["body", "content", "contenido", "text", "texto", "cuerpo"]);
      copyIfDefined(out, "icon", flat, ["icon", "icono"]);
      copyIfDefined(out, "pinned", flat, ["pinned", "fijada"]);
      copyIfDefined(out, "deckIds", flat, ["deckIds", "deck_ids"]);
      if (out.deckIds === undefined) {
        const singleDeck = pickDefined(flat, ["deckId", "deck_id"]);
        if (singleDeck.found && typeof singleDeck.value === "string" && singleDeck.value.trim()) {
          out.deckIds = [singleDeck.value.trim()];
        }
      }
      copyIfDefined(out, "folderIds", flat, ["folderIds", "folder_ids"]);
      if (out.folderIds === undefined) {
        const singleFolder = pickDefined(flat, ["folderId", "folder_id"]);
        if (singleFolder.found && typeof singleFolder.value === "string" && singleFolder.value.trim()) {
          out.folderIds = [singleFolder.value.trim()];
        }
      }
      copyIfDefined(out, "tagNames", flat, ["tagNames", "tag_names", "tags"]);
      break;
    }
    case "update_note": {
      copyIfDefined(out, "noteId", flat, ["noteId", "note_id", "id"]);
      if (out.noteId === undefined && targetPick.found) out.noteId = targetPick.value;
      copyIfDefined(out, "title", flat, ["title", "titulo", "name"]);
      copyIfDefined(out, "description", flat, ["description", "descripcion", "summary", "resumen"]);
      copyIfDefined(out, "body", flat, ["body", "content", "contenido", "text", "texto", "cuerpo"]);
      copyIfDefined(out, "icon", flat, ["icon", "icono"]);
      copyIfDefined(out, "pinned", flat, ["pinned", "fijada"]);
      copyIfDefined(out, "deckIds", flat, ["deckIds", "deck_ids"]);
      if (out.deckIds === undefined) {
        const singleDeck = pickDefined(flat, ["deckId", "deck_id"]);
        if (singleDeck.found && typeof singleDeck.value === "string" && singleDeck.value.trim()) {
          out.deckIds = [singleDeck.value.trim()];
        }
      }
      copyIfDefined(out, "folderIds", flat, ["folderIds", "folder_ids"]);
      if (out.folderIds === undefined) {
        const singleFolder = pickDefined(flat, ["folderId", "folder_id"]);
        if (singleFolder.found && typeof singleFolder.value === "string" && singleFolder.value.trim()) {
          out.folderIds = [singleFolder.value.trim()];
        }
      }
      copyIfDefined(out, "tagNames", flat, ["tagNames", "tag_names", "tags"]);
      break;
    }
    case "delete_note": {
      copyIfDefined(out, "noteId", flat, ["noteId", "note_id", "id"]);
      if (out.noteId === undefined && targetPick.found) out.noteId = targetPick.value;
      copyIfDefined(out, "confirmDelete", flat, ["confirmDelete", "confirm_delete"]);
      break;
    }
    case "attach_deck_file": {
      copyIfDefined(out, "deckId", flat, ["deckId", "deck_id"]);
      copyIfDefined(out, "name", flat, ["name", "filename", "fileName", "file_name"]);
      copyIfDefined(out, "kind", flat, ["kind"]);
      copyIfDefined(out, "mimeType", flat, ["mimeType", "mime_type"]);
      copyIfDefined(out, "textContent", flat, ["textContent", "text_content", "content", "text"]);
      copyIfDefined(out, "base64Content", flat, ["base64Content", "base64_content", "base64"]);
      if (out.kind === undefined) {
        if (out.textContent !== undefined && out.base64Content === undefined) out.kind = "text";
        else if (out.base64Content !== undefined && out.textContent === undefined) out.kind = "file";
      }
      break;
    }
    case "delete_deck_file": {
      copyIfDefined(out, "fileId", flat, ["fileId", "file_id", "deckFileId", "deck_file_id", "id"]);
      if (out.fileId === undefined && targetPick.found) out.fileId = targetPick.value;
      copyIfDefined(out, "confirmDelete", flat, ["confirmDelete", "confirm_delete"]);
      break;
    }
    case "update_daily_limits": {
      copyIfDefined(out, "maxReviews", flat, ["maxReviews", "max_reviews", "reviewsPerDay", "repasosDiarios"]);
      copyIfDefined(out, "maxNew", flat, ["maxNew", "max_new", "newCardsPerDay", "nuevasDiarias"]);
      break;
    }
    default:
      Object.assign(out, flat, { type: canonicalType });
      break;
  }

  return { type: canonicalType, normalized: out };
}

function executeSingleAction(
  doc: SyncDocument,
  rawInput: unknown,
  ctx: { nowMs: number; nowIso: string; refMap: Map<string, string> }
) {
  const { type, normalized: rawAction } = normalizeActionInput(rawInput);
  const refId = asOptionalString(rawAction.refId)?.trim();
  const registerRef = (id: string) => {
    if (refId) ctx.refMap.set(refId, id);
  };

  try {
    switch (type) {
    case "create_folder": {
      const name = asOptionalString(rawAction.name)?.trim() || "";
      if (!name) throw new Error("create_folder requiere un nombre no vacío.");
      const parentId = resolveOptionalRefId(rawAction.parentId, ctx.refMap);
      if (parentId !== null && !doc.folders[parentId]) {
        throw new Error(`La carpeta padre ${parentId} no existe.`);
      }
      const id = `mcp-folder-${globalThis.crypto.randomUUID()}`;
      doc.folders[id] = { name, created_at: ctx.nowIso, parent_id: parentId };
      registerRef(id);
      return { type, entityType: "folder", id, name, parentId };
    }

    case "rename_folder": {
      const folderId = resolveRefId(rawAction.folderId, ctx.refMap);
      const folder = doc.folders[folderId];
      if (!folder) throw new Error(`La carpeta ${folderId} no existe.`);
      const name = asOptionalString(rawAction.name)?.trim() || "";
      if (!name) throw new Error("rename_folder requiere un nombre no vacío.");
      folder.name = name;
      return { type, entityType: "folder", id: folderId, name };
    }

    case "move_folder": {
      const folderId = resolveRefId(rawAction.folderId, ctx.refMap);
      const folder = doc.folders[folderId];
      if (!folder) throw new Error(`La carpeta ${folderId} no existe.`);
      const parentId = resolveOptionalRefId(rawAction.parentId, ctx.refMap);
      if (parentId !== null && !doc.folders[parentId]) {
        throw new Error(`La carpeta de destino ${parentId} no existe.`);
      }
      const folders = folderListWithIds(doc);
      if (!canMoveFolder(folders, folderId, parentId)) {
        throw new Error("No podés mover una carpeta dentro de sí misma o de una subcarpeta.");
      }
      folder.parent_id = parentId;
      return { type, entityType: "folder", id: folderId, parentId };
    }

    case "delete_folder": {
      const folderId = resolveRefId(rawAction.folderId, ctx.refMap);
      const folder = doc.folders[folderId];
      if (!folder) throw new Error(`La carpeta ${folderId} no existe.`);
      if (rawAction.confirmName !== folder.name) {
        throw new Error(
          `Para eliminar la carpeta "${folder.name}", confirmName debe coincidir exactamente con su nombre.`
        );
      }
      const deleteDeckIds = Array.isArray(rawAction.deleteDeckIds)
        ? rawAction.deleteDeckIds.map((id) => resolveRefId(id, ctx.refMap))
        : [];
      for (const deckId of deleteDeckIds) {
        const deck = doc.decks[deckId];
        if (!deck || deck.folder_id !== folderId) {
          throw new Error(`El mazo ${deckId} no pertenece a la carpeta que estás eliminando.`);
        }
        deleteDeckFromDoc(doc, deckId);
      }
      const fallbackParent = folder.parent_id ?? null;
      for (const child of Object.values(doc.folders)) {
        if (child.parent_id === folderId) child.parent_id = fallbackParent;
      }
      let detachedDecks = 0;
      for (const deck of Object.values(doc.decks)) {
        if (deck.folder_id === folderId) {
          deck.folder_id = null;
          detachedDecks += 1;
        }
      }
      doc.note_folders = doc.note_folders.filter(([, fid]) => fid !== folderId);
      delete doc.folders[folderId];
      return {
        type,
        entityType: "folder",
        id: folderId,
        deletedName: folder.name,
        deletedDeckCount: deleteDeckIds.length,
        detachedDeckCount: detachedDecks,
      };
    }

    case "create_deck": {
      const name = asOptionalString(rawAction.name)?.trim() || "";
      if (!name) throw new Error("create_deck requiere un nombre no vacío.");
      const folderId = resolveOptionalRefId(rawAction.folderId, ctx.refMap);
      if (folderId !== null && !doc.folders[folderId]) {
        throw new Error(`La carpeta ${folderId} no existe.`);
      }
      let priority = 100;
      if (rawAction.priority !== undefined) {
        const num = Number(rawAction.priority);
        if (!Number.isFinite(num) || num < 0 || num > 100) {
          throw new Error("priority debe ser un número entre 0 y 100.");
        }
        priority = Math.round(num);
      }
      const icon =
        rawAction.icon === undefined || rawAction.icon === null
          ? null
          : String(rawAction.icon).trim() || null;

      const id = `mcp-deck-${globalThis.crypto.randomUUID()}`;
      doc.decks[id] = {
        name,
        created_at: ctx.nowIso,
        priority,
        icon,
        folder_id: folderId,
      };
      if (rawAction.tagNames !== undefined) {
        const tagIds = resolveTagIds(doc, rawAction.tagNames);
        doc.deck_tags = normalizeLinkPairs([
          ...doc.deck_tags,
          ...tagIds.map((tagId): LinkPair => [id, tagId]),
        ]);
      }
      registerRef(id);
      return { type, entityType: "deck", id, name, folderId, priority };
    }

    case "update_deck": {
      const deckId = resolveRefId(rawAction.deckId, ctx.refMap);
      const deck = doc.decks[deckId];
      if (!deck) throw new Error(`El mazo ${deckId} no existe.`);

      if (rawAction.name !== undefined) {
        const clean = asOptionalString(rawAction.name)?.trim() || "";
        if (!clean) throw new Error("El nombre del mazo no puede quedar vacío.");
        deck.name = clean;
      }
      if (Object.prototype.hasOwnProperty.call(rawAction, "folderId")) {
        const folderId = resolveOptionalRefId(rawAction.folderId, ctx.refMap);
        if (folderId !== null && !doc.folders[folderId]) {
          throw new Error(`La carpeta ${folderId} no existe.`);
        }
        deck.folder_id = folderId;
      }
      if (rawAction.priority !== undefined) {
        const num = Number(rawAction.priority);
        if (!Number.isFinite(num) || num < 0 || num > 100) {
          throw new Error("priority debe ser un número entre 0 y 100.");
        }
        deck.priority = Math.round(num);
      }
      if (Object.prototype.hasOwnProperty.call(rawAction, "icon")) {
        deck.icon = rawAction.icon === null ? null : String(rawAction.icon).trim() || null;
      }
      if (rawAction.tagNames !== undefined) {
        const tagIds = resolveTagIds(doc, rawAction.tagNames);
        doc.deck_tags = normalizeLinkPairs([
          ...doc.deck_tags.filter(([did]) => did !== deckId),
          ...tagIds.map((tagId): LinkPair => [deckId, tagId]),
        ]);
        pruneUnusedTags(doc);
      }
      return { type, entityType: "deck", id: deckId, name: deck.name, priority: deck.priority };
    }

    case "delete_deck": {
      const deckId = resolveRefId(rawAction.deckId, ctx.refMap);
      const deck = doc.decks[deckId];
      if (!deck) throw new Error(`El mazo ${deckId} no existe.`);
      if (rawAction.confirmName !== deck.name) {
        throw new Error(
          `Para eliminar el mazo "${deck.name}", confirmName debe coincidir exactamente con su nombre.`
        );
      }
      const deletedCards = deleteDeckFromDoc(doc, deckId);
      return { type, entityType: "deck", id: deckId, deletedName: deck.name, deletedCardCount: deletedCards };
    }

    case "create_card": {
      const deckId = resolveRefId(rawAction.deckId, ctx.refMap);
      if (!doc.decks[deckId]) throw new Error(`El mazo ${deckId} no existe.`);
      const front = compileMcpRichField(rawAction.front, "create_card.front");
      if (!hasRichContent(front)) throw new Error("create_card requiere un frente no vacío.");
      const compiledBack = compileMcpRichField(rawAction.back, "create_card.back");
      if (!hasRichContent(compiledBack)) {
        throw new Error("create_card requiere un dorso con contenido válido.");
      }
      const sourceRaw = rawAction.source ?? "manual";
      if (sourceRaw !== "manual" && sourceRaw !== "ai" && sourceRaw !== "hybrid") {
        throw new Error("source debe ser manual, ai o hybrid.");
      }
      const starred = asOptionalBoolean(rawAction.starred) ? 1 : 0;
      const suspended = asOptionalBoolean(rawAction.suspended) ? 1 : 0;

      let position: number | null;
      if (Object.prototype.hasOwnProperty.call(rawAction, "position")) {
        if (rawAction.position === null) {
          position = null;
        } else {
          const posNum = Number(rawAction.position);
          if (!Number.isInteger(posNum) || posNum < 0) {
            throw new Error("position debe ser un entero >= 0 o null.");
          }
          position = posNum;
        }
      } else {
        const maxPos = Object.values(doc.cards)
          .filter((c) => c.deck_id === deckId && c.position != null)
          .reduce((acc, c) => Math.max(acc, Number(c.position)), -1);
        position = maxPos + 1;
      }

      const id = `mcp-card-${globalThis.crypto.randomUUID()}`;
      const fsrs = newCardState(new Date(ctx.nowMs));
      doc.cards[id] = {
        deck_id: deckId,
        front,
        back: compiledBack,
        source: sourceRaw,
        origin_card_id: null,
        created_at: ctx.nowIso,
        due: fsrs.due || ctx.nowIso,
        stability: fsrs.stability,
        difficulty: fsrs.difficulty,
        elapsed_days: fsrs.elapsed_days,
        scheduled_days: fsrs.scheduled_days,
        reps: fsrs.reps,
        lapses: fsrs.lapses,
        learning_steps: fsrs.learning_steps,
        state: fsrs.state,
        last_review: fsrs.last_review,
        starred,
        position,
        suspended,
      };
      registerRef(id);
      return { type, entityType: "card", id, deckId };
    }

    case "update_card": {
      const cardId = resolveRefId(rawAction.cardId, ctx.refMap);
      const card = doc.cards[cardId];
      if (!card) throw new Error(`La tarjeta ${cardId} no existe.`);

      if (rawAction.deckId !== undefined) {
        const nextDeckId = resolveRefId(rawAction.deckId, ctx.refMap);
        if (!doc.decks[nextDeckId]) throw new Error(`El mazo de destino ${nextDeckId} no existe.`);
        card.deck_id = nextDeckId;
      }
      if (rawAction.front !== undefined) {
        const front = compileMcpRichField(rawAction.front, "update_card.front");
        if (!hasRichContent(front)) throw new Error("El frente de la tarjeta no puede quedar vacío.");
        card.front = front;
      }
      if (rawAction.back !== undefined) {
        const compiledBack = compileMcpRichField(rawAction.back, "update_card.back");
        if (!hasRichContent(compiledBack)) {
          throw new Error("El dorso de la tarjeta no puede quedar vacío.");
        }
        card.back = compiledBack;
      }
      if (rawAction.starred !== undefined) {
        const val = asOptionalBoolean(rawAction.starred);
        if (val === undefined) throw new Error("starred debe ser booleano.");
        card.starred = val ? 1 : 0;
      }
      if (rawAction.suspended !== undefined) {
        const val = asOptionalBoolean(rawAction.suspended);
        if (val === undefined) throw new Error("suspended debe ser booleano.");
        card.suspended = val ? 1 : 0;
      }
      if (Object.prototype.hasOwnProperty.call(rawAction, "position")) {
        if (rawAction.position === null) {
          card.position = null;
        } else {
          const posNum = Number(rawAction.position);
          if (!Number.isInteger(posNum) || posNum < 0) {
            throw new Error("position debe ser un entero >= 0 o null.");
          }
          card.position = posNum;
        }
      }
      return { type, entityType: "card", id: cardId, deckId: card.deck_id };
    }

    case "delete_card": {
      const cardId = resolveRefId(rawAction.cardId, ctx.refMap);
      if (!doc.cards[cardId]) throw new Error(`La tarjeta ${cardId} no existe.`);
      if (rawAction.confirmDelete !== true) {
        throw new Error("delete_card requiere confirmDelete: true.");
      }
      deleteCardFromDoc(doc, cardId);
      return { type, entityType: "card", id: cardId, deleted: true };
    }

    case "create_note": {
      const title = typeof rawAction.title === "string" ? rawAction.title : "";
      const description = typeof rawAction.description === "string" ? rawAction.description : "";
      const body = compileMcpRichField(rawAction.body ?? "", "create_note.body", { allowEmpty: true });
      if (!title.trim() && !description.trim() && !hasRichContent(body)) {
        throw new Error("create_note requiere al menos título, descripción o cuerpo.");
      }
      const icon =
        rawAction.icon === undefined || rawAction.icon === null
          ? null
          : String(rawAction.icon).trim() || null;
      const pinned = asOptionalBoolean(rawAction.pinned) ? 1 : 0;

      const deckIds = rawAction.deckIds === undefined
        ? []
        : Array.isArray(rawAction.deckIds)
          ? rawAction.deckIds.map((id) => resolveRefId(id, ctx.refMap))
          : (() => { throw new Error("deckIds debe ser una lista."); })();
      for (const did of deckIds) {
        if (!doc.decks[did]) throw new Error(`El mazo ${did} no existe.`);
      }

      const folderIds = rawAction.folderIds === undefined
        ? []
        : Array.isArray(rawAction.folderIds)
          ? rawAction.folderIds.map((id) => resolveRefId(id, ctx.refMap))
          : (() => { throw new Error("folderIds debe ser una lista."); })();
      for (const fid of folderIds) {
        if (!doc.folders[fid]) throw new Error(`La carpeta ${fid} no existe.`);
      }

      const id = `mcp-note-${globalThis.crypto.randomUUID()}`;
      doc.notes[id] = {
        title,
        description,
        body,
        excerpt: buildExcerpt(body),
        icon,
        pinned,
        created_at: ctx.nowIso,
        updated_at: ctx.nowIso,
      };
      if (deckIds.length) {
        doc.note_decks = normalizeLinkPairs([
          ...doc.note_decks,
          ...deckIds.map((did): LinkPair => [id, did]),
        ]);
      }
      if (folderIds.length) {
        doc.note_folders = normalizeLinkPairs([
          ...doc.note_folders,
          ...folderIds.map((fid): LinkPair => [id, fid]),
        ]);
      }
      if (rawAction.tagNames !== undefined) {
        const tagIds = resolveTagIds(doc, rawAction.tagNames);
        doc.note_tags = normalizeLinkPairs([
          ...doc.note_tags,
          ...tagIds.map((tid): LinkPair => [id, tid]),
        ]);
      }
      registerRef(id);
      return { type, entityType: "note", id, title };
    }

    case "update_note": {
      const noteId = resolveRefId(rawAction.noteId, ctx.refMap);
      const note = doc.notes[noteId];
      if (!note) throw new Error(`La nota ${noteId} no existe.`);

      if (rawAction.title !== undefined) note.title = String(rawAction.title ?? "");
      if (rawAction.description !== undefined) note.description = String(rawAction.description ?? "");
      if (rawAction.body !== undefined) {
        note.body = compileMcpRichField(rawAction.body, "update_note.body", { allowEmpty: true });
        note.excerpt = buildExcerpt(note.body);
      }
      if (Object.prototype.hasOwnProperty.call(rawAction, "icon")) {
        note.icon = rawAction.icon === null ? null : String(rawAction.icon).trim() || null;
      }
      if (rawAction.pinned !== undefined) {
        const val = asOptionalBoolean(rawAction.pinned);
        if (val === undefined) throw new Error("pinned debe ser booleano.");
        note.pinned = val ? 1 : 0;
      }
      if (rawAction.deckIds !== undefined) {
        if (!Array.isArray(rawAction.deckIds)) throw new Error("deckIds debe ser una lista.");
        const deckIds = rawAction.deckIds.map((id) => resolveRefId(id, ctx.refMap));
        for (const did of deckIds) {
          if (!doc.decks[did]) throw new Error(`El mazo ${did} no existe.`);
        }
        doc.note_decks = normalizeLinkPairs([
          ...doc.note_decks.filter(([nid]) => nid !== noteId),
          ...deckIds.map((did): LinkPair => [noteId, did]),
        ]);
      }
      if (rawAction.folderIds !== undefined) {
        if (!Array.isArray(rawAction.folderIds)) throw new Error("folderIds debe ser una lista.");
        const folderIds = rawAction.folderIds.map((id) => resolveRefId(id, ctx.refMap));
        for (const fid of folderIds) {
          if (!doc.folders[fid]) throw new Error(`La carpeta ${fid} no existe.`);
        }
        doc.note_folders = normalizeLinkPairs([
          ...doc.note_folders.filter(([nid]) => nid !== noteId),
          ...folderIds.map((fid): LinkPair => [noteId, fid]),
        ]);
      }
      if (rawAction.tagNames !== undefined) {
        const tagIds = resolveTagIds(doc, rawAction.tagNames);
        doc.note_tags = normalizeLinkPairs([
          ...doc.note_tags.filter(([nid]) => nid !== noteId),
          ...tagIds.map((tid): LinkPair => [noteId, tid]),
        ]);
        pruneUnusedTags(doc);
      }
      note.updated_at = ctx.nowIso;
      return { type, entityType: "note", id: noteId, title: note.title };
    }

    case "delete_note": {
      const noteId = resolveRefId(rawAction.noteId, ctx.refMap);
      if (!doc.notes[noteId]) throw new Error(`La nota ${noteId} no existe.`);
      if (rawAction.confirmDelete !== true) {
        throw new Error("delete_note requiere confirmDelete: true.");
      }
      doc.note_decks = doc.note_decks.filter(([nid]) => nid !== noteId);
      doc.note_folders = doc.note_folders.filter(([nid]) => nid !== noteId);
      doc.note_tags = doc.note_tags.filter(([nid]) => nid !== noteId);
      pruneUnusedTags(doc);
      delete doc.notes[noteId];
      return { type, entityType: "note", id: noteId, deleted: true };
    }

    case "attach_deck_file": {
      const deckId = resolveRefId(rawAction.deckId, ctx.refMap);
      if (!doc.decks[deckId]) throw new Error(`El mazo ${deckId} no existe.`);
      const existingCount = Object.values(doc.deck_files || {}).filter((f) => f.deck_id === deckId).length;
      if (existingCount >= MAX_DECK_FILES) {
        throw new Error(`Cada mazo admite hasta ${MAX_DECK_FILES} archivos.`);
      }
      const name = asOptionalString(rawAction.name)?.trim() || "";
      if (!name) throw new Error("attach_deck_file requiere un nombre de archivo válido.");
      const kind = rawAction.kind === "text" || rawAction.kind === "file" ? rawAction.kind : null;
      if (!kind) throw new Error("attach_deck_file requiere kind 'text' o 'file'.");
      const mimeType = asOptionalString(rawAction.mimeType)?.trim() || (kind === "text" ? "text/plain" : "application/octet-stream");
      const textContent = kind === "text" ? asOptionalString(rawAction.textContent) ?? "" : null;
      const base64Content = kind === "file" ? asOptionalString(rawAction.base64Content) ?? "" : null;
      if (kind === "text" && !textContent) {
        throw new Error("attach_deck_file con kind 'text' requiere textContent no vacío.");
      }
      if (kind === "file" && !base64Content) {
        throw new Error("attach_deck_file con kind 'file' requiere base64Content no vacío.");
      }
      const sizeBytes = kind === "text"
        ? textEncoder.encode(textContent || "").byteLength
        : Math.round(((base64Content || "").length * 3) / 4);
      if (sizeBytes > MAX_DECK_FILE_BYTES) {
        throw new Error(`"${name}" supera el límite de ~10 MB por archivo.`);
      }
      const id = `mcp-file-${globalThis.crypto.randomUUID()}`;
      doc.deck_files[id] = {
        deck_id: deckId,
        name,
        mime_type: mimeType,
        kind,
        size_bytes: sizeBytes,
        text_content: textContent,
        base64_content: base64Content,
        created_at: ctx.nowIso,
      };
      registerRef(id);
      return { type, entityType: "deck_file", id, deckId, name, mimeType, kind, sizeBytes };
    }

    case "delete_deck_file": {
      const fileId = resolveRefId(rawAction.fileId, ctx.refMap);
      const file = doc.deck_files[fileId];
      if (!file) throw new Error(`El archivo ${fileId} no existe.`);
      if (rawAction.confirmDelete !== true) {
        throw new Error("delete_deck_file requiere confirmDelete: true.");
      }
      delete doc.deck_files[fileId];
      return { type, entityType: "deck_file", id: fileId, deckId: file.deck_id, deleted: true };
    }

    case "update_daily_limits": {
      const current = readDailyLimits(doc);
      const maxReviews =
        rawAction.maxReviews !== undefined ? Number(rawAction.maxReviews) : current.maxReviews;
      const maxNew = rawAction.maxNew !== undefined ? Number(rawAction.maxNew) : current.maxNew;
      if (!Number.isInteger(maxReviews) || maxReviews < 0 || maxReviews > 100) {
        throw new Error("maxReviews debe ser un entero entre 0 y 100.");
      }
      if (!Number.isInteger(maxNew) || maxNew < 0 || maxNew > 50) {
        throw new Error("maxNew debe ser un entero entre 0 y 50.");
      }
      doc.study_preferences.dailyLimits = {
        max_reviews: maxReviews,
        max_new: maxNew,
      };
      return { type, entityType: "study_preferences", maxReviews, maxNew };
    }

    default:
      throw new Error(
        `Acción no soportada: "${type}". Acciones válidas: ${ACTION_TYPES.join(", ")}. Los repasos FSRS no se registran por MCP.`
      );
    }
  } catch (error) {
    const schemaHint = ACTION_SCHEMAS[type];
    const message = error instanceof Error ? error.message : String(error);
    if (schemaHint && !message.includes("Esquema esperado:")) {
      throw new Error(`${message} Esquema esperado: ${schemaHint}`);
    }
    throw error;
  }
}

export function createActiveCardTools(store: ActiveCardStore): McpToolDefinition[] {
  const tzOffsetMinutes = store.tzOffsetMinutes;
  return [
    {
      name: "activecard_account_status",
      description:
        "Devuelve el estado de la cuenta conectada en Supabase, revisión en nube, límites diarios y conteos de biblioteca.",
      annotations: { ...READ_ONLY_ANNOTATIONS, title: "Estado de cuenta ActiveCard" },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      handler: async () => {
        const ws = await store.readWorkspace();
        return {
          connected: true,
          email: ws.email,
          userId: ws.userId,
          revision: ws.revision,
          dailyLimits: readDailyLimits(ws.document),
          counts: {
            folders: Object.keys(ws.document.folders).length,
            decks: Object.keys(ws.document.decks).length,
            deckFiles: Object.keys(ws.document.deck_files || {}).length,
            cards: Object.keys(ws.document.cards).length,
            notes: Object.keys(ws.document.notes).length,
            reviewLogs: Object.keys(ws.document.review_logs).length,
            gymChats: Object.keys(ws.document.gym_chats).length,
          },
        };
      },
    },

    {
      name: "activecard_get_overview",
      description:
        "Resumen diario del estudio: progreso del día, pendientes según prioridades y topes diarios, racha, puntaje de recuerdo a 30 días y tarjetas débiles.",
      annotations: {
        title: "Resumen diario de estudio",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          weakMinLapses: { type: "integer", minimum: 1, default: 3 },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 12 },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const ws = await store.readWorkspace();
        const nowMs = store.now();
        const now = new Date(nowMs);
        const doc = ws.document;
        const daily = computeDailyStats(doc, nowMs, tzOffsetMinutes);

        const activeDayKeys = Array.from(
          new Set(
            Object.values(doc.review_logs)
              .map((log) => {
                const ts = Date.parse(log.reviewed_at);
                return Number.isFinite(ts) ? dayKeyForMs(ts, tzOffsetMinutes) : "";
              })
              .filter(Boolean)
          )
        ).sort((a, b) => b.localeCompare(a));
        const countStreakFn = countStreak as unknown as (
          datesDesc: string[],
          now?: Date,
          todayKey?: string
        ) => { days: number; activeToday: boolean };
        const streak = countStreakFn(activeDayKeys, now, dayKeyForMs(nowMs, tzOffsetMinutes));

        const since30Ms = daysAgoStartMs(30, nowMs, tzOffsetMinutes);
        const since60Ms = daysAgoStartMs(60, nowMs, tzOffsetMinutes);
        const current30Logs: { rating: "again" | "hard" | "good" }[] = [];
        const prev30Logs: { rating: "again" | "hard" | "good" }[] = [];
        for (const log of Object.values(doc.review_logs)) {
          const ts = Date.parse(log.reviewed_at);
          if (!Number.isFinite(ts)) continue;
          if (ts >= since30Ms) current30Logs.push(log);
          else if (ts >= since60Ms) prev30Logs.push(log);
        }
        const score30 = computeRecallScore(current30Logs);
        const prevScore30 = computeRecallScore(prev30Logs);

        const weakMinLapses =
          args.weakMinLapses === undefined
            ? 3
            : Number.isInteger(Number(args.weakMinLapses)) && Number(args.weakMinLapses) >= 1
              ? Number(args.weakMinLapses)
              : (() => { throw new Error("weakMinLapses debe ser un entero >= 1."); })();
        const sampleLimit = asLimit(args.limit, 12, 50);

        const weakCards = Object.entries(doc.cards)
          .filter(([, card]) => !card.suspended && card.lapses >= weakMinLapses)
          .sort(([, a], [, b]) => b.lapses - a.lapses)
          .slice(0, sampleLimit)
          .map(([id, card]) => ({
            id,
            deckId: card.deck_id,
            deckName: doc.decks[card.deck_id]?.name || "",
            frontPlain: toPlainText(card.front).slice(0, 140),
            lapses: card.lapses,
            reps: card.reps,
          }));

        return {
          revision: ws.revision,
          today: {
            done: daily.done,
            remaining: daily.remaining,
            total: daily.total,
            pct: daily.pct,
            retryCount: daily.retryCount,
            queueSample: daily.queue.slice(0, sampleLimit).map((c) => ({
              id: c.id,
              deckId: c.deck_id,
              deckName: doc.decks[c.deck_id]?.name || "",
              frontPlain: toPlainText(c.front).slice(0, 120),
              state: c.state,
            })),
          },
          streak,
          recall30d: {
            score: score30,
            total: current30Logs.length,
            delta: score30 !== null && prevScore30 !== null ? score30 - prevScore30 : null,
          },
          weakCards,
          dailyLimits: daily.limits,
          counts: {
            folders: Object.keys(doc.folders).length,
            decks: Object.keys(doc.decks).length,
            deckFiles: Object.keys(doc.deck_files || {}).length,
            cards: Object.keys(doc.cards).length,
            notes: Object.keys(doc.notes).length,
          },
        };
      },
    },

    {
      name: "activecard_list_library",
      description:
        "Lista carpetas (jerárquicas), mazos, tarjetas, notas, archivos de mazos, chats del Gimnasio y etiquetas de la biblioteca con filtros.",
      annotations: {
        title: "Listar biblioteca",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          entity: {
            type: "string",
            enum: ["all", "folders", "decks", "deck_files", "cards", "notes", "gym_chats", "tags"],
            default: "all",
          },
          folderId: { type: "string" },
          deckId: { type: "string" },
          tag: { type: "string" },
          pinned: { type: "boolean" },
          includeSuspended: { type: "boolean", default: true },
          limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const ws = await store.readWorkspace();
        const doc = ws.document;
        const nowMs = store.now();
        const entity = typeof args.entity === "string" ? args.entity : "all";
        const folderFilter = asOptionalString(args.folderId)?.trim();
        const deckFilter = asOptionalString(args.deckId)?.trim();
        const tagFilter = asOptionalString(args.tag)?.trim().toLowerCase();
        const pinnedFilter = asOptionalBoolean(args.pinned);
        const includeSuspended = args.includeSuspended !== false;
        const limit = asLimit(args.limit, 100, 500);

        const foldersWithIds = folderListWithIds(doc);
        const deckCountByFolder = new Map<string, number>();
        for (const deck of Object.values(doc.decks)) {
          if (deck.folder_id) {
            deckCountByFolder.set(deck.folder_id, (deckCountByFolder.get(deck.folder_id) || 0) + 1);
          }
        }

        const out: Record<string, unknown> = { revision: ws.revision };

        if (entity === "all" || entity === "folders") {
          const flattenedList = flattenFolders(foldersWithIds) as (FolderRow & { id: string; depth: number })[];
          const flattened = flattenedList.map((f) => ({
            id: f.id,
            name: f.name,
            parentId: f.parent_id ?? null,
            depth: f.depth,
            pathNames: folderPath(foldersWithIds, f.id).map((p) => p.name),
            deckCount: deckCountByFolder.get(f.id) || 0,
            createdAt: doc.folders[f.id]?.created_at,
          }));
          out.folders = folderFilter
            ? flattened.filter((f) => f.id === folderFilter || f.parentId === folderFilter).slice(0, limit)
            : flattened.slice(0, limit);
        }

        if (entity === "all" || entity === "decks") {
          let decks = Object.entries(doc.decks).map(([id, deck]) => serializeDeck(doc, id, deck, nowMs, tzOffsetMinutes));
          if (folderFilter) decks = decks.filter((d) => d.folderId === folderFilter);
          if (tagFilter) decks = decks.filter((d) => d.tagNames.some((t) => t.toLowerCase() === tagFilter));
          out.decks = decks.sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit);
        }

        if (entity === "cards") {
          let cards = Object.entries(doc.cards).map(([id, card]) => serializeCard(doc, id, card));
          if (deckFilter) cards = cards.filter((c) => c.deckId === deckFilter);
          if (folderFilter) {
            cards = cards.filter((c) => doc.decks[c.deckId]?.folder_id === folderFilter);
          }
          if (!includeSuspended) cards = cards.filter((c) => !c.suspended);
          out.cards = cards.slice(0, limit);
        }

        if (entity === "all" || entity === "notes") {
          let notes = Object.entries(doc.notes)
            .sort(([, a], [, b]) => {
              if ((b.pinned || 0) !== (a.pinned || 0)) return (b.pinned || 0) - (a.pinned || 0);
              return b.updated_at.localeCompare(a.updated_at);
            })
            .map(([id, note]) => serializeNoteSummary(doc, id, note));
          if (deckFilter) notes = notes.filter((n) => n.deckIds.includes(deckFilter));
          if (folderFilter) notes = notes.filter((n) => n.folderIds.includes(folderFilter));
          if (tagFilter) notes = notes.filter((n) => n.tagNames.some((t) => t.toLowerCase() === tagFilter));
          if (pinnedFilter !== undefined) notes = notes.filter((n) => n.pinned === pinnedFilter);
          out.notes = notes.slice(0, limit);
        }

        if (entity === "all" || entity === "tags") {
          out.tags = Object.entries(doc.tags)
            .map(([id, row]) => ({ id, name: row.name }))
            .sort((a, b) => a.name.localeCompare(b.name))
            .slice(0, limit);
        }

        if (entity === "deck_files" || (entity === "all" && Object.keys(doc.deck_files || {}).length > 0)) {
          let files = Object.entries(doc.deck_files || {})
            .sort(([, a], [, b]) => b.created_at.localeCompare(a.created_at))
            .map(([id, file]) => serializeDeckFileSummary(doc, id, file));
          if (deckFilter) files = files.filter((f) => f.deckId === deckFilter);
          if (folderFilter) files = files.filter((f) => doc.decks[f.deckId]?.folder_id === folderFilter);
          out.deckFiles = files.slice(0, limit);
        }

        if (entity === "gym_chats" || (entity === "all" && Object.keys(doc.gym_chats || {}).length > 0)) {
          out.gymChats = Object.entries(doc.gym_chats || {})
            .sort(([, a], [, b]) => b.updated_at.localeCompare(a.updated_at))
            .map(([id, chat]) => serializeGymChatSummary(doc, id, chat))
            .slice(0, limit);
        }

        return out;
      },
    },

    {
      name: "activecard_search",
      description:
        "Búsqueda normalizada (sin tildes ni mayúsculas) sobre carpetas, mazos, tarjetas (texto plano), notas, archivos adjuntos de mazos y chats del Gimnasio.",
      annotations: {
        title: "Buscar en biblioteca",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string" },
          scope: {
            type: "string",
            enum: ["all", "folders", "decks", "cards", "notes", "deck_files", "gym_chats"],
            default: "all",
          },
          limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
        },
        required: ["query"],
        additionalProperties: false,
      },
      handler: async (args) => {
        const rawQuery = asOptionalString(args.query)?.trim() || "";
        if (!rawQuery) throw new Error("query debe ser un texto no vacío.");
        const q = normalizeSearch(rawQuery);
        const scope = typeof args.scope === "string" ? args.scope : "all";
        const limit = asLimit(args.limit, 25, 100);

        const ws = await store.readWorkspace();
        const doc = ws.document;
        const nowMs = store.now();
        const matches = (value: string) => normalizeSearch(value).includes(q);

        const result: Record<string, unknown> = { query: rawQuery, revision: ws.revision };

        if (scope === "all" || scope === "folders") {
          const allFolders = folderListWithIds(doc);
          result.folders = allFolders
            .filter((f) => matches(f.name))
            .slice(0, limit)
            .map((f) => ({
              id: f.id,
              name: f.name,
              parentId: f.parent_id,
              pathNames: folderPath(allFolders, f.id).map((p) => p.name),
            }));
        }

        if (scope === "all" || scope === "decks") {
          result.decks = Object.entries(doc.decks)
            .map(([id, deck]) => serializeDeck(doc, id, deck, nowMs, tzOffsetMinutes))
            .filter((d) => matches(d.name) || d.tagNames.some((t) => matches(t)))
            .slice(0, limit);
        }

        if (scope === "all" || scope === "cards") {
          result.cards = Object.entries(doc.cards)
            .filter(([, card]) => matches(toPlainText(card.front)) || matches(toPlainText(card.back)))
            .slice(0, limit)
            .map(([id, card]) => serializeCard(doc, id, card));
        }

        if (scope === "all" || scope === "notes") {
          result.notes = Object.entries(doc.notes)
            .filter(
              ([, note]) =>
                matches(note.title) || matches(note.description) || matches(toPlainText(note.body))
            )
            .slice(0, limit)
            .map(([id, note]) => serializeNoteSummary(doc, id, note));
        }

        if (scope === "all" || scope === "deck_files") {
          const matchedFiles = Object.entries(doc.deck_files || {})
            .filter(([, file]) => matches(file.name) || (file.text_content ? matches(file.text_content) : false))
            .slice(0, limit)
            .map(([id, file]) => serializeDeckFileSummary(doc, id, file));
          if (scope === "deck_files" || matchedFiles.length > 0) {
            result.deckFiles = matchedFiles;
          }
        }

        if (scope === "all" || scope === "gym_chats") {
          const matchedChats = Object.entries(doc.gym_chats || {})
            .filter(([chatId, chat]) => {
              if (matches(chat.title)) return true;
              return Object.values(doc.gym_messages).some(
                (msg) => msg.chat_id === chatId && matches(toPlainText(msg.text))
              );
            })
            .sort(([, a], [, b]) => b.updated_at.localeCompare(a.updated_at))
            .slice(0, limit)
            .map(([id, chat]) => serializeGymChatSummary(doc, id, chat));
          if (scope === "gym_chats" || matchedChats.length > 0) {
            result.gymChats = matchedChats;
          }
        }

        return result;
      },
    },

    {
      name: "activecard_read_entity",
      description:
        "Lee el detalle completo de una carpeta, mazo (con notas y archivos adjuntos), tarjeta, nota, archivo de mazo o chat del Gimnasio.",
      annotations: {
        title: "Leer detalle de entidad",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          entityType: { type: "string", enum: ["folder", "deck", "deck_file", "card", "note", "gym_chat"] },
          id: { type: "string" },
          includeCards: { type: "boolean", default: true },
          includeBase64: { type: "boolean", default: false },
          maxChars: { type: "integer", minimum: 1000, maximum: 200000, default: 60000 },
          reviewLimit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        },
        required: ["entityType", "id"],
        additionalProperties: false,
      },
      handler: async (args) => {
        const entityType = asOptionalString(args.entityType);
        const id = asOptionalString(args.id)?.trim();
        if (!entityType || !id) {
          throw new Error("entityType e id son obligatorios.");
        }
        const ws = await store.readWorkspace();
        const doc = ws.document;
        const nowMs = store.now();

        if (entityType === "folder") {
          const folder = doc.folders[id];
          if (!folder) throw new Error(`No existe la carpeta ${id}.`);
          const folders = folderListWithIds(doc);
          const subfolders = folders
            .filter((f) => f.parent_id === id)
            .map((f) => ({ id: f.id, name: f.name, createdAt: f.created_at }));
          const decks = Object.entries(doc.decks)
            .filter(([, d]) => d.folder_id === id)
            .map(([did, d]) => serializeDeck(doc, did, d, nowMs, tzOffsetMinutes));
          return {
            entityType,
            revision: ws.revision,
            folder: {
              id,
              name: folder.name,
              parentId: folder.parent_id,
              createdAt: folder.created_at,
              path: folderPath(folders, id).map((p) => ({ id: p.id, name: p.name })),
              subfolders,
              decks,
              notes: notesForFolder(doc, id),
            },
          };
        }

        if (entityType === "deck") {
          const deck = doc.decks[id];
          if (!deck) throw new Error(`No existe el mazo ${id}.`);
          const includeCards = args.includeCards !== false;
          const folders = folderListWithIds(doc);
          const cards = includeCards
            ? Object.entries(doc.cards)
                .filter(([, c]) => c.deck_id === id)
                .sort(([, a], [, b]) => {
                  const posA = a.position ?? Number.MAX_SAFE_INTEGER;
                  const posB = b.position ?? Number.MAX_SAFE_INTEGER;
                  if (posA !== posB) return posA - posB;
                  return a.created_at.localeCompare(b.created_at);
                })
                .map(([cid, c]) => serializeCard(doc, cid, c))
            : undefined;
          const files = Object.entries(doc.deck_files || {})
            .filter(([, f]) => f.deck_id === id)
            .sort(([, a], [, b]) => b.created_at.localeCompare(a.created_at))
            .map(([fid, f]) => serializeDeckFileSummary(doc, fid, f));
          return {
            entityType,
            revision: ws.revision,
            deck: {
              ...serializeDeck(doc, id, deck, nowMs, tzOffsetMinutes),
              folderPath: deck.folder_id
                ? folderPath(folders, deck.folder_id).map((p) => ({ id: p.id, name: p.name }))
                : [],
              notes: notesForDeck(doc, id),
              files,
              ...(cards ? { cards } : {}),
            },
          };
        }

        if (entityType === "deck_file") {
          const file = doc.deck_files?.[id];
          if (!file) throw new Error(`No existe el archivo de mazo ${id}.`);
          const includeBase64 = args.includeBase64 === true;
          const maxChars = asLimit(args.maxChars, 60000, 200000);
          const rawText = typeof file.text_content === "string" ? file.text_content : null;
          const truncated = Boolean(rawText && rawText.length > maxChars);
          return {
            entityType,
            revision: ws.revision,
            deckFile: {
              ...serializeDeckFileSummary(doc, id, file),
              ...(file.kind === "text"
                ? { textContent: rawText ? rawText.slice(0, maxChars) : "", truncated }
                : {
                    hasBase64: Boolean(file.base64_content),
                    ...(includeBase64 ? { base64Content: file.base64_content || "" } : {}),
                  }),
            },
          };
        }

        if (entityType === "card") {
          const card = doc.cards[id];
          if (!card) throw new Error(`No existe la tarjeta ${id}.`);
          const reviewLimit = asLimit(args.reviewLimit, 20, 100);
          const recentReviews = Object.entries(doc.review_logs)
            .filter(([, log]) => log.card_id === id)
            .sort(([, a], [, b]) => Date.parse(b.reviewed_at) - Date.parse(a.reviewed_at))
            .slice(0, reviewLimit)
            .map(([logId, log]) => ({
              id: logId,
              rating: log.rating,
              mode: log.mode,
              reviewedAt: log.reviewed_at,
            }));
          return {
            entityType,
            revision: ws.revision,
            card: {
              ...serializeCard(doc, id, card),
              recentReviews,
            },
          };
        }

        if (entityType === "note") {
          const note = doc.notes[id];
          if (!note) throw new Error(`No existe la nota ${id}.`);
          const links = summarizeNoteLinks(doc, id);
          return {
            entityType,
            revision: ws.revision,
            note: {
              ...serializeNoteSummary(doc, id, note),
              body: note.body,
              decks: links.decks.map((d) => ({ id: d.id, name: d.name })),
              folders: links.folders.map((f) => ({ id: f.id, name: f.name })),
              tags: links.tags,
            },
          };
        }

        if (entityType === "gym_chat") {
          const chat = doc.gym_chats[id];
          if (!chat) throw new Error(`No existe el chat ${id}.`);
          const messages = Object.entries(doc.gym_messages)
            .filter(([, msg]) => msg.chat_id === id)
            .sort(([, a], [, b]) => Date.parse(a.created_at) - Date.parse(b.created_at))
            .map(([msgId, msg]) => ({
              id: msgId,
              role: msg.role,
              text: msg.text,
              createdAt: msg.created_at,
            }));
          return {
            entityType,
            revision: ws.revision,
            chat: {
              id,
              title: chat.title,
              originCardId: chat.origin_card_id,
              createdAt: chat.created_at,
              updatedAt: chat.updated_at,
              messages,
            },
          };
        }

        throw new Error(`entityType no soportado: ${entityType}.`);
      },
    },

    {
      name: "activecard_get_review_history",
      description:
        "Consulta logs históricos de repaso filtrados por mazo, tarjeta o rango de fechas, con puntaje de recuerdo.",
      annotations: {
        title: "Historial de repasos",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        type: "object",
        properties: {
          deckId: { type: "string" },
          cardId: { type: "string" },
          fromDate: { type: "string" },
          toDate: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const ws = await store.readWorkspace();
        const doc = ws.document;
        const deckId = asOptionalString(args.deckId)?.trim();
        const cardId = asOptionalString(args.cardId)?.trim();
        const fromMs = args.fromDate ? Date.parse(String(args.fromDate)) : null;
        const toMs = args.toDate ? Date.parse(String(args.toDate)) : null;
        if (fromMs !== null && !Number.isFinite(fromMs)) throw new Error("fromDate inválida.");
        if (toMs !== null && !Number.isFinite(toMs)) throw new Error("toDate inválida.");
        const limit = asLimit(args.limit, 50, 500);

        const filtered = Object.entries(doc.review_logs)
          .filter(([, log]) => {
            if (cardId && log.card_id !== cardId) return false;
            if (deckId && doc.cards[log.card_id]?.deck_id !== deckId) return false;
            const ts = Date.parse(log.reviewed_at);
            if (!Number.isFinite(ts)) return false;
            if (fromMs !== null && ts < fromMs) return false;
            if (toMs !== null && ts > toMs) return false;
            return true;
          })
          .sort(([, a], [, b]) => Date.parse(b.reviewed_at) - Date.parse(a.reviewed_at));

        let good = 0;
        let hard = 0;
        let again = 0;
        for (const [, log] of filtered) {
          if (log.rating === "good") good += 1;
          else if (log.rating === "hard") hard += 1;
          else if (log.rating === "again") again += 1;
        }

        return {
          revision: ws.revision,
          totalMatched: filtered.length,
          breakdown: { good, hard, again },
          recallScore: computeRecallScore(filtered.map(([, log]) => log)),
          entries: filtered.slice(0, limit).map(([id, log]) => {
            const card = doc.cards[log.card_id];
            return {
              id,
              cardId: log.card_id,
              deckId: card?.deck_id || null,
              deckName: card ? doc.decks[card.deck_id]?.name || "" : "",
              frontPlain: card ? toPlainText(card.front).slice(0, 100) : "",
              rating: log.rating,
              mode: log.mode,
              reviewedAt: log.reviewed_at,
            };
          }),
        };
      },
    },

    {
      name: "activecard_apply_action",
      description:
        "Aplica una acción atómica validada sobre carpetas, mazos, archivos de mazos, tarjetas, notas o límites diarios (sin registrar repasos FSRS). Para operaciones frecuentes usá preferentemente `activecard_create_card`, `activecard_update_card`, `activecard_upsert_note` o `activecard_update_deck_state`. Acepta alias comunes en inglés/español y devuelve undoToken si modifica la nube. Confirmar explícitamente con el usuario antes de borrar (`delete_folder`, `delete_deck`, `delete_card`, `delete_note`, `delete_deck_file`) o sobrescribir contenido extenso, especialmente por voz. Frente (`front`), dorso (`back`) y notas (`body`) admiten LaTeX ($...$ inline y $$...$$ en bloque, ej. \\frac, \\boxed, \\cancel, \\underbrace, \\angl; nunca envolver dinero como $100), marcas inline (**negrita**, *cursiva*, __subrayado__, ==resaltado==, ~~tachado~~, `código`, [[color:texto]], [texto](url)) O una lista de bloques JSON ricos.",
      annotations: { ...WRITE_ANNOTATIONS, title: "Aplicar acción en ActiveCard" },
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "object",
            required: ["type"],
            properties: {
              type: {
                type: "string",
                enum: [...ACTION_TYPES],
                description: "Tipo exacto de acción a ejecutar.",
              },
            },
            description:
              "Objeto con `type` y campos según acción (admite `refId` y referencias `$ref:<refId>` en lotes). Esquemas exactos por acción: " +
              "`create_folder`: {type, name, parentId?, refId?}; " +
              "`rename_folder`: {type, folderId, name}; " +
              "`move_folder`: {type, folderId, parentId}; " +
              "`delete_folder`: {type, folderId, confirmName, deleteDeckIds?}; " +
              "`create_deck`: {type, name, folderId?, priority?, icon?, tagNames?, refId?}; " +
              "`update_deck`: {type, deckId, name?, folderId?, priority?, paused?, icon?, tagNames?}; " +
              "`delete_deck`: {type, deckId, confirmName}; " +
              "`attach_deck_file`: {type, deckId, name, kind:'text'|'file', mimeType?, textContent?, base64Content?}; " +
              "`delete_deck_file`: {type, fileId, confirmDelete:true}; " +
              "`create_card`: {type, deckId, front, back, source?:'manual'|'ai'|'hybrid', starred?, suspended?, position?}; " +
              "`update_card`: {type, cardId, deckId?, front?, back?, starred?, suspended?, position?}; " +
              "`delete_card`: {type, cardId, confirmDelete:true}; " +
              "`create_note`: {type, title?, description?, body?, icon?, pinned?, deckIds?, folderIds?, tagNames?}; " +
              "`update_note`: {type, noteId, title?, description?, body?, icon?, pinned?, deckIds?, folderIds?, tagNames?}; " +
              "`delete_note`: {type, noteId, confirmDelete:true}; " +
              "`update_daily_limits`: {type, maxReviews?, maxNew?}. " +
              "Formato rico en `front`, `back` y `body`: string (con LaTeX $...$/$$...$$, `código`, ```lang, **negrita**, *cursiva*, __subrayado__, ==resaltado==, ~~tachado~~, [[rojo|naranja|amarillo|verde|azul|violeta:texto]], [texto](url)) " +
              "o array de bloques JSON: `{type:'paragraph'|'heading'(level:1|2|3)|'quote', text|spans, align?}`, `{type:'separator'}`, `{type:'math', latex}`, `{type:'code', language?, code}`, `{type:'callout', tone?:'azul'|'verde'|'rojo'|'amarillo'|'violeta', icon?, text|blocks}`, `{type:'link', url, title?, description?, variant?:'bookmark'|'card'}`, `{type:'bullets'|'numbered', start?, items}`, `{type:'toggle', title, blocks}`, `{type:'table', hasHeader?, rows}`. Cada `span` admite `{text, bold?, italic?, underline?, strike?, highlight?, code?, color?, link?:{href, display?:'inline'|'mention'}}`.",
            additionalProperties: true,
          },
          dryRun: { type: "boolean", default: false },
        },
        required: ["action"],
        additionalProperties: false,
      },
      handler: async (args) => {
        const dryRun = Boolean(args.dryRun);
        const rawAction = args.action;
        const actionType = isRecord(rawAction) && typeof rawAction.type === "string" ? rawAction.type : "accion";
        return await store.mutateWorkspace(
          ({ document, nowMs, nowIso }) => {
            const refMap = new Map<string, string>();
            const result = executeSingleAction(document, rawAction, { nowMs, nowIso, refMap });
            return {
              nextDocument: document,
              result,
              undoSummary: `${actionType}`,
            };
          },
          { dryRun, undoSummary: actionType }
        );
      },
    },

    {
      name: "activecard_batch_actions",
      description:
        "Ejecuta hasta 50 acciones en un único commit atómico (todo o nada). Permite encadenar `refId` mediante `$ref:<refId>` y acepta alias comunes en inglés/español. Confirmar explícitamente con el usuario antes de incluir borrados (`delete_*`) o reescrituras amplias, especialmente por voz. Admite LaTeX ($...$ y $$...$$, sin envolver precios como $100), `código`, bloques `code`/`callout`/`math`/`link`/`toggle`/`table` y marcas inline en `front`, `back` y `note.body` (ver `activecard_apply_action`).",
      annotations: { ...WRITE_ANNOTATIONS, title: "Aplicar lote de acciones" },
      inputSchema: {
        type: "object",
        properties: {
          actions: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: {
              type: "object",
              required: ["type"],
              properties: {
                type: {
                  type: "string",
                  enum: [...ACTION_TYPES],
                  description: "Tipo de acción a ejecutar.",
                },
              },
              description:
                "Acción válida con `type` y sus campos (mismo contrato de esquemas, LaTeX `$...$`/`$$...$$`, marcas inline y bloques JSON ricos de `activecard_apply_action`).",
              additionalProperties: true,
            },
          },
          dryRun: { type: "boolean", default: false },
        },
        required: ["actions"],
        additionalProperties: false,
      },
      handler: async (args) => {
        if (!Array.isArray(args.actions) || args.actions.length === 0 || args.actions.length > 50) {
          throw new Error("actions debe contener entre 1 y 50 operaciones.");
        }
        const dryRun = Boolean(args.dryRun);
        const actions = args.actions;
        return await store.mutateWorkspace(
          ({ document, nowMs, nowIso }) => {
            const refMap = new Map<string, string>();
            const applied = actions.map((action) =>
              executeSingleAction(document, action, { nowMs, nowIso, refMap })
            );
            return {
              nextDocument: document,
              result: {
                count: applied.length,
                refs: Object.fromEntries(refMap.entries()),
                actions: applied,
              },
              undoSummary: `lote (${applied.length} acciones)`,
            };
          },
          { dryRun, undoSummary: `lote (${actions.length} acciones)` }
        );
      },
    },

    {
      name: "activecard_undo_action",
      description:
        "Deshace la última mutación identificada por undoToken si la nube no avanzó desde otro dispositivo.",
      annotations: { ...WRITE_ANNOTATIONS, title: "Deshacer mutación" },
      inputSchema: {
        type: "object",
        properties: {
          undoToken: { type: "string" },
        },
        required: ["undoToken"],
        additionalProperties: false,
      },
      handler: async (args) => {
        const token = asOptionalString(args.undoToken)?.trim();
        if (!token) throw new Error("undoToken es obligatorio.");
        return await store.undoAction(token);
      },
    },

    {
      name: "activecard_create_card",
      description:
        "Crea una tarjeta nueva en un mazo con parámetros tipados. Devuelve undoToken. Frente (`front`) y dorso (`back`) admiten string (LaTeX $...$/$$...$$, marcas inline) o array de bloques JSON ricos.",
      annotations: { ...WRITE_ANNOTATIONS, title: "Crear tarjeta ActiveCard" },
      inputSchema: {
        type: "object",
        required: ["deckId", "front", "back"],
        properties: {
          deckId: { type: "string", description: "ID del mazo destino." },
          front: {
            description: "Frente de la tarjeta: string (LaTeX/marcas inline) o array de bloques JSON ricos.",
          },
          back: {
            description: "Dorso de la tarjeta: string (LaTeX/marcas inline) o array de bloques JSON ricos.",
          },
          source: { type: "string", enum: ["manual", "ai", "hybrid"], default: "manual" },
          starred: { type: "boolean", default: false },
          suspended: { type: "boolean", default: false },
          position: { type: ["integer", "null"], minimum: 0 },
          dryRun: { type: "boolean", default: false },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const dryRun = Boolean(args.dryRun);
        const action: Record<string, unknown> = {
          type: "create_card",
          deckId: args.deckId,
          front: args.front,
          back: args.back,
          ...(args.source !== undefined ? { source: args.source } : {}),
          ...(args.starred !== undefined ? { starred: args.starred } : {}),
          ...(args.suspended !== undefined ? { suspended: args.suspended } : {}),
          ...(Object.prototype.hasOwnProperty.call(args, "position") ? { position: args.position } : {}),
        };
        return await store.mutateWorkspace(
          ({ document, nowMs, nowIso }) => {
            const refMap = new Map<string, string>();
            const result = executeSingleAction(document, action, { nowMs, nowIso, refMap });
            return { nextDocument: document, result, undoSummary: "create_card" };
          },
          { dryRun, undoSummary: "create_card" }
        );
      },
    },

    {
      name: "activecard_update_card",
      description:
        "Edita, mueve de mazo, marca con estrella o suspende/reactiva una tarjeta existente sin tocar su programación FSRS. Devuelve undoToken.",
      annotations: { ...STATE_WRITE_ANNOTATIONS, title: "Editar o mover tarjeta ActiveCard" },
      inputSchema: {
        type: "object",
        required: ["cardId"],
        properties: {
          cardId: { type: "string", description: "ID de la tarjeta." },
          deckId: { type: "string", description: "Nuevo mazo destino (opcional)." },
          front: { description: "Nuevo frente (string o bloques JSON ricos)." },
          back: { description: "Nuevo dorso (string o bloques JSON ricos)." },
          starred: { type: "boolean", description: "Destacar o quitar estrella." },
          suspended: { type: "boolean", description: "true para suspender de repaso; false para reactivar." },
          position: { type: ["integer", "null"], minimum: 0 },
          dryRun: { type: "boolean", default: false },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const hasChangeField = ["deckId", "front", "back", "starred", "suspended", "position"].some((k) =>
          Object.prototype.hasOwnProperty.call(args, k) && args[k] !== undefined
        );
        if (!hasChangeField) {
          throw new Error(
            "activecard_update_card requiere al menos un campo a modificar (deckId, front, back, starred, suspended o position)."
          );
        }
        const dryRun = Boolean(args.dryRun);
        const action: Record<string, unknown> = {
          type: "update_card",
          cardId: args.cardId,
          ...(args.deckId !== undefined ? { deckId: args.deckId } : {}),
          ...(args.front !== undefined ? { front: args.front } : {}),
          ...(args.back !== undefined ? { back: args.back } : {}),
          ...(args.starred !== undefined ? { starred: args.starred } : {}),
          ...(args.suspended !== undefined ? { suspended: args.suspended } : {}),
          ...(Object.prototype.hasOwnProperty.call(args, "position") ? { position: args.position } : {}),
        };
        return await store.mutateWorkspace(
          ({ document, nowMs, nowIso }) => {
            const refMap = new Map<string, string>();
            const result = executeSingleAction(document, action, { nowMs, nowIso, refMap });
            return { nextDocument: document, result, undoSummary: "update_card" };
          },
          { dryRun, undoSummary: "update_card" }
        );
      },
    },

    {
      name: "activecard_upsert_note",
      description:
        "Crea una nota nueva (si no se envía `noteId`) o actualiza una nota existente (si se pasa `noteId`), permitiendo editar cuerpo rico y vínculos con mazos, carpetas y etiquetas. Devuelve undoToken.",
      annotations: { ...WRITE_ANNOTATIONS, title: "Crear o actualizar nota ActiveCard" },
      inputSchema: {
        type: "object",
        properties: {
          noteId: { type: "string", description: "Si se indica, actualiza esa nota; si se omite, crea una nueva." },
          title: { type: "string" },
          description: { type: "string" },
          body: { description: "Cuerpo de la nota: string (LaTeX/marcas inline) o array de bloques JSON ricos." },
          icon: { type: ["string", "null"] },
          pinned: { type: "boolean" },
          deckIds: { type: "array", items: { type: "string" } },
          folderIds: { type: "array", items: { type: "string" } },
          tagNames: { type: "array", items: { type: "string" } },
          dryRun: { type: "boolean", default: false },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const noteId = asOptionalString(args.noteId)?.trim();
        const isUpdate = Boolean(noteId);
        const type = isUpdate ? "update_note" : "create_note";
        const dryRun = Boolean(args.dryRun);
        const action: Record<string, unknown> = {
          type,
          ...(isUpdate ? { noteId } : {}),
          ...(args.title !== undefined ? { title: args.title } : {}),
          ...(args.description !== undefined ? { description: args.description } : {}),
          ...(args.body !== undefined ? { body: args.body } : {}),
          ...(Object.prototype.hasOwnProperty.call(args, "icon") ? { icon: args.icon } : {}),
          ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
          ...(args.deckIds !== undefined ? { deckIds: args.deckIds } : {}),
          ...(args.folderIds !== undefined ? { folderIds: args.folderIds } : {}),
          ...(args.tagNames !== undefined ? { tagNames: args.tagNames } : {}),
        };
        return await store.mutateWorkspace(
          ({ document, nowMs, nowIso }) => {
            const refMap = new Map<string, string>();
            const result = executeSingleAction(document, action, { nowMs, nowIso, refMap });
            return { nextDocument: document, result, undoSummary: type };
          },
          { dryRun, undoSummary: type }
        );
      },
    },

    {
      name: "activecard_update_deck_state",
      description:
        "Actualiza la configuración o estado de un mazo: pausar o reanudar (`paused`), ajustar `priority` (0–100), renombrar, mover de carpeta (`folderId`, null para raíz) o actualizar `tagNames`/`icon`. Devuelve undoToken.",
      annotations: { ...STATE_WRITE_ANNOTATIONS, title: "Actualizar estado de mazo ActiveCard" },
      inputSchema: {
        type: "object",
        required: ["deckId"],
        properties: {
          deckId: { type: "string", description: "ID del mazo." },
          name: { type: "string" },
          folderId: { type: ["string", "null"], description: "ID de carpeta destino o null para dejarlo suelto en raíz." },
          priority: { type: "integer", minimum: 0, maximum: 100 },
          paused: { type: "boolean", description: "true pausa el mazo (priority=0); false lo reanuda (priority=100 si no pasaste priority)." },
          icon: { type: ["string", "null"] },
          tagNames: { type: "array", items: { type: "string" } },
          dryRun: { type: "boolean", default: false },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const hasChangeField = ["name", "folderId", "priority", "paused", "icon", "tagNames"].some((k) =>
          Object.prototype.hasOwnProperty.call(args, k) && args[k] !== undefined
        );
        if (!hasChangeField) {
          throw new Error(
            "activecard_update_deck_state requiere al menos un campo a modificar (name, folderId, priority, paused, icon o tagNames)."
          );
        }
        const dryRun = Boolean(args.dryRun);
        const action: Record<string, unknown> = {
          type: "update_deck",
          deckId: args.deckId,
          ...(args.name !== undefined ? { name: args.name } : {}),
          ...(Object.prototype.hasOwnProperty.call(args, "folderId") ? { folderId: args.folderId } : {}),
          ...(args.priority !== undefined ? { priority: args.priority } : {}),
          ...(args.paused !== undefined ? { paused: args.paused } : {}),
          ...(Object.prototype.hasOwnProperty.call(args, "icon") ? { icon: args.icon } : {}),
          ...(args.tagNames !== undefined ? { tagNames: args.tagNames } : {}),
        };
        return await store.mutateWorkspace(
          ({ document, nowMs, nowIso }) => {
            const refMap = new Map<string, string>();
            const result = executeSingleAction(document, action, { nowMs, nowIso, refMap });
            return { nextDocument: document, result, undoSummary: "update_deck" };
          },
          { dryRun, undoSummary: "update_deck" }
        );
      },
    },
  ];
}
