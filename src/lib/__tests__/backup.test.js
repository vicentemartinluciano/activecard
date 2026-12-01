import { buildBackup, listSourcesFromMessages, restoreBackup } from "../backup";

const TABLES = [
  "folders", "decks", "deck_files", "tags", "deck_tags", "cards", "review_logs", "connections",
  "gym_chats", "gym_messages", "notes", "note_decks", "note_folders", "note_tags",
];

// Doble mínimo de una conexión expo-sqlite async con tablas en memoria.
function fakeDb(initialTables = {}) {
  const tables = {};
  for (const t of TABLES) tables[t] = initialTables[t] ? [...initialTables[t]] : [];
  const log = [];

  return {
    tables,
    log,
    async getAllAsync(sql) {
      const m = /FROM (\w+)/.exec(sql);
      return tables[m[1]].map((r) => ({ ...r }));
    },
    async execAsync(sql) {
      log.push(sql);
      const del = /DELETE FROM (\w+)/.exec(sql);
      if (del) tables[del[1]] = [];
    },
    async runAsync(sql, params) {
      const m = /INSERT INTO (\w+) \(([^)]+)\)/.exec(sql);
      const table = m[1];
      const cols = m[2].split(",").map((c) => c.trim());
      const row = {};
      cols.forEach((c, i) => (row[c] = params[i]));
      tables[table].push(row);
    },
  };
}

const withoutSync = (rows) => rows.map((row) => { const result = { ...row }; delete result.sync_id; return result; });

const NOW = new Date("2026-07-11T12:00:00Z");

describe("buildBackup", () => {
  test("incluye app/version/exportedAt y todas las tablas de datos del usuario", async () => {
    const db = fakeDb({
      decks: [{ id: 1, name: "Administración", created_at: "x" }],
      cards: [{ id: 1, deck_id: 1, front: "f", back: "b" }],
    });
    const backup = await buildBackup(db, NOW);
    expect(backup.app).toBe("activecard");
    expect(backup.version).toBe(7);
    expect(backup.exportedAt).toBe(NOW.toISOString());
    expect(backup.decks).toEqual([{ id: 1, name: "Administración", created_at: "x" }]);
    expect(backup.cards).toEqual([{ id: 1, deck_id: 1, front: "f", back: "b" }]);
    for (const t of TABLES) expect(Array.isArray(backup[t])).toBe(true);
  });

  test("NO incluye la tabla settings (ahí viven las claves)", async () => {
    const db = fakeDb();
    const backup = await buildBackup(db, NOW);
    expect(backup.settings).toBeUndefined();
  });

  test("permite elegir qué archivos adjuntos entran al respaldo manual", async () => {
    const fuenteA = { kind: "text", name: "a.md", mimeType: "text/markdown", text: "Fuente A" };
    const fuenteB = { kind: "file", name: "b.pdf", mimeType: "application/pdf", base64: "UERG" };
    const db = fakeDb({
      gym_messages: [{
        id: 1,
        chat_id: 1,
        role: "user",
        text: "Dos fuentes",
        metadata: JSON.stringify({ sources: [fuenteA, fuenteB], attachments: [{ cardId: 7 }] }),
      }],
    });
    const [optionA] = listSourcesFromMessages(db.tables.gym_messages);
    const backup = await buildBackup(db, NOW, { sourceKeys: [optionA.key] });
    const metadata = JSON.parse(backup.gym_messages[0].metadata);
    expect(metadata.sources).toEqual([fuenteA]);
    expect(metadata.attachments).toEqual([{ cardId: 7 }]);
  });

  test("puede exportar el historial sin ningún archivo adjunto", async () => {
    const db = fakeDb({
      gym_messages: [{
        id: 1,
        metadata: JSON.stringify({ sources: [{ name: "a.md", text: "contenido" }] }),
      }],
    });
    const backup = await buildBackup(db, NOW, { sourceKeys: [] });
    expect(backup.gym_messages[0].metadata).toBeNull();
  });

  test("el selector agrupa la misma fuente repetida", () => {
    const source = { kind: "text", name: "ideas.md", mimeType: "text/markdown", text: "idea" };
    const rows = [
      { metadata: JSON.stringify({ sources: [source] }) },
      { metadata: JSON.stringify({ sources: [source] }) },
    ];
    expect(listSourcesFromMessages(rows)).toEqual([
      expect.objectContaining({ name: "ideas.md", occurrences: 2 }),
    ]);
  });
});

describe("restoreBackup", () => {
  const validBackup = {
    app: "activecard",
    version: 2,
    exportedAt: NOW.toISOString(),
    folders: [],
    decks: [{ id: 1, name: "Nuevo mazo", created_at: "x" }],
    tags: [],
    deck_tags: [],
    cards: [{ id: 1, deck_id: 1, front: "f", back: "b" }],
    review_logs: [],
    connections: [],
  };

  test("reemplaza los datos actuales por los del respaldo", async () => {
    const db = fakeDb({ decks: [{ id: 99, name: "Mazo viejo", created_at: "y" }] });
    const counts = await restoreBackup(db, validBackup);
    expect(withoutSync(db.tables.decks)).toEqual(validBackup.decks);
    expect(withoutSync(db.tables.cards)).toEqual(validBackup.cards);
    expect(counts).toEqual({
      folders: 0,
      decks: 1,
      deck_files: 0,
      tags: 0,
      deck_tags: 0,
      cards: 1,
      review_logs: 0,
      connections: 0,
      gym_chats: 0,
      gym_messages: 0,
      notes: 0,
      note_decks: 0,
      note_folders: 0,
      note_tags: 0,
    });
  });

  test("restaura un respaldo v6 sin deck_files y hace roundtrip v7 con archivos de mazo", async () => {
    const legacyDb = fakeDb({ deck_files: [{ id: 1, deck_id: 1, name: "viejo.md" }] });
    const v6 = {
      ...validBackup,
      version: 6,
      gym_chats: [],
      gym_messages: [],
      notes: [],
      note_decks: [],
      note_folders: [],
      note_tags: [],
    };
    const legacyCounts = await restoreBackup(legacyDb, v6);
    expect(legacyCounts.deck_files).toBe(0);
    expect(legacyDb.tables.deck_files).toEqual([]);

    const source = fakeDb({
      decks: [{ id: 1, name: "Marketing", created_at: "x" }],
      deck_files: [{
        id: 1,
        deck_id: 1,
        name: "programa.md",
        mime_type: "text/markdown",
        kind: "text",
        size_bytes: 12,
        text_content: "Unidad 1",
        base64_content: null,
        created_at: "x",
      }],
    });
    const backup = await buildBackup(source, NOW);
    const target = fakeDb();
    const roundtripCounts = await restoreBackup(target, backup);
    expect(roundtripCounts.deck_files).toBe(1);
    expect(withoutSync(target.tables.deck_files)).toEqual(source.tables.deck_files);
  });

  test("restaura un respaldo v5 sin tablas de notas", async () => {
    const db = fakeDb({ notes: [{ id: 1, title: "Vieja", body: "x" }] });
    const v5 = { ...validBackup, version: 5, gym_chats: [], gym_messages: [] };
    const counts = await restoreBackup(db, v5);
    expect(counts.notes).toBe(0);
    expect(db.tables.notes).toEqual([]);
  });

  test("restaura un respaldo v1 (sin folders) dejando folders vacío", async () => {
    const db = fakeDb({
      folders: [{ id: 7, name: "Carpeta vieja", created_at: "z" }],
    });
    const v1 = { ...validBackup, version: 1 };
    delete v1.folders;
    const counts = await restoreBackup(db, v1);
    expect(counts.folders).toBe(0);
    expect(db.tables.folders).toEqual([]);
    expect(withoutSync(db.tables.decks)).toEqual(validBackup.decks);
  });

  test("un respaldo v2 anterior a suspended sigue insertando sus tarjetas", async () => {
    const db = fakeDb();
    await restoreBackup(db, validBackup);
    expect(withoutSync(db.tables.cards)).toEqual(validBackup.cards);
    expect(db.tables.cards[0]).not.toHaveProperty("suspended");
  });

  test("roundtrip v2 con carpetas: exportar y reimportar conserva todo", async () => {
    const source = fakeDb({
      folders: [{ id: 1, name: "Facultad", created_at: "x" }],
      decks: [{ id: 1, name: "Filosofía", created_at: "x", folder_id: 1 }],
      cards: [{ id: 1, deck_id: 1, front: "f", back: "b" }],
    });
    const backup = await buildBackup(source, NOW);
    const target = fakeDb();
    const counts = await restoreBackup(target, backup);
    expect(counts.folders).toBe(1);
    expect(withoutSync(target.tables.folders)).toEqual(source.tables.folders);
    expect(withoutSync(target.tables.decks)).toEqual(source.tables.decks);
    expect(withoutSync(target.tables.cards)).toEqual(source.tables.cards);
  });

  test("rechaza folders no-array en un respaldo v2", async () => {
    const db = fakeDb();
    await expect(
      restoreBackup(db, { ...validBackup, folders: "no es un array" })
    ).rejects.toThrow(/folders/);
  });

  test("corre dentro de una transacción (BEGIN...COMMIT)", async () => {
    const db = fakeDb();
    await restoreBackup(db, validBackup);
    expect(db.log[0]).toBe("BEGIN");
    expect(db.log[db.log.length - 1]).toBe("COMMIT");
  });

  test("rechaza un archivo que no es de ActiveCard", async () => {
    const db = fakeDb();
    await expect(restoreBackup(db, { app: "otra-app", version: 1 })).rejects.toThrow(
      /no es un respaldo/
    );
  });

  test("rechaza una versión de respaldo no soportada", async () => {
    const db = fakeDb();
    await expect(
      restoreBackup(db, { ...validBackup, version: 99 })
    ).rejects.toThrow(/versión/i);
  });

  test("rechaza un archivo sin la forma esperada", async () => {
    const db = fakeDb();
    await expect(restoreBackup(db, null)).rejects.toThrow(/formato válido/);
    await expect(
      restoreBackup(db, { app: "activecard", version: 1, decks: "no es un array" })
    ).rejects.toThrow(/decks/);
  });

  test("si falla a mitad de camino, no deja los datos a medio borrar (ROLLBACK)", async () => {
    const db = fakeDb({ decks: [{ id: 5, name: "Mazo original", created_at: "z" }] });
    const broken = { ...validBackup, cards: [{ id: 1 /* faltan columnas → mismo largo igual, no falla real */ }] };
    // Forzamos un runAsync que tire error en la segunda tabla insertada.
    const original = db.runAsync.bind(db);
    let calls = 0;
    db.runAsync = async (...args) => {
      calls++;
      if (calls === 1) throw new Error("boom");
      return original(...args);
    };
    await expect(restoreBackup(db, broken)).rejects.toThrow("boom");
    expect(db.log).toContain("ROLLBACK");
    expect(db.log).not.toContain("COMMIT");
  });
});
