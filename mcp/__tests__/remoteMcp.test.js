/** @jest-environment node */
import { createHash, webcrypto } from "node:crypto";
import { Buffer } from "node:buffer";
import { canonical, COLUMNS, emptyDocument, validateDocument } from "../../src/lib/syncDocument";
import { newCardState } from "../../src/lib/scheduler";
import { PUBLIC_KEY, splitText, SYNC_URL } from "../../src/lib/syncRemote";
import { createEdgeHandler } from "../src/edgeEntry";
import { createMcpHttpHandler } from "../src/http";
import { parseAllowedUserIds, validateRemoteSyncConfig } from "../src/remoteAuth";

if (!globalThis.crypto || !globalThis.crypto.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
}

const RESOURCE_META_URL =
  "https://activecard-mcp.martinvicentemendoza2007.workers.dev/.well-known/oauth-protected-resource/mcp";
const LINK_TABLES = new Set(["deck_tags", "note_decks", "note_folders", "note_tags"]);

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function makeDoc({ deckName, cardFront, reviewAtIso, dueIso }) {
  const doc = emptyDocument();
  doc.decks["deck-1"] = {
    name: deckName,
    created_at: "2026-12-01T12:00:00.000Z",
    priority: 100,
    icon: null,
    folder_id: null,
  };
  const fsrs = newCardState(new Date("2026-12-01T12:00:00.000Z"));
  doc.cards["card-1"] = {
    deck_id: "deck-1",
    front: cardFront,
    back: "Respuesta",
    source: "manual",
    origin_card_id: null,
    created_at: "2026-12-01T12:00:00.000Z",
    ...fsrs,
    due: dueIso,
    starred: 0,
    position: 0,
    suspended: 0,
  };
  if (reviewAtIso) {
    doc.review_logs["rev-1"] = {
      card_id: "card-1",
      rating: "good",
      mode: "daily",
      reviewed_at: reviewAtIso,
    };
  }
  return validateDocument(doc);
}

function seedUserSync(doc, revision = 1) {
  const blobs = new Map();
  const entries = [];
  for (const table of [...Object.keys(COLUMNS), ...LINK_TABLES]) {
    const rows = LINK_TABLES.has(table)
      ? table === "deck_tags" || doc[table].length > 0
        ? [["links", doc[table]]]
        : []
      : Object.entries(doc[table]).sort(([a], [b]) => a.localeCompare(b));
    for (const [id, row] of rows) {
      const text = canonical(row);
      const hashes = splitText(text).map((part) => {
        const h = sha256(part);
        blobs.set(h, part);
        return h;
      });
      entries.push([table, id, hashes]);
    }
  }
  return {
    revision,
    manifest: { schema: 1, entries },
    blobs,
  };
}

function createSupabaseMock({ reviewAtIso = "2026-12-12T20:00:00.000Z", dueIso = "2026-12-13T02:00:00.000Z" } = {}) {
  const users = new Map([
    [
      "tok-a",
      {
        id: "user-a",
        email: "a@activecard.test",
        role: "authenticated",
        is_anonymous: false,
        email_confirmed_at: "2026-10-01T00:00:00Z",
        activecardAccess: true,
      },
    ],
    [
      "tok-b",
      {
        id: "user-b",
        email: "b@activecard.test",
        role: "authenticated",
        is_anonymous: false,
        email_confirmed_at: "2026-10-01T00:00:00Z",
        activecardAccess: true,
      },
    ],
    [
      "tok-no-access",
      {
        id: "user-no-access",
        email: "no@activecard.test",
        role: "authenticated",
        is_anonymous: false,
        email_confirmed_at: "2026-10-01T00:00:00Z",
        activecardAccess: false,
      },
    ],
    [
      "tok-anon",
      {
        id: "user-anon",
        email: "",
        role: "authenticated",
        is_anonymous: true,
        email_confirmed_at: null,
        activecardAccess: true,
      },
    ],
    [
      "tok-unconfirmed",
      {
        id: "user-unc",
        email: "u@activecard.test",
        role: "authenticated",
        is_anonymous: false,
        email_confirmed_at: null,
        activecardAccess: true,
      },
    ],
  ]);

  const states = new Map([
    [
      "user-a",
      seedUserSync(
        makeDoc({ deckName: "Finanzas A", cardFront: "VAN", reviewAtIso, dueIso }),
        1
      ),
    ],
    [
      "user-b",
      seedUserSync(
        makeDoc({ deckName: "Derecho B", cardFront: "Contrato", reviewAtIso, dueIso }),
        1
      ),
    ],
  ]);

  const mcpCache = new Map();
  let disableCacheTable = false;
  let storageGets = 0;
  let storage429Remaining = 0;
  let storage500Remaining = 0;

  const tokenToUser = (authHeader) => {
    const token = String(authHeader || "").replace(/^Bearer\s+/i, "");
    return users.get(token) || null;
  };

  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = (init.method || "GET").toUpperCase();

    if (u.pathname === "/auth/v1/user") {
      const user = tokenToUser(init.headers?.Authorization);
      if (!user) return new Response(JSON.stringify({ message: "invalid" }), { status: 401 });
      return new Response(
        JSON.stringify({
          id: user.id,
          email: user.email,
          role: user.role,
          is_anonymous: user.is_anonymous,
          email_confirmed_at: user.email_confirmed_at,
        }),
        { status: 200 }
      );
    }

    if (u.pathname === "/rest/v1/rpc/activecard_access") {
      const user = tokenToUser(init.headers?.Authorization);
      if (!user) return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
      return new Response(JSON.stringify(Boolean(user.activecardAccess)), { status: 200 });
    }

    if (u.pathname === "/rest/v1/activecard_sync") {
      const user = tokenToUser(init.headers?.Authorization);
      if (!user || !user.activecardAccess) {
        return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
      }
      const state = states.get(user.id);
      if (!state) return new Response(JSON.stringify([]), { status: 200 });
      const select = u.searchParams.get("select") || "";
      if (select === "revision") {
        return new Response(JSON.stringify([{ revision: state.revision }]), { status: 200 });
      }
      return new Response(
        JSON.stringify([{ revision: state.revision, manifest: structuredClone(state.manifest) }]),
        { status: 200 }
      );
    }

    if (u.pathname === "/rest/v1/activecard_mcp_cache") {
      if (disableCacheTable) {
        return new Response(JSON.stringify({ message: "relation activecard_mcp_cache does not exist" }), {
          status: 404,
        });
      }
      const user = tokenToUser(init.headers?.Authorization);
      if (!user || !user.activecardAccess) {
        return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
      }
      if (method === "GET") {
        const entry = mcpCache.get(user.id);
        return new Response(JSON.stringify(entry ? [structuredClone(entry)] : []), { status: 200 });
      }
      if (method === "POST") {
        const body = JSON.parse(init.body);
        mcpCache.set(user.id, {
          owner_id: user.id,
          revision: body.revision,
          document: structuredClone(body.document),
        });
        return new Response(null, { status: 201 });
      }
    }

    if (u.pathname.startsWith("/storage/v1/object/authenticated/activecard-private/")) {
      const user = tokenToUser(init.headers?.Authorization);
      if (!user || !user.activecardAccess) {
        return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
      }
      const rest = u.pathname.replace("/storage/v1/object/authenticated/activecard-private/", "");
      const [owner, hash] = rest.split("/");
      if (decodeURIComponent(owner) !== user.id) {
        return new Response(JSON.stringify({ message: "forbidden" }), { status: 403 });
      }
      const state = states.get(user.id);
      const blob = state?.blobs.get(hash);
      if (blob === undefined) return new Response(JSON.stringify({ message: "not_found" }), { status: 404 });
      if (storage429Remaining > 0) {
        storage429Remaining -= 1;
        return new Response(JSON.stringify({ message: "rate_limited" }), {
          status: 429,
          headers: { "Retry-After": "0" },
        });
      }
      if (storage500Remaining > 0) {
        storage500Remaining -= 1;
        return new Response(JSON.stringify({ message: "internal_error" }), { status: 500 });
      }
      storageGets += 1;
      return new Response(blob, { status: 200 });
    }

    if (u.pathname.startsWith("/storage/v1/object/activecard-private/") && method === "POST") {
      const user = tokenToUser(init.headers?.Authorization);
      if (!user || !user.activecardAccess) {
        return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
      }
      const rest = u.pathname.replace("/storage/v1/object/activecard-private/", "");
      const [owner, hash] = rest.split("/");
      if (decodeURIComponent(owner) !== user.id) {
        return new Response(JSON.stringify({ message: "forbidden" }), { status: 403 });
      }
      const state = states.get(user.id);
      const text = String(init.body || "");
      if (sha256(text) !== hash) {
        return new Response(JSON.stringify({ message: "hash_mismatch" }), { status: 400 });
      }
      if (state.blobs.has(hash)) {
        return new Response(JSON.stringify({ error: "Duplicate" }), { status: 409 });
      }
      state.blobs.set(hash, text);
      return new Response(JSON.stringify({ Key: `${user.id}/${hash}` }), { status: 200 });
    }

    if (u.pathname === "/rest/v1/rpc/activecard_commit" && method === "POST") {
      const user = tokenToUser(init.headers?.Authorization);
      if (!user || !user.activecardAccess) {
        return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
      }
      const state = states.get(user.id);
      const body = JSON.parse(init.body);
      if (body.p_expected_revision !== state.revision) {
        return new Response(JSON.stringify({ ok: false, revision: state.revision }), { status: 200 });
      }
      for (const [, , hashes] of body.p_manifest.entries) {
        for (const h of hashes) {
          if (!state.blobs.has(h)) {
            return new Response(JSON.stringify({ message: "Missing content" }), { status: 400 });
          }
        }
      }
      state.revision += 1;
      state.manifest = structuredClone(body.p_manifest);
      return new Response(JSON.stringify({ ok: true, revision: state.revision }), { status: 200 });
    }

    throw new Error(`Unexpected Supabase URL: ${method} ${url}`);
  };

  return {
    fetchImpl,
    states,
    mcpCache,
    setDisableCacheTable: (flag) => {
      disableCacheTable = Boolean(flag);
    },
    setStorage429Count: (count) => {
      storage429Remaining = count;
    },
    setStorage500Count: (count) => {
      storage500Remaining = count;
    },
    getStorageGets: () => storageGets,
    resetStorageGets: () => {
      storageGets = 0;
    },
  };
}

function mcpPost(token, rpcBody, extraHeaders = {}) {
  return new Request("https://edge.example.supabase.co/functions/v1/activecard-mcp", {
    method: "POST",
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body: typeof rpcBody === "string" ? rpcBody : JSON.stringify(rpcBody),
  });
}

describe("ActiveCard Remote MCP (Streamable HTTP + OAuth 2.1 + RLS)", () => {
  test("validateRemoteSyncConfig rechaza HTTP inseguro, service_role JWT y sb_secret_", () => {
    expect(() =>
      validateRemoteSyncConfig({ url: "http://evil.example.com", publicKey: PUBLIC_KEY })
    ).toThrow(/HTTPS/i);

    const fakeServiceJwt = [
      Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
      Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url"),
      "sig",
    ].join(".");

    expect(() =>
      validateRemoteSyncConfig({ url: SYNC_URL, publicKey: fakeServiceJwt })
    ).toThrow(/service_role/i);

    expect(() =>
      validateRemoteSyncConfig({ url: SYNC_URL, publicKey: "sb_secret_nope" })
    ).toThrow(/service_role/i);

    expect(validateRemoteSyncConfig({ url: "http://127.0.0.1:54321/", publicKey: PUBLIC_KEY })).toEqual({
      url: "http://127.0.0.1:54321",
      publicKey: PUBLIC_KEY,
    });
  });

  test("autenticación: rechaza sin token, inválido, anónimo, sin confirmar, sin activecard_access y allowlist", async () => {
    const supa = createSupabaseMock();
    const config = { url: SYNC_URL, publicKey: PUBLIC_KEY };

    const handlerOpen = createMcpHttpHandler({
      config,
      resourceMetadataUrl: RESOURCE_META_URL,
      undoSecret: "super-secret-undo-key-123456",
      fetchImpl: supa.fetchImpl,
    });

    const missing = await handlerOpen(mcpPost(null, { jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(missing.status).toBe(401);
    expect(missing.headers.get("WWW-Authenticate")).toBe(
      `Bearer realm="activecard-mcp", resource_metadata="${RESOURCE_META_URL}"`
    );

    const invalid = await handlerOpen(mcpPost("tok-bad", { jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(invalid.status).toBe(401);
    expect(invalid.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');

    expect((await handlerOpen(mcpPost("tok-anon", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(403);
    expect((await handlerOpen(mcpPost("tok-unconfirmed", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(
      403
    );
    expect((await handlerOpen(mcpPost("tok-no-access", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(
      403
    );

    expect((await handlerOpen(mcpPost("tok-a", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(200);
    expect((await handlerOpen(mcpPost("tok-b", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(200);

    const handlerRestricted = createMcpHttpHandler({
      config,
      resourceMetadataUrl: RESOURCE_META_URL,
      allowedUserIds: parseAllowedUserIds("user-a"),
      undoSecret: "super-secret-undo-key-123456",
      fetchImpl: supa.fetchImpl,
    });
    expect((await handlerRestricted(mcpPost("tok-a", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(200);
    expect((await handlerRestricted(mcpPost("tok-b", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(403);
  });

  test("endpoints HTTP: /health, OPTIONS, DELETE, 415, 413, initialize con instructions y tools/list con annotations", async () => {
    const supa = createSupabaseMock();
    const handler = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      undoSecret: "activecard-undo-secret-32-chars!!",
      fetchImpl: supa.fetchImpl,
    });

    const health = await handler(new Request("https://edge.example/functions/v1/activecard-mcp/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      ok: true,
      service: "activecard-mcp-edge",
      tools: 13,
      undoPersistence: "secret",
      defaultTzOffsetMinutes: -180,
    });

    const opt = await handler(new Request("https://edge.example/mcp", { method: "OPTIONS" }));
    expect(opt.status).toBe(204);
    expect(opt.headers.get("Access-Control-Allow-Headers")).toContain("X-ActiveCard-Timezone-Offset");

    const del = await handler(new Request("https://edge.example/mcp", { method: "DELETE" }));
    expect(del.status).toBe(204);

    const badCt = await handler(
      new Request("https://edge.example/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer tok-a", "Content-Type": "text/plain" },
        body: "{}",
      })
    );
    expect(badCt.status).toBe(415);

    const tooBig = await handler(mcpPost("tok-a", "x".repeat(1024 * 1024 + 10)));
    expect(tooBig.status).toBe(413);

    const notif = await handler(mcpPost("tok-a", { jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(notif.status).toBe(202);

    const init = await handler(
      mcpPost("tok-a", { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })
    );
    expect(init.status).toBe(200);
    expect(init.headers.get("MCP-Protocol-Version")).toBe("2025-06-18");
    const initBody = await init.json();
    expect(initBody.result.instructions).toContain("LaTeX");
    expect(initBody.result.instructions).toContain("confirmá explícitamente");

    const list = await handler(mcpPost("tok-a", { jsonrpc: "2.0", id: 2, method: "tools/list" }));
    const listBody = await list.json();
    expect(listBody.result.tools).toHaveLength(13);
    const byName = Object.fromEntries(listBody.result.tools.map((t) => [t.name, t]));
    expect(byName.activecard_get_overview.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(byName.activecard_apply_action.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(byName.activecard_batch_actions.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(byName.activecard_undo_action.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(byName.activecard_create_card.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(byName.activecard_update_card.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(byName.activecard_upsert_note.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    });
    expect(byName.activecard_update_deck_state.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });

    // Ejecución remota HTTP de las 4 herramientas dedicadas
    const cRes = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "activecard_create_card",
          arguments: { deckId: "deck-1", front: "Frente HTTP", back: "Dorso HTTP" },
        },
      })
    );
    const cPayload = JSON.parse((await cRes.json()).result.content[0].text);
    expect(cPayload.changed).toBe(true);

    const uRes = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "activecard_update_card",
          arguments: { cardId: cPayload.result.id, starred: true },
        },
      })
    );
    expect(JSON.parse((await uRes.json()).result.content[0].text).changed).toBe(true);

    const nRes = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "activecard_upsert_note",
          arguments: { title: "Nota HTTP", body: "Contenido", deckIds: ["deck-1"] },
        },
      })
    );
    expect(JSON.parse((await nRes.json()).result.content[0].text).changed).toBe(true);

    const dRes = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "activecard_update_deck_state",
          arguments: { deckId: "deck-1", paused: true },
        },
      })
    );
    expect(JSON.parse((await dRes.json()).result.content[0].text).changed).toBe(true);

    const edgeDefault = createEdgeHandler({ ACTIVECARD_MCP_UNDO_SECRET: "secret-0123456789abcdef" });
    const edgeHealth = await edgeDefault(new Request("https://edge.example/health"));
    expect((await edgeHealth.json()).undoPersistence).toBe("secret");
  });

  test("timezone explícito (-180 ARG vs 0 UTC) determina racha y pendientes de hoy", async () => {
    // A las 2026-12-13T00:30:00Z: en UTC es 13/12, en ARG (-180) es 12/12 21:30.
    // Repaso hecho el 12/12 20:00Z (17:00 ARG) y tarjeta venciendo el 13/12 02:00Z (12/12 23:00 ARG).
    const supa = createSupabaseMock({
      reviewAtIso: "2026-12-12T20:00:00.000Z",
      dueIso: "2026-12-13T02:00:00.000Z",
    });
    const handler = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      defaultTzOffsetMinutes: -180,
      now: () => Date.parse("2026-12-13T00:30:00.000Z"),
      fetchImpl: supa.fetchImpl,
    });

    const argRes = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "activecard_get_overview", arguments: {} },
      })
    );
    const argPayload = JSON.parse((await argRes.json()).result.content[0].text);
    // En ARG (todavía 12/12): el repaso de las 20:00Z fue hoy -> activeToday: true, done: 1.
    expect(argPayload.streak).toEqual({ days: 1, activeToday: true });
    expect(argPayload.today.done).toBe(1);

    const utcRes = await handler(
      mcpPost(
        "tok-a",
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "activecard_get_overview", arguments: {} },
        },
        { "X-ActiveCard-Timezone-Offset": "0" }
      )
    );
    const utcPayload = JSON.parse((await utcRes.json()).result.content[0].text);
    // En UTC (ya es 13/12): el repaso fue ayer -> activeToday: false, done: 0, card debida hoy -> remaining: 1.
    expect(utcPayload.streak).toEqual({ days: 1, activeToday: false });
    expect(utcPayload.today.done).toBe(0);
    expect(utcPayload.today.remaining).toBe(1);
  });

  test("caché cálida ahorra descargas en Storage, undoToken funciona entre requests y usuarios quedan aislados", async () => {
    const supa = createSupabaseMock();
    const handler = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      undoSecret: "activecard-undo-secret-super-seguro-2026",
      fetchImpl: supa.fetchImpl,
    });

    // 1. Lectura fría de A: descarga blobs.
    const r1 = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "activecard_account_status", arguments: {} },
      })
    );
    const p1 = JSON.parse((await r1.json()).result.content[0].text);
    expect(p1.email).toBe("a@activecard.test");
    expect(supa.getStorageGets()).toBeGreaterThan(0);

    // 2. Segunda lectura cálida de A con misma revisión: 0 descargas de Storage.
    supa.resetStorageGets();
    const r2 = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "activecard_account_status", arguments: {} },
      })
    );
    expect(r2.status).toBe(200);
    expect(supa.getStorageGets()).toBe(0);

    // 3. Mutación en A devuelve undoToken firmado.
    const applyRes = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "activecard_apply_action",
          arguments: { action: { type: "create_deck", name: "Mazo Remoto" } },
        },
      })
    );
    const applyPayload = JSON.parse((await applyRes.json()).result.content[0].text);
    expect(applyPayload.changed).toBe(true);
    expect(applyPayload.revision).toBe(2);
    expect(typeof applyPayload.undoToken).toBe("string");

    // 4. B no puede usar el undoToken de A y su biblioteca sigue intacta (Derecho B).
    const crossUndo = await handler(
      mcpPost("tok-b", {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "activecard_undo_action", arguments: { undoToken: applyPayload.undoToken } },
      })
    );
    const crossBody = await crossUndo.json();
    expect(crossBody.result.isError).toBe(true);

    const bStatus = await handler(
      mcpPost("tok-b", {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "activecard_list_library", arguments: { entity: "decks" } },
      })
    );
    const bDecks = JSON.parse((await bStatus.json()).result.content[0].text).decks;
    expect(bDecks.map((d) => d.name)).toEqual(["Derecho B"]);

    // 5. A sí puede deshacer su propia mutación en un request HTTP separado.
    const undoRes = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "activecard_undo_action", arguments: { undoToken: applyPayload.undoToken } },
      })
    );
    const undoPayload = JSON.parse((await undoRes.json()).result.content[0].text);
    expect(undoPayload).toMatchObject({
      undone: true,
      revertedFromRevision: 2,
      revision: 3,
    });
  });

  test("reintenta con backoff ante HTTP 429 transitorios de Supabase Storage", async () => {
    const supa = createSupabaseMock();
    supa.setStorage429Count(2);
    const handler = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      retryBaseDelayMs: 0,
      fetchImpl: supa.fetchImpl,
    });

    const res = await handler(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "activecard_account_status", arguments: {} },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result.isError).toBeUndefined();
    const payload = JSON.parse(body.result.content[0].text);
    expect(payload.connected).toBe(true);
    expect(payload.counts.decks).toBe(1);
  });

  test("reintenta con backoff ante HTTP 500 transitorios de Storage y deduplica lecturas concurrentes (inFlightRead)", async () => {
    const supa = createSupabaseMock();
    supa.setDisableCacheTable(true);
    supa.setStorage500Count(2);
    const handler = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      retryBaseDelayMs: 0,
      fetchImpl: supa.fetchImpl,
    });

    const [r1, r2] = await Promise.all([
      handler(
        mcpPost("tok-a", {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "activecard_account_status", arguments: {} },
        })
      ),
      handler(
        mcpPost("tok-a", {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "activecard_list_library", arguments: { entity: "decks" } },
        })
      ),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const p1 = JSON.parse((await r1.json()).result.content[0].text);
    const p2 = JSON.parse((await r2.json()).result.content[0].text);
    expect(p1.counts.decks).toBe(1);
    expect(p2.decks[0].name).toBe("Finanzas A");
    // Dos llamadas concurrentes sobre isolate frío comparten la lectura: solo 1 descarga por entrada del manifiesto.
    expect(supa.getStorageGets()).toBe(supa.states.get("user-a").manifest.entries.length);
  });

  test("caché persistente activecard_mcp_cache evita leer Storage en frío, hace delta sync y se actualiza al commitear", async () => {
    const supa = createSupabaseMock();

    // 1. Primer isolate frío: lee Storage y puebla activecard_mcp_cache.
    const cold1 = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      retryBaseDelayMs: 0,
      fetchImpl: supa.fetchImpl,
    });
    const res1 = await cold1(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "activecard_account_status", arguments: {} },
      })
    );
    expect(res1.status).toBe(200);
    expect(supa.getStorageGets()).toBeGreaterThan(0);
    expect(supa.mcpCache.get("user-a").revision).toBe(1);

    // 2. Nuevo isolate frío con misma revisión: 0 descargas de Storage (cache hit directo).
    supa.resetStorageGets();
    const cold2 = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      retryBaseDelayMs: 0,
      fetchImpl: supa.fetchImpl,
    });
    const res2 = await cold2(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "activecard_list_library", arguments: { entity: "decks" } },
      })
    );
    expect(res2.status).toBe(200);
    expect(supa.getStorageGets()).toBe(0);
    expect(JSON.parse((await res2.json()).result.content[0].text).decks[0].name).toBe("Finanzas A");

    // 3. Cambio externo en la nube (avanza a revisión 2 modificando solo el mazo): delta sync descarga solo 1 blob.
    const nextDoc = makeDoc({
      deckName: "Finanzas A v2",
      cardFront: "VAN",
      reviewAtIso: "2026-12-12T20:00:00.000Z",
      dueIso: "2026-12-13T02:00:00.000Z",
    });
    supa.states.set("user-a", seedUserSync(nextDoc, 2));
    supa.resetStorageGets();

    const cold3 = createMcpHttpHandler({
      config: { url: SYNC_URL, publicKey: PUBLIC_KEY },
      resourceMetadataUrl: RESOURCE_META_URL,
      retryBaseDelayMs: 0,
      fetchImpl: supa.fetchImpl,
    });
    const res3 = await cold3(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "activecard_list_library", arguments: { entity: "decks" } },
      })
    );
    expect(res3.status).toBe(200);
    expect(supa.getStorageGets()).toBe(1);
    expect(JSON.parse((await res3.json()).result.content[0].text).decks[0].name).toBe("Finanzas A v2");
    expect(supa.mcpCache.get("user-a").revision).toBe(2);

    // 4. Commit desde MCP actualiza activecard_mcp_cache a revisión 3.
    const res4 = await cold3(
      mcpPost("tok-a", {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "activecard_update_deck_state",
          arguments: { deckId: "deck-1", paused: true },
        },
      })
    );
    expect(res4.status).toBe(200);
    expect(supa.mcpCache.get("user-a").revision).toBe(3);
    expect(supa.mcpCache.get("user-a").document.decks["deck-1"].priority).toBe(0);
  });
});
