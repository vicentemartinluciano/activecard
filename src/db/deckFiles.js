// Repositorio de archivos adjuntos por mazo (fuentes de contexto para Gimnasio y MCP).

import { getDb } from "./client";
import { withDbTransaction } from "./transactions";

export const MAX_DECK_FILES = 6;
export const MAX_DECK_FILE_BYTES = 10 * 1024 * 1024;

export async function listDeckFilesMeta(deckId) {
  const db = await getDb();
  return db.getAllAsync(
    `SELECT id, deck_id, name, mime_type, kind, size_bytes, created_at, sync_id
     FROM deck_files
     WHERE deck_id = ?
     ORDER BY created_at DESC, id DESC`,
    [deckId]
  );
}

export async function listDeckFilesForDecks(deckIds = []) {
  const ids = [...new Set((deckIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return [];
  const db = await getDb();
  const placeholders = ids.map(() => "?").join(", ");
  return db.getAllAsync(
    `SELECT id, deck_id, name, mime_type, kind, size_bytes, text_content, base64_content, created_at, sync_id
     FROM deck_files
     WHERE deck_id IN (${placeholders})
     ORDER BY created_at DESC, id DESC`,
    ids
  );
}

export async function addDeckFiles(deckId, files = []) {
  if (!Array.isArray(files) || files.length === 0) return [];
  const db = await getDb();
  return withDbTransaction(db, async (tx) => {
    const deck = await tx.getFirstAsync("SELECT id FROM decks WHERE id = ?", [deckId]);
    if (!deck) throw new Error("El mazo ya no existe.");

    const countRow = await tx.getFirstAsync(
      "SELECT COUNT(*) AS count FROM deck_files WHERE deck_id = ?",
      [deckId]
    );
    const existingCount = Number(countRow?.count || 0);
    if (existingCount + files.length > MAX_DECK_FILES) {
      throw new Error(`Cada mazo admite hasta ${MAX_DECK_FILES} archivos.`);
    }

    const ids = [];
    for (const file of files) {
      const name = String(file?.name || "").trim();
      if (!name) throw new Error("El archivo debe tener un nombre válido.");
      const kind = file?.kind;
      if (kind !== "text" && kind !== "file") {
        throw new Error(`Tipo de archivo no válido para "${name}".`);
      }
      const textContent = kind === "text" ? String(file.text ?? file.text_content ?? "") : null;
      const base64Content = kind === "file" ? String(file.base64 ?? file.base64_content ?? "") : null;
      if (kind === "text" && !textContent) {
        throw new Error(`"${name}" está vacío.`);
      }
      if (kind === "file" && !base64Content) {
        throw new Error(`No se pudo leer el contenido binario de "${name}".`);
      }
      const computedSize = kind === "text"
        ? textContent.length
        : Math.round((base64Content.length * 3) / 4);
      const sizeBytes = Number.isFinite(Number(file.sizeBytes ?? file.size_bytes))
        ? Math.max(0, Math.round(Number(file.sizeBytes ?? file.size_bytes)))
        : computedSize;
      if (sizeBytes > MAX_DECK_FILE_BYTES) {
        throw new Error(`"${name}" supera el límite de ~10 MB por archivo.`);
      }

      const mimeType = String(file?.mimeType || file?.mime_type || "application/octet-stream").trim() || "application/octet-stream";
      const createdAt = new Date().toISOString();
      const res = await tx.runAsync(
        `INSERT INTO deck_files (deck_id, name, mime_type, kind, size_bytes, text_content, base64_content, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [deckId, name, mimeType, kind, sizeBytes, textContent, base64Content, createdAt]
      );
      ids.push(res.lastInsertRowId);
    }
    return ids;
  });
}

export async function deleteDeckFile(id) {
  const db = await getDb();
  await db.runAsync("DELETE FROM deck_files WHERE id = ?", [id]);
}

export function deckFileToGymSource(row) {
  if (!row) return null;
  return {
    id: row.id,
    deckId: row.deck_id,
    fromDeck: true,
    kind: row.kind,
    name: row.name,
    mimeType: row.mime_type || row.mimeType || "application/octet-stream",
    sizeBytes: row.size_bytes ?? row.sizeBytes ?? 0,
    ...(row.text_content ? { text: row.text_content } : row.text ? { text: row.text } : {}),
    ...(row.base64_content ? { base64: row.base64_content } : row.base64 ? { base64: row.base64 } : {}),
  };
}
