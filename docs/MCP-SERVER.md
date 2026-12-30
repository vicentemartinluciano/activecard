# Servidor MCP de ActiveCard (`mcp/`)

ActiveCard expone un servidor Model Context Protocol para que agentes como **Antigravity**, **Codex**, **Gemini**, **Claude** o **Cursor** consulten y organicen tu biblioteca sincronizada usando exactamente el mismo contrato de cuenta privada y RLS que la app móvil y web.

## Conexión rápida (recomendada — 1 sola URL con OAuth 2.1)

Igual que conectores como Notion, Canva o Supabase, no hace falta instalar Node, compilar nada ni mantener rutas locales ni `session.json`.

**URL del servidor MCP:**

```text
https://activecard-mcp.martinvicentemendoza2007.workers.dev/mcp
```

### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "activecard": {
      "serverUrl": "https://activecard-mcp.martinvicentemendoza2007.workers.dev/mcp"
    }
  }
}
```

### Codex (`~/.codex/config.toml`)

```toml
[mcp_servers.activecard]
url = "https://activecard-mcp.martinvicentemendoza2007.workers.dev/mcp"
```

### Gemini / Claude / Cursor (registro dinámico DCR)

- **URL del servidor MCP:** `https://activecard-mcp.martinvicentemendoza2007.workers.dev/mcp`
- **ID de cliente / Secreto del cliente:** dejar vacíos (usa registro dinámico OAuth 2.1).

> **Primera conexión y latencia:** la primera vez vas a autorizar tu cuenta con un clic en el navegador (`https://reancla.pages.dev/oauth/consent/`). Tras varias horas sin uso, la primera consulta puede tardar ~5–8 s por el arranque en frío de la Edge Function de Supabase; las siguientes responden rápido gracias a la caché persistente en Postgres.

Para imprimir estos snippets desde la terminal en cualquier momento:

```powershell
npm run mcp:config
# O en modo local de respaldo:
npm run mcp:config -- --local
# También podés filtrar por cliente: --client antigravity | codex | gemini
```

## Herramientas expuestas (13)

Todas las herramientas de escritura declaran `readOnlyHint: false` y `destructiveHint: false`, reservando los borrados destructivos a confirmación explícita en parámetros.

1. `activecard_account_status`: cuenta conectada, revisión actual, límites diarios y conteos generales (incluye `deckFiles`).
2. `activecard_get_overview`: progreso diario según prioridades y topes, racha, puntaje de recuerdo a 30 días y tarjetas con más fallos.
3. `activecard_list_library`: listado filtrable de carpetas (con ruta jerárquica), mazos, tarjetas, notas, archivos de mazos (`deck_files`), chats del Gimnasio (`gym_chats`) y etiquetas.
4. `activecard_search`: búsqueda normalizada sin tildes ni mayúsculas por texto plano en carpetas, mazos, tarjetas, notas, archivos de mazos y chats del Gimnasio.
5. `activecard_read_entity`: detalle completo de carpeta, mazo (con notas y archivos adjuntos), archivo de mazo, tarjeta, nota o chat del Gimnasio.
6. `activecard_get_review_history`: historial de repasos filtrado por mazo, tarjeta o fechas y su puntaje de recuerdo.
7. `activecard_apply_action`: mutación atómica validada con normalización de alias comunes (inglés/español y formato `{type, target_id, payload}`), esquemas detallados y errores orientativos (`create_folder`, `rename_folder`, `move_folder`, `delete_folder`, `create_deck`, `update_deck`, `delete_deck`, `attach_deck_file`, `delete_deck_file`, `create_card`, `update_card`, `delete_card`, `create_note`, `update_note`, `delete_note`, `update_daily_limits`).
8. `activecard_batch_actions`: hasta 50 acciones en un solo commit atómico con soporte de referencias encadenadas `$ref:<refId>`.
9. `activecard_undo_action`: revierte la mutación asociada al `undoToken` siempre que la revisión remota no haya avanzado desde otro dispositivo.
10. `activecard_create_card`: herramienta tipada para crear una tarjeta nueva (`deckId`, `front`, `back`, `source`, `starred`, `suspended`, `position`).
11. `activecard_update_card`: herramienta tipada para editar, mover, destacar o suspender/reactivar una tarjeta (`cardId`, `deckId?`, `front?`, `back?`, `starred?`, `suspended?`, `position?`) sin alterar su estado FSRS.
12. `activecard_upsert_note`: herramienta tipada para crear (`noteId` omitido) o actualizar (`noteId` provisto) una nota con vínculos a mazos, carpetas y etiquetas.
13. `activecard_update_deck_state`: herramienta tipada para pausar/reanudar (`paused`), ajustar prioridad (`priority`), renombrar, mover (`folderId`) o etiquetar un mazo.

El servidor envía `instructions` durante `initialize` y detalla en `tools/list` el contrato completo de formato:
- **LaTeX matemático/financiero:** `$...$` inline y `$$...$$` en bloque (`\frac`, `\sqrt`, `\sum`, `\boxed{}`, `\cancel{}`, `\underbrace{}`, `\angl{n}`, matrices/casos). No envolver montos de dinero (`$100`) entre signos `$`.
- **Marcas inline:** `**negrita**`, `*cursiva*`, `__subrayado__`, `==resaltado==`, `~~tachado~~`, `` `código` ``, `[[color:texto]]` (`rojo`, `naranja`, `amarillo`, `verde`, `azul`, `violeta`) y `[texto](url)`.
- **Bloques JSON ricos (`front`, `back` y `note.body`):** `paragraph`, `heading`, `quote`, `separator`, `math`, `code` (o fences Markdown ```` ```lang ````), `callout`, `link`, `bullets`, `numbered`, `toggle`, `table` y `spans`.

## Seguridad y aislamiento

- **Sin `service_role` ni contraseñas en disco:** tanto el modo remoto (OAuth 2.1) como el local usan la clave publishable de ActiveCard y verificación de acceso singleton (`public.activecard_access()`), sujetos al RLS de tu usuario en `activecard_sync`, `activecard_mcp_cache` y `activecard-private`.
- **Sin `record_review`:** el servidor MCP administra estructura, archivos adjuntos de mazos (`deck_files`), tarjetas, notas (compilando bloques JSON ricos en `front`, `back` y `note.body` mediante `compileGeneratedBack`), límites diarios, chats del Gimnasio e historial, pero los repasos FSRS siguen siendo exclusivos de la app.
- **Protección de escritura:** control de concurrencia optimista (CAS vía `activecard_commit`), validación completa con `validateDocument()`, confirmación exacta por nombre al borrar carpetas/mazos, `dryRun` y token firmado de deshacer (`activecard_undo_action`).

## Arquitectura remota en 3 piezas (USD 0/mes)

1. **Cloudflare Worker Gateway (`mcp-gateway/worker.js`)** → `https://activecard-mcp.martinvicentemendoza2007.workers.dev`
   - Sirve metadata RFC 9728 (`/.well-known/oauth-protected-resource` y `/.well-known/oauth-protected-resource/mcp`) y discovery OAuth (`/.well-known/oauth-authorization-server`).
   - Rechaza peticiones sin `Authorization: Bearer <token>` devolviendo `401 Unauthorized` con `WWW-Authenticate: Bearer realm="activecard-mcp", resource_metadata="..."`.
   - Reenvía `/mcp` al motor Edge con consumo <1 ms de CPU.
2. **Supabase Edge Function (`supabase/functions/activecard-mcp/`)**
   - Compilada con `npm run mcp:build:edge` (`mcp/src/edgeEntry.ts` → `supabase/functions/activecard-mcp/bundle.js`) reutilizando `mcp/src/tools.ts`, `mcp/src/protocol.ts` y `src/lib/*`.
   - Desplegada con `--no-verify-jwt` para soportar tokens `ES256` de OAuth 2.1 y devolver `401 WWW-Authenticate` estándar.
   - Valida cada Bearer token contra `/auth/v1/user` (usuario autenticado, no anónimo, email confirmado; soporte opcional de `MCP_ALLOWED_USER_IDS`) y `/rest/v1/rpc/activecard_access`, leyendo y escribiendo `activecard_sync`, `activecard-private` y `activecard_commit` exclusivamente bajo el token del usuario y RLS (`auth.uid()`).
   - Mantiene caché persistente por usuario bajo RLS en `public.activecard_mcp_cache` (migración `202612140001_activecard_mcp_cache.sql`: 0 lecturas a Storage en cache hit, delta sync cuando la app móvil/web avanza de revisión y actualización tras cada commit; compartida con el MCP local y también sembrable con `node mcp/dist/server.mjs warm-cache`), deduplica lecturas concurrentes en vuelo (`inFlightRead`), reintenta con cooldown compartido y backoff ante HTTP 429/5xx, firma `undoToken` por usuario con `ACTIVECARD_MCP_UNDO_SECRET` (HMAC-SHA256 Web Crypto) y calcula fechas lógicas con `MCP_DEFAULT_TZ_OFFSET_MINUTES` (`-180` ARG por defecto, o header `X-ActiveCard-Timezone-Offset`).
3. **Pantalla de consentimiento OAuth 2.1 compartida** → `https://reancla.pages.dev/oauth/consent/`
   - Reutiliza el consentimiento ya activo en el proyecto Supabase compartido (`grhgrlaltuolzlorgaeg.supabase.co`) sin tocar GitHub Pages ni modificar `Site URL` / `Authorization Path` en Supabase Dashboard.

## Modo local (`stdio`, respaldo / uso avanzado)

Usalo solo si necesitás correr el servidor localmente en vez del endpoint OAuth remoto. Ambos modos comparten exactamente el mismo motor (`createBearerActiveCardRemote` en `mcp/src/remoteAuth.ts`), la caché `public.activecard_mcp_cache`, `inFlightRead` y el backoff ante `429/5xx`.

- **Solo `refreshToken` rotatorio:** la sesión guardada en `%APPDATA%\activecard-mcp\session.json` (Windows) o `~/.config/activecard-mcp/session.json` (macOS/Linux) contiene `{ url, userId, email, refreshToken, updatedAt }`.
- **Resiliencia local:** refresh proactivo antes del vencimiento, reintento único transparente ante `401`, bloqueo por archivo (`session.json.lock` con limpieza automática de locks obsoletos) y recuperación automática si otro proceso local rotó el `refreshToken` en `session.json` (sin borrar la sesión por errores transitorios de red o `5xx`).

### Puesta en marcha local

1. Conectá tu cuenta en la app (Ajustes → Cuenta y sincronización) para confirmar que la biblioteca esté sincronizada.
2. En la carpeta del repositorio ejecutá:

```powershell
npm run mcp:build
npm run mcp:login
npm run mcp:status
npm run mcp:config -- --local
```

El snippet generado usa `"command": "node"` (portable en el PATH, sin fijar rutas de una versión específica de Node):

```json
{
  "mcpServers": {
    "activecard": {
      "command": "node",
      "args": ["<ruta-al-repo>/mcp/dist/server.mjs"]
    }
  }
}
```

Para cerrar sesión y borrar el archivo local de tokens:

```powershell
npm run mcp:logout
```

```powershell
# Recompilar el bundle Edge tras cambios en mcp/src/ o src/lib/
npm run mcp:build:edge
```
