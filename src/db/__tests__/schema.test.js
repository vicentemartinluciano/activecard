import { MIGRATIONS, migrate } from "../schema";

// Doble mínimo de una conexión expo-sqlite async: registra qué se ejecuta
// y simula PRAGMA user_version.
function fakeDb(initialVersion = 0) {
  let version = initialVersion;
  const executed = [];
  return {
    executed,
    get version() {
      return version;
    },
    async getFirstAsync(sql) {
      if (sql.includes("user_version")) return { user_version: version };
      return null;
    },
    async execAsync(sql) {
      executed.push(sql);
      const m = sql.match(/PRAGMA user_version = (\d+)/);
      if (m) version = Number(m[1]);
      if (sql.includes("FALLAR")) throw new Error("sql inválido");
    },
  };
}

describe("migraciones de esquema", () => {
  test("aplica todas las migraciones desde cero y fija la versión final", async () => {
    const db = fakeDb(0);
    await migrate(db);
    expect(db.version).toBe(MIGRATIONS.length);
    for (const sql of MIGRATIONS) {
      expect(db.executed).toContain(sql);
    }
  });

  test("es idempotente: en una DB al día no ejecuta nada", async () => {
    const db = fakeDb(MIGRATIONS.length);
    await migrate(db);
    expect(db.executed.filter((s) => s.includes("CREATE TABLE"))).toHaveLength(0);
  });

  test("cada migración corre dentro de una transacción", async () => {
    const db = fakeDb(0);
    await migrate(db);
    const begins = db.executed.filter((s) => s === "BEGIN").length;
    const commits = db.executed.filter((s) => s === "COMMIT").length;
    expect(begins).toBe(MIGRATIONS.length);
    expect(commits).toBe(MIGRATIONS.length);
  });

  test("si una migración falla hace ROLLBACK y no avanza la versión", async () => {
    const db = fakeDb(0);
    const original = MIGRATIONS[0];
    MIGRATIONS[0] = "FALLAR";
    try {
      await expect(migrate(db)).rejects.toThrow();
      expect(db.executed).toContain("ROLLBACK");
      expect(db.version).toBe(0);
    } finally {
      MIGRATIONS[0] = original;
    }
  });

  test("la migración v3 crea folders y agrega folder_id a decks", () => {
    expect(MIGRATIONS[2]).toContain("CREATE TABLE IF NOT EXISTS folders");
    expect(MIGRATIONS[2]).toContain("ALTER TABLE decks ADD COLUMN folder_id");
    expect(MIGRATIONS[2]).toContain("CREATE INDEX IF NOT EXISTS idx_decks_folder");
  });

  test("la migración v4 agrega starred y position a cards", () => {
    expect(MIGRATIONS[3]).toContain("ALTER TABLE cards ADD COLUMN starred INTEGER NOT NULL DEFAULT 0");
    expect(MIGRATIONS[3]).toContain("ALTER TABLE cards ADD COLUMN position INTEGER");
    expect(MIGRATIONS[3]).toContain("UPDATE cards SET position = id");
    expect(MIGRATIONS[3]).toContain("CREATE INDEX IF NOT EXISTS idx_cards_deck_pos");
  });

  test("la migración v5 agrega suspended con default compatible con respaldos viejos", () => {
    expect(MIGRATIONS[4]).toContain(
      "ALTER TABLE cards ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0"
    );
  });

  test("la migración v6 agrega únicamente los tres índices de rendimiento", () => {
    expect(MIGRATIONS[5]).toContain("ON review_logs(reviewed_at)");
    expect(MIGRATIONS[5]).toContain(
      "ON review_logs(card_id, reviewed_at DESC, id DESC)"
    );
    expect(MIGRATIONS[5]).toContain("ON connections(hybrid_card_id)");
    expect(MIGRATIONS[5]).not.toContain("ALTER TABLE");
  });

  test("la migración v7 agrega charlas y mensajes persistentes", () => {
    expect(MIGRATIONS).toHaveLength(13);
    expect(MIGRATIONS[6]).toContain("CREATE TABLE IF NOT EXISTS gym_chats");
    expect(MIGRATIONS[6]).toContain("CREATE TABLE IF NOT EXISTS gym_messages");
    expect(MIGRATIONS[6]).toContain("REFERENCES gym_chats(id) ON DELETE CASCADE");
  });

  test("la migración v11 agrega notas y vínculos con mazos, carpetas y etiquetas", () => {
    expect(MIGRATIONS[10]).toContain("CREATE TABLE IF NOT EXISTS notes");
    expect(MIGRATIONS[10]).toContain("CREATE TABLE IF NOT EXISTS note_decks");
    expect(MIGRATIONS[10]).toContain("CREATE TABLE IF NOT EXISTS note_folders");
    expect(MIGRATIONS[10]).toContain("CREATE TABLE IF NOT EXISTS note_tags");
  });

  test("la migración v12 agrega descripción opcional a notas", () => {
    expect(MIGRATIONS[11]).toContain("ALTER TABLE notes ADD COLUMN description TEXT NOT NULL DEFAULT ''");
  });

  test("la migración v13 agrega archivos adjuntos por mazo con identidad de sync", () => {
    expect(MIGRATIONS[12]).toContain("CREATE TABLE IF NOT EXISTS deck_files");
    expect(MIGRATIONS[12]).toContain("REFERENCES decks(id) ON DELETE CASCADE");
    expect(MIGRATIONS[12]).toContain("deck_files_sync_identity");
  });

  test("el esquema inicial define todas las tablas del plan", () => {
    for (const table of [
      "decks",
      "tags",
      "deck_tags",
      "cards",
      "review_logs",
      "connections",
      "priorities",
      "settings",
    ]) {
      expect(MIGRATIONS[0]).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });
});
