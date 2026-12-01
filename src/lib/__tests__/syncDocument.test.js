import { newCardState } from "../scheduler";
import { documentFromBackup, emptyDocument, mergeDocuments, validateDocument } from "../syncDocument";

const now = "2026-10-07T15:00:00.000Z";
const clone = (value) => JSON.parse(JSON.stringify(value));
function document() {
  const doc = emptyDocument();
  doc.folders.folder = { name: "Facultad", created_at: now, parent_id: null };
  doc.decks.deck = { name: "Personas", created_at: now, priority: 100, icon: null, folder_id: "folder" };
  doc.cards.card = { deck_id: "deck", front: "Pregunta", back: "Respuesta", source: "manual", origin_card_id: null, created_at: now, ...newCardState(new Date(now)), starred: 0, suspended: 0, position: 1 };
  return doc;
}
test("rechaza tablas, columnas, relaciones y números fuera del contrato", () => {
  const doc = document();
  expect(validateDocument(doc)).toBe(doc);
  expect(() => validateDocument({ ...doc, settings: { openAIKey: "secreto" } })).toThrow();
  const column = clone(doc); column.cards.card.secret = "secreto";
  expect(() => validateDocument(column)).toThrow();
  const orphan = clone(doc); orphan.cards.card.deck_id = "inexistente";
  expect(() => validateDocument(orphan)).toThrow();
  const number = clone(doc); number.cards.card.reps = Infinity;
  expect(() => validateDocument(number)).toThrow();
});
test("los límites diarios se combinan sin incluir claves ni configuración local", () => {
  const base = document();
  base.study_preferences.dailyLimits = { max_reviews: 40, max_new: 15 };
  const local = clone(base); const remote = clone(base);
  local.study_preferences.dailyLimits = { max_reviews: 100, max_new: 50 };
  remote.cards.card.back = "Edición del Gimnasio";
  const merged = mergeDocuments(base, local, remote);
  expect(merged.conflicts).toEqual([]);
  expect(merged.document.study_preferences).toEqual(local.study_preferences);
  expect(merged.document.cards.card.back).toBe("Edición del Gimnasio");
  remote.study_preferences.dailyLimits.max_new = 20;
  expect(mergeDocuments(base, local, remote).conflicts).toEqual([JSON.stringify(["study_preferences", "dailyLimits"])]);
  const invalid = clone(local); invalid.study_preferences.dailyLimits.max_new = 51;
  expect(() => validateDocument(invalid)).toThrow();
  invalid.study_preferences = { openAIKey: { max_reviews: 40, max_new: 15 } };
  expect(() => validateDocument(invalid)).toThrow();
});
test("los checkpoints anteriores incorporan límites sin modificar los documentos originales", () => {
  const legacy = document(); delete legacy.study_preferences;
  const local = document(); local.study_preferences.dailyLimits = { max_reviews: 100, max_new: 50 };
  const merged = mergeDocuments(legacy, local, legacy);
  expect(merged.document.study_preferences).toEqual(local.study_preferences);
  expect(legacy.study_preferences).toBeUndefined();
});
test("combina ediciones de entidades distintas y conserva eliminaciones", () => {
  const base = document(); const local = clone(base); const remote = clone(base);
  local.decks.deck.name = "Nombre PC"; remote.cards.card.front = "Pregunta Android";
  const merged = mergeDocuments(base, local, remote);
  expect(merged.conflicts).toEqual([]);
  expect(merged.document.decks.deck.name).toBe("Nombre PC");
  expect(merged.document.cards.card.front).toBe("Pregunta Android");
  delete local.cards.card;
  const unchanged = mergeDocuments(base, local, base);
  expect(unchanged.document.cards).toEqual({});
});
test("dos repasos concurrentes mantienen programación e historial juntos y señalan recuperación", () => {
  const base = document(); const local = clone(base); const remote = clone(base);
  local.cards.card.reps = 1; remote.cards.card.reps = 2;
  local.review_logs.pc = { card_id: "card", rating: "again", mode: "daily", reviewed_at: now };
  remote.review_logs.android = { card_id: "card", rating: "good", mode: "daily", reviewed_at: now };
  const merged = mergeDocuments(base, local, remote);
  expect(merged.conflicts).toHaveLength(1);
  expect(merged.document.cards.card.reps).toBe(2);
  expect(merged.document.review_logs).toEqual(remote.review_logs);
  expect(local.review_logs.pc.rating).toBe("again");
});
test("el borrado concurrente de un mazo archiva los hijos editados", () => {
  const base = document(); const local = clone(base); const remote = clone(base);
  local.cards.card.front = "Texto que conservar en recuperación";
  delete remote.decks.deck; delete remote.cards.card;
  const merged = mergeDocuments(base, local, remote);
  expect(merged.conflicts.length).toBeGreaterThan(0);
  expect(merged.document.cards).toEqual({});
});
test("una conversación se conserva con sus mensajes sin combinar respuestas incompatibles", () => {
  const base = document();
  base.gym_chats.chat = { title: "Conversación", origin_card_id: "card", draft_text: "", created_at: now, updated_at: now };
  const local = clone(base); const remote = clone(base);
  local.gym_messages.pc = { chat_id: "chat", role: "user", text: "PC", metadata: null, created_at: now };
  remote.gym_messages.android = { chat_id: "chat", role: "user", text: "Android", metadata: null, created_at: now };
  const merged = mergeDocuments(base, local, remote);
  expect(merged.conflicts).toHaveLength(1);
  expect(merged.document.gym_messages).toEqual(remote.gym_messages);
});
test("un respaldo común conserva identidad aunque los IDs locales cambien", () => {
  const base = document();
  const backup = { folders: [{ id: 70, sync_id: "folder", ...base.folders.folder }], decks: [{ id: 80, sync_id: "deck", ...base.decks.deck, folder_id: 70 }], cards: [{ id: 90, sync_id: "card", ...base.cards.card, deck_id: 80 }], tags: [], deck_tags: [], review_logs: [], connections: [], gym_chats: [], gym_messages: [] };
  expect(documentFromBackup(backup)).toEqual(base);
});

test("notas y sus vínculos con carpetas, mazos y etiquetas se combinan y limpian si cae un destino", () => {
  const base = document();
  base.tags["tag:examen"] = { name: "examen" };
  base.notes.note1 = { title: "Resumen", description: "Mapa previo", body: "**Clave**", excerpt: "Clave", icon: null, pinned: 1, created_at: now, updated_at: now };
  base.note_folders.push(["note1", "folder"]);
  base.note_decks.push(["note1", "deck"]);
  base.note_tags.push(["note1", "tag:examen"]);

  const legacy = clone(base);
  delete legacy.notes; delete legacy.note_decks; delete legacy.note_folders; delete legacy.note_tags;
  expect(validateDocument(legacy).notes).toEqual({});

  const withoutDescription = clone(base);
  delete withoutDescription.notes.note1.description;
  expect(validateDocument(withoutDescription)).toBe(withoutDescription);

  const local = clone(base);
  local.notes.note2 = { title: "Nueva local", description: "", body: "Texto", excerpt: "Texto", icon: null, pinned: 0, created_at: now, updated_at: now };
  local.note_folders.push(["note2", "folder"]);
  local.note_decks.push(["note2", "deck"]);

  const remote = clone(base);
  delete remote.decks.deck;
  delete remote.cards.card;
  remote.note_decks = [];

  const merged = mergeDocuments(base, local, remote);
  expect(Object.keys(merged.document.notes).sort()).toEqual(["note1", "note2"]);
  expect(merged.document.note_decks).toEqual([]);
  expect(merged.document.note_folders).toEqual([["note1", "folder"], ["note2", "folder"]]);
  expect(merged.document.note_tags).toEqual([["note1", "tag:examen"]]);
});

test("deck_files se validan, normalizan desde documentos viejos, se combinan y se limpian al borrar su mazo", () => {
  const base = document();
  base.deck_files.f1 = {
    deck_id: "deck",
    name: "guia.md",
    mime_type: "text/markdown",
    kind: "text",
    size_bytes: 12,
    text_content: "Ideas clave",
    base64_content: null,
    created_at: now,
  };
  expect(validateDocument(base)).toBe(base);

  const legacy = clone(base);
  delete legacy.deck_files;
  expect(validateDocument(legacy).deck_files).toEqual({});

  const invalid = clone(base);
  invalid.deck_files.f1.base64_content = null;
  invalid.deck_files.f1.text_content = "";
  expect(() => validateDocument(invalid)).toThrow();

  const local = clone(base);
  local.deck_files.f2 = {
    deck_id: "deck",
    name: "esquema.pdf",
    mime_type: "application/pdf",
    kind: "file",
    size_bytes: 3,
    text_content: null,
    base64_content: "UERG",
    created_at: now,
  };
  const remote = clone(base);
  const combined = mergeDocuments(base, local, remote);
  expect(Object.keys(combined.document.deck_files).sort()).toEqual(["f1", "f2"]);

  const removedDeckRemote = clone(base);
  delete removedDeckRemote.decks.deck;
  delete removedDeckRemote.cards.card;
  delete removedDeckRemote.deck_files.f1;
  const cleaned = mergeDocuments(base, local, removedDeckRemote);
  expect(cleaned.document.deck_files).toEqual({});
});
