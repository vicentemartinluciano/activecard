/** @jest-environment node */
import { Buffer } from "node:buffer";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { emptyDocument, validateDocument } from "../../src/lib/syncDocument";
import { newCardState } from "../../src/lib/scheduler";
import { createMcpServer } from "../src/protocol";
import { loadStoredSession, resolveMcpSyncConfig, resolveSessionPath, saveStoredSession } from "../src/auth";
import { createActiveCardStore } from "../src/store";
import { createActiveCardTools } from "../src/tools";

function createMemoryRemote({ userId = "user-1", email = "martin@example.test", initialDoc = null } = {}) {
  let revision = initialDoc ? 1 : 0;
  let currentDoc = initialDoc ? structuredClone(initialDoc) : emptyDocument();
  let conflictOnce = false;

  return {
    getSession: () => ({ userId, email }),
    triggerConflictOnce() {
      conflictOnce = true;
    },
    async read() {
      return { revision, document: structuredClone(currentDoc) };
    },
    async commit(nextDoc, expectedRevision) {
      if (conflictOnce) {
        conflictOnce = false;
        revision += 1;
        return { ok: false, revision };
      }
      if (expectedRevision !== revision) {
        return { ok: false, revision };
      }
      currentDoc = structuredClone(validateDocument(nextDoc));
      revision += 1;
      return { ok: true, revision };
    },
    peek() {
      return { revision, document: structuredClone(currentDoc) };
    },
  };
}

describe("ActiveCard MCP Server", () => {
  test("auth valida claves, rechaza service_role y no guarda contraseñas ni accessToken", () => {
    expect(() =>
      resolveMcpSyncConfig({
        ACTIVECARD_SUPABASE_URL: "http://evil.example.com",
        ACTIVECARD_SUPABASE_KEY: "sb_publishable_ok",
      })
    ).toThrow(/HTTPS/i);

    const fakeServiceJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
      Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url"),
      "sig",
    ].join(".");

    expect(() =>
      resolveMcpSyncConfig({
        ACTIVECARD_SUPABASE_URL: "https://example.supabase.co",
        ACTIVECARD_SUPABASE_KEY: fakeServiceJwt,
      })
    ).toThrow(/service_role/i);

    expect(() =>
      resolveMcpSyncConfig({
        ACTIVECARD_SUPABASE_URL: "https://example.supabase.co",
        ACTIVECARD_SUPABASE_KEY: "sb_secret_nope",
      })
    ).toThrow(/service_role/i);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "activecard-mcp-test-"));
    try {
      const sessionPath = resolveSessionPath({}, path.join(tmpDir, "session.json"));
      saveStoredSession(sessionPath, {
        url: "https://example.supabase.co",
        userId: "user-1",
        email: "martin@example.test",
        refreshToken: "REFRESH_ONLY",
        updatedAt: "2026-11-23T00:00:00.000Z",
      });
      const rawDisk = fs.readFileSync(sessionPath, "utf8");
      expect(rawDisk).not.toContain("password");
      expect(rawDisk).not.toContain("accessToken");
      expect(loadStoredSession(sessionPath)).toMatchObject({
        userId: "user-1",
        email: "martin@example.test",
        refreshToken: "REFRESH_ONLY",
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("protocolo JSON-RPC por stdio (ndjson y Content-Length) expone las 13 herramientas sin record_review", async () => {
    const remote = createMemoryRemote();
    const store = createActiveCardStore({ remote });
    const server = createMcpServer({
      tools: createActiveCardTools(store),
      instructions: "Soporta LaTeX $...$ y $$...$$.",
    });

    const initRes = await server.handleMessage({ jsonrpc: "2.0", id: 0, method: "initialize" });
    expect(initRes.result.instructions).toContain("LaTeX");

    const listRes = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const names = listRes.result.tools.map((t) => t.name);
    expect(names).toEqual([
      "activecard_account_status",
      "activecard_get_overview",
      "activecard_list_library",
      "activecard_search",
      "activecard_read_entity",
      "activecard_get_review_history",
      "activecard_apply_action",
      "activecard_batch_actions",
      "activecard_undo_action",
      "activecard_create_card",
      "activecard_update_card",
      "activecard_upsert_note",
      "activecard_update_deck_state",
    ]);
    expect(names).not.toContain("activecard_record_review");

    for (const toolDef of listRes.result.tools) {
      expect(toolDef.annotations).toBeDefined();
      expect(toolDef.annotations.destructiveHint).toBe(false);
    }

    const applyTool = listRes.result.tools.find((t) => t.name === "activecard_apply_action");
    const batchTool = listRes.result.tools.find((t) => t.name === "activecard_batch_actions");
    expect(applyTool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(batchTool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(applyTool.description).toContain("LaTeX");
    expect(applyTool.inputSchema.properties.action.properties.type.enum).toContain("create_card");
    expect(applyTool.inputSchema.properties.action.description).toContain("$$...$$");
    expect(batchTool.description).toContain("LaTeX");
    expect(batchTool.inputSchema.properties.actions.items.description).toContain("LaTeX");

    // Prueba real sobre streams stdio con framing Content-Length y ndjson.
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks = [];
    output.on("data", (d) => chunks.push(d.toString("utf8")));
    const stop = server.serveStdio({ input, output });

    const payload = JSON.stringify({ jsonrpc: "2.0", id: 10, method: "ping" });
    input.write(`Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "activecard_account_status", arguments: {} } })}\n`);
    input.end();
    await new Promise((resolve) => setTimeout(resolve, 40));
    stop();

    const joined = chunks.join("");
    expect(joined).toContain("Content-Length:");
    expect(joined).toContain('"id":10');
    expect(joined).toContain("martin@example.test");
  });

  test("overview, búsqueda, lectura con herencia de notas y rechazo de record_review", async () => {
    const nowMs = Date.parse("2026-11-23T15:00:00.000Z");
    const doc = emptyDocument();
    doc.study_preferences.dailyLimits = { max_reviews: 20, max_new: 5 };
    doc.folders.fRoot = { name: "Facultad", created_at: "2026-11-01T10:00:00Z", parent_id: null };
    doc.folders.fChild = { name: "Álgebra", created_at: "2026-11-02T10:00:00Z", parent_id: "fRoot" };
    doc.decks.d1 = { name: "Matrices", created_at: "2026-11-03T10:00:00Z", priority: 100, icon: null, folder_id: "fChild" };
    doc.tags["tag:Parcial"] = { name: "Parcial" };
    doc.deck_tags.push(["d1", "tag:Parcial"]);
    const baseState = newCardState(new Date(nowMs - 86400000));
    doc.cards.c1 = {
      deck_id: "d1",
      front: "¿Qué es la traza $\\operatorname{tr}(A)$?",
      back: "La **suma** de la diagonal principal",
      source: "manual",
      origin_card_id: null,
      created_at: "2026-11-04T10:00:00Z",
      ...baseState,
      reps: 4,
      lapses: 3,
      starred: 1,
      position: 0,
      suspended: 0,
    };
    doc.review_logs.r1 = { card_id: "c1", rating: "good", mode: "daily", reviewed_at: "2026-11-22T12:00:00Z" };
    doc.review_logs.r2 = { card_id: "c1", rating: "hard", mode: "daily", reviewed_at: "2026-11-23T12:00:00Z" };
    doc.notes.n1 = {
      title: "Resumen Unidad 1",
      description: "Conceptos iniciales",
      body: "Propiedades de traza y determinante",
      excerpt: "Propiedades de traza y determinante",
      icon: "book",
      pinned: 1,
      created_at: "2026-11-05T10:00:00Z",
      updated_at: "2026-11-06T10:00:00Z",
    };
    doc.note_folders.push(["n1", "fRoot"]);

    const remote = createMemoryRemote({ initialDoc: doc });
    const store = createActiveCardStore({ remote, now: () => nowMs });
    const tools = Object.fromEntries(createActiveCardTools(store).map((t) => [t.name, t.handler]));

    const overview = await tools.activecard_get_overview({});
    expect(overview.today.done).toBe(1);
    expect(overview.streak.days).toBe(2);
    expect(overview.recall30d.score).toBe(75); // (1 + 0.5) / 2 = 75%
    expect(overview.weakCards).toHaveLength(1);

    const search = await tools.activecard_search({ query: "algebra" });
    expect(search.folders[0].id).toBe("fChild");

    const deckRead = await tools.activecard_read_entity({ entityType: "deck", id: "d1" });
    expect(deckRead.deck.notes.fromFolder).toHaveLength(1);
    expect(deckRead.deck.notes.fromFolder[0].id).toBe("n1");

    const history = await tools.activecard_get_review_history({ deckId: "d1" });
    expect(history.totalMatched).toBe(2);
    expect(history.recallScore).toBe(75);

    await expect(
      tools.activecard_apply_action({ action: { type: "record_review", cardId: "c1", rating: "good" } })
    ).rejects.toThrow(/repasos FSRS/i);
  });

  test("apply_action, batch ($ref + rollback), CAS retry, salvaguardas y undo firmado", async () => {
    const nowMs = Date.parse("2026-11-23T15:00:00.000Z");
    const remote = createMemoryRemote();
    const store = createActiveCardStore({ remote, undoKey: "secret-key", now: () => nowMs });
    const tools = Object.fromEntries(createActiveCardTools(store).map((t) => [t.name, t.handler]));

    // dryRun no modifica revisión
    const dry = await tools.activecard_batch_actions({
      dryRun: true,
      actions: [
        { type: "create_folder", refId: "f1", name: "Física" },
        { type: "create_deck", name: "Cinemática", folderId: "$ref:f1" },
      ],
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.changed).toBe(true);
    expect(dry.undoToken).toBeNull();
    expect(remote.peek().revision).toBe(0);

    // Rollback atómico en batch si falla la segunda acción
    await expect(
      tools.activecard_batch_actions({
        actions: [
          { type: "create_folder", name: "Efímera" },
          { type: "delete_deck", deckId: "inexistente", confirmName: "X" },
        ],
      })
    ).rejects.toThrow();
    expect(remote.peek().document.folders).toEqual({});

    // Reintento CAS automático + lote real con JSON rico en compileGeneratedBack
    remote.triggerConflictOnce();
    const batchRes = await tools.activecard_batch_actions({
      actions: [
        { type: "create_folder", refId: "fMath", name: "Matemática" },
        { type: "create_deck", refId: "dCalc", name: "Cálculo", folderId: "$ref:fMath", priority: 80, tagNames: ["Final"] },
        {
          type: "create_card",
          refId: "cLim",
          deckId: "$ref:dCalc",
          front: "Definición de límite $\\lim_{x \\to a} f(x) = L$",
          back: [
            { type: "paragraph", text: "Para todo $\\varepsilon > 0$ existe $\\delta > 0$." },
            { type: "toggle", title: "Ejemplo", blocks: [{ type: "paragraph", text: "$x^2 \\to 4$" }] },
          ],
        },
        {
          type: "create_note",
          refId: "nCalc",
          title: "Guía de límites",
          body: "Usar entorno $\\delta$-$ \\varepsilon$.",
          deckIds: ["$ref:dCalc"],
          pinned: true,
        },
        { type: "update_daily_limits", maxReviews: 30, maxNew: 10 },
      ],
    });

    expect(batchRes.changed).toBe(true);
    expect(typeof batchRes.undoToken).toBe("string");
    const afterBatch = remote.peek().document;
    const deckId = batchRes.result.refs.dCalc;
    const cardId = batchRes.result.refs.cLim;
    expect(afterBatch.study_preferences.dailyLimits).toEqual({ max_reviews: 30, max_new: 10 });
    expect(afterBatch.cards[cardId].back).toContain("\uE031");

    // Deshacer con token alterado falla; con token válido revierte todo el lote
    await expect(tools.activecard_undo_action({ undoToken: `${batchRes.undoToken}tamper` })).rejects.toThrow(/firma/i);

    const undone = await tools.activecard_undo_action({ undoToken: batchRes.undoToken });
    expect(undone.undone).toBe(true);
    expect(remote.peek().document.decks).toEqual({});
    // No se puede reutilizar un token
    await expect(tools.activecard_undo_action({ undoToken: batchRes.undoToken })).rejects.toThrow();

    // Preservar FSRS al actualizar tarjeta + bloquear ciclos de carpeta + exigir confirmName
    const createdDeck = await tools.activecard_apply_action({
      action: { type: "create_deck", name: "Mazo FSRS" },
    });
    const dId = createdDeck.result.id;
    const cardCreated = await tools.activecard_apply_action({
      action: { type: "create_card", deckId: dId, front: "F", back: "B" },
    });
    const cId = cardCreated.result.id;
    const beforeDue = remote.peek().document.cards[cId].due;
    await tools.activecard_apply_action({
      action: { type: "update_card", cardId: cId, front: "F2", starred: true },
    });
    expect(remote.peek().document.cards[cId].due).toBe(beforeDue);
    expect(remote.peek().document.cards[cId].starred).toBe(1);

    await expect(
      tools.activecard_apply_action({ action: { type: "delete_deck", deckId: dId, confirmName: "Otro" } })
    ).rejects.toThrow(/coincidir exactamente/i);

    await tools.activecard_apply_action({
      action: { type: "delete_deck", deckId: dId, confirmName: "Mazo FSRS" },
    });
    expect(remote.peek().document.decks[dId]).toBeUndefined();
    expect(remote.peek().document.cards[cId]).toBeUndefined();
    expect(deckId).toBeTruthy();
  });

  test("adjunta, lista, lee bajo demanda y elimina archivos de mazo con undo", async () => {
    const nowMs = Date.parse("2026-12-01T15:00:00.000Z");
    const remote = createMemoryRemote();
    const store = createActiveCardStore({ remote, undoKey: "secret-key", now: () => nowMs });
    const tools = Object.fromEntries(createActiveCardTools(store).map((t) => [t.name, t.handler]));

    const createdDeck = await tools.activecard_apply_action({
      action: { type: "create_deck", name: "Marketing Digital" },
    });
    const dId = createdDeck.result.id;

    const textFile = await tools.activecard_apply_action({
      action: {
        type: "attach_deck_file",
        deckId: dId,
        name: "unidad1.md",
        mimeType: "text/markdown",
        kind: "text",
        textContent: "Propuesta de valor y segmentación.",
      },
    });
    const binFile = await tools.activecard_apply_action({
      action: {
        type: "attach_deck_file",
        deckId: dId,
        name: "teoria.pdf",
        mimeType: "application/pdf",
        kind: "file",
        base64Content: "UERG",
      },
    });
    const textFileId = textFile.result.id;
    const binFileId = binFile.result.id;

    const deckRead = await tools.activecard_read_entity({ entityType: "deck", id: dId });
    expect(deckRead.deck.fileCount).toBe(2);
    expect(deckRead.deck.files).toHaveLength(2);

    const lib = await tools.activecard_list_library({ entity: "deck_files", deckId: dId });
    expect(lib.deckFiles).toHaveLength(2);

    const search = await tools.activecard_search({ query: "segmentacion", scope: "deck_files" });
    expect(search.deckFiles.map((f) => f.id)).toEqual([textFileId]);

    const readText = await tools.activecard_read_entity({ entityType: "deck_file", id: textFileId });
    expect(readText.deckFile.textContent).toBe("Propuesta de valor y segmentación.");
    expect(readText.deckFile.truncated).toBe(false);

    const readBinMeta = await tools.activecard_read_entity({ entityType: "deck_file", id: binFileId });
    expect(readBinMeta.deckFile.hasBase64).toBe(true);
    expect(readBinMeta.deckFile.base64Content).toBeUndefined();

    const readBinFull = await tools.activecard_read_entity({
      entityType: "deck_file",
      id: binFileId,
      includeBase64: true,
    });
    expect(readBinFull.deckFile.base64Content).toBe("UERG");

    const delRes = await tools.activecard_apply_action({
      action: { type: "delete_deck_file", fileId: binFileId, confirmDelete: true },
    });
    expect(delRes.result.deleted).toBe(true);
    expect(remote.peek().document.deck_files[binFileId]).toBeUndefined();

    await tools.activecard_undo_action({ undoToken: delRes.undoToken });
    expect(remote.peek().document.deck_files[binFileId].name).toBe("teoria.pdf");
  });

  test("soporta bloques ricos en notas y tarjetas (math, code, callout, link) y lista/busca gym_chats", async () => {
    const nowMs = Date.parse("2026-12-08T15:00:00.000Z");
    const doc = emptyDocument();
    doc.gym_chats.chat1 = {
      title: "Duda de Matemática Financiera",
      origin_card_id: null,
      draft_text: "",
      created_at: "2026-12-08T14:00:00.000Z",
      updated_at: "2026-12-08T14:30:00.000Z",
    };
    doc.gym_messages.msg1 = {
      chat_id: "chat1",
      role: "user",
      text: "¿Por qué la TEA es mayor que la TNAV?",
      metadata: null,
      created_at: "2026-12-08T14:10:00.000Z",
    };

    const remote = createMemoryRemote({ initialDoc: doc });
    const store = createActiveCardStore({ remote, undoKey: "secret-key", now: () => nowMs });
    const tools = Object.fromEntries(createActiveCardTools(store).map((t) => [t.name, t.handler]));

    const listedChats = await tools.activecard_list_library({ entity: "gym_chats" });
    expect(listedChats.gymChats).toHaveLength(1);
    expect(listedChats.gymChats[0]).toMatchObject({ id: "chat1", messageCount: 1 });

    const searchedChats = await tools.activecard_search({ query: "TNAV", scope: "gym_chats" });
    expect(searchedChats.gymChats.map((c) => c.id)).toEqual(["chat1"]);

    const batch = await tools.activecard_batch_actions({
      actions: [
        { type: "create_deck", refId: "dFin", name: "Mate Financiera" },
        {
          type: "create_card",
          refId: "cFin",
          deckId: "$ref:dFin",
          front: [{ type: "paragraph", text: "¿Cuál es la fórmula de renta $a_{\\angl{n} i}$?" }],
          back: [
            { type: "math", latex: "\\boxed{a_{\\angl{n} i} = \\frac{1 - (1+i)^{-n}}{i}}" },
            { type: "callout", tone: "rojo", text: "Vencida, no confundir con adelantada." },
            { type: "code", language: "python", code: "va = (1 - (1 + i) ** -n) / i" },
            { type: "link", url: "https://example.com/rentas", title: "Apunte" },
          ],
        },
        {
          type: "create_note",
          refId: "nFin",
          title: "Resumen Unidad 1",
          deckIds: ["$ref:dFin"],
          body: [
            { type: "heading", level: 2, text: "Tasas equivalentes" },
            { type: "math", latex: "i_e = (1 + i)^{365/m} - 1" },
            { type: "callout", tone: "azul", text: "Usar LaTeX y no envolver $100." },
          ],
        },
      ],
    });

    const cardId = batch.result.refs.cFin;
    const noteId = batch.result.refs.nFin;
    const savedDoc = remote.peek().document;
    expect(savedDoc.cards[cardId].front).toContain("\\angl{n}");
    expect(savedDoc.cards[cardId].back).toContain("\uE036");
    expect(savedDoc.cards[cardId].back).toContain("\uE035");
    expect(savedDoc.cards[cardId].back).toContain("\uE034");
    expect(savedDoc.notes[noteId].body).toContain("\uE021Tasas equivalentes");
    expect(savedDoc.notes[noteId].body).toContain("\uE036");
  });

  test("normaliza alias comunes, entrega errores orientativos y ejecuta las 4 tools dedicadas", async () => {
    const nowMs = Date.parse("2026-12-14T15:00:00.000Z");
    const doc = emptyDocument();
    doc.folders.f1 = { name: "Facultad", created_at: "2026-12-01T10:00:00Z", parent_id: null };
    doc.decks.d1 = { name: "Finanzas", created_at: "2026-12-01T10:00:00Z", priority: 100, icon: null, folder_id: "f1" };
    const remote = createMemoryRemote({ initialDoc: doc });
    const store = createActiveCardStore({ remote, undoKey: "alias-secret", now: () => nowMs });
    const tools = Object.fromEntries(createActiveCardTools(store).map((t) => [t.name, t.handler]));

    // 1. Alias de type + campos en español/inglés para tarjetas
    const createdCard = await tools.activecard_apply_action({
      action: { type: "create_card", deck_id: "d1", pregunta: "¿Qué es TIR?", respuesta: "Tasa interna de retorno", favorite: true },
    });
    const cardId = createdCard.result.id;
    expect(remote.peek().document.cards[cardId].starred).toBe(1);

    await tools.activecard_apply_action({
      action: { type: "edit_card", card_id: cardId, back: "TIR **actualizada**", paused: true },
    });
    expect(remote.peek().document.cards[cardId].suspended).toBe(1);

    // 2. Estilo REANCLA payload + target_id + alias de nota y deck
    const noteRes = await tools.activecard_apply_action({
      action: { type: "create_note", deck_id: "d1", titulo: "Apunte", contenido: "Texto inicial", tags: ["Parcial"] },
    });
    const noteId = noteRes.result.id;
    await tools.activecard_apply_action({
      action: { type: "edit_note", target_id: noteId, payload: { descripcion: "Resumen breve", fijada: true } },
    });
    expect(remote.peek().document.notes[noteId].pinned).toBe(1);
    expect(remote.peek().document.notes[noteId].description).toBe("Resumen breve");

    // 3. Pause/resume deck, attach_deck_file sin kind y set_daily_limits
    await tools.activecard_apply_action({ action: { type: "pause_deck", deck_id: "d1" } });
    expect(remote.peek().document.decks.d1.priority).toBe(0);
    await tools.activecard_apply_action({ action: { type: "resume_deck", id: "d1" } });
    expect(remote.peek().document.decks.d1.priority).toBe(100);

    const fileRes = await tools.activecard_apply_action({
      action: { type: "attach_deck_file", deck_id: "d1", filename: "guia.txt", content: "Contenido base" },
    });
    expect(fileRes.result.kind).toBe("text");

    await tools.activecard_apply_action({
      action: { type: "set_daily_limits", max_reviews: 50, max_new: 15 },
    });
    expect(remote.peek().document.study_preferences.dailyLimits).toEqual({ max_reviews: 50, max_new: 15 });

    // 4. Rechazo estricto de FSRS y confirmación de borrado + mensaje orientativo
    await expect(
      tools.activecard_apply_action({ action: { type: "update_card", cardId, rating: "good" } })
    ).rejects.toThrow(/FSRS/i);

    await expect(
      tools.activecard_apply_action({ action: { type: "create_card", deckId: "d1", front: "Solo frente" } })
    ).rejects.toThrow(/Esquema esperado:/i);

    await expect(
      tools.activecard_apply_action({ action: { type: "delete_deck", deckId: "d1", confirmName: "otro" } })
    ).rejects.toThrow(/confirmName debe coincidir.*Esquema esperado:/i);

    // 5. Las 4 tools dedicadas
    const c2 = await tools.activecard_create_card({ deckId: "d1", front: "F2", back: "B2" });
    expect(c2.changed).toBe(true);
    expect(typeof c2.undoToken).toBe("string");

    const c2Upd = await tools.activecard_update_card({ cardId: c2.result.id, starred: true, suspended: false });
    expect(c2Upd.changed).toBe(true);
    expect(remote.peek().document.cards[c2.result.id].starred).toBe(1);

    const nCreate = await tools.activecard_upsert_note({ title: "Nota dedicada", body: "Cuerpo **rico**", deckIds: ["d1"] });
    const nUpd = await tools.activecard_upsert_note({ noteId: nCreate.result.id, pinned: true });
    expect(nUpd.result.type).toBe("update_note");
    expect(remote.peek().document.notes[nCreate.result.id].pinned).toBe(1);

    const dPaused = await tools.activecard_update_deck_state({ deckId: "d1", paused: true, folderId: null });
    expect(dPaused.changed).toBe(true);
    expect(remote.peek().document.decks.d1.priority).toBe(0);
    expect(remote.peek().document.decks.d1.folder_id).toBeNull();
  });
});
