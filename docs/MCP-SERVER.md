# Servidor MCP local de ActiveCard (`mcp/`)

ActiveCard incluye un servidor Model Context Protocol (`stdio`, JSON-RPC 2.0) para que un agente local (Claude Desktop, Codex, Cursor, Antigravity, etc.) consulte y organice tu biblioteca sincronizada usando exactamente el mismo contrato de cuenta privada que la app móvil y web.

## Seguridad y aislamiento

- **Sin `service_role` ni contraseñas en disco:** autenticás por Supabase Auth (`email` + contraseña interactiva en consola) con la clave publishable de ActiveCard y verificación de acceso singleton (`public.activecard_access()`), sujeto al RLS de tu usuario en `activecard_sync` y `activecard-private`.
- **Solo `refreshToken` rotatorio:** la sesión guardada en `%APPDATA%\activecard-mcp\session.json` (Windows) o `~/.config/activecard-mcp/session.json` (macOS/Linux) contiene `{ url, userId, email, refreshToken, updatedAt }`.
- **Sin `record_review`:** el servidor MCP administra estructura, archivos adjuntos de mazos (`deck_files`), tarjetas, notas (compilando bloques JSON ricos en `front`, `back` y `note.body` mediante `compileGeneratedBack`), límites diarios, chats del Gimnasio e historial, pero los repasos FSRS siguen siendo exclusivos de la app.
- **Protección de escritura:** control de concurrencia optimista (CAS vía `activecard_commit`), validación completa con `validateDocument()`, confirmación exacta por nombre al borrar carpetas/mazos, `dryRun` y token firmado de deshacer (`activecard_undo_action`).

## Puesta en marcha

1. Conectá tu cuenta en la app (Ajustes → Cuenta y sincronización) para confirmar que la biblioteca esté sincronizada.
2. En la carpeta del repositorio ejecutá:

```powershell
npm run mcp:build
npm run mcp:login
npm run mcp:status
```

Para cerrar sesión y borrar el archivo local de tokens:

```powershell
npm run mcp:logout
```

## Configuración `mcpServers`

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

El servidor envía `instructions` durante `initialize` y detalla en `tools/list` el contrato completo de formato:
- **LaTeX matemático/financiero:** `$...$` inline y `$$...$$` en bloque (`\frac`, `\sqrt`, `\sum`, `\boxed{}`, `\cancel{}`, `\underbrace{}`, `\angl{n}`, matrices/casos). No envolver montos de dinero (`$100`) entre signos `$`.
- **Marcas inline:** `**negrita**`, `*cursiva*`, `__subrayado__`, `==resaltado==`, `~~tachado~~`, `` `código` ``, `[[color:texto]]` (`rojo`, `naranja`, `amarillo`, `verde`, `azul`, `violeta`) y `[texto](url)`.
- **Bloques JSON ricos (`front`, `back` y `note.body`):** `paragraph`, `heading`, `quote`, `separator`, `math`, `code` (o fences Markdown ```` ```lang ````), `callout`, `link`, `bullets`, `numbered`, `toggle`, `table` y `spans`.

## Herramientas expuestas (9)

1. `activecard_account_status`: cuenta conectada, revisión actual, límites diarios y conteos generales (incluye `deckFiles`).
2. `activecard_get_overview`: progreso diario según prioridades y topes, racha, puntaje de recuerdo a 30 días y tarjetas con más fallos.
3. `activecard_list_library`: listado filtrable de carpetas (con ruta jerárquica), mazos, tarjetas, notas, archivos de mazos (`deck_files`), chats del Gimnasio (`gym_chats`) y etiquetas.
4. `activecard_search`: búsqueda normalizada sin tildes ni mayúsculas por texto plano en carpetas, mazos, tarjetas, notas, archivos de mazos y chats del Gimnasio.
5. `activecard_read_entity`: detalle completo de carpeta, mazo (con notas y archivos adjuntos), archivo de mazo, tarjeta, nota o chat del Gimnasio.
6. `activecard_get_review_history`: historial de repasos filtrado por mazo, tarjeta o fechas y su puntaje de recuerdo.
7. `activecard_apply_action`: mutación atómica validada (`create_folder`, `rename_folder`, `move_folder`, `delete_folder`, `create_deck`, `update_deck`, `delete_deck`, `attach_deck_file`, `delete_deck_file`, `create_card`, `update_card`, `delete_card`, `create_note`, `update_note`, `delete_note`, `update_daily_limits`).
8. `activecard_batch_actions`: hasta 50 acciones en un solo commit atómico con soporte de referencias encadenadas `$ref:<refId>`.
9. `activecard_undo_action`: revierte la mutación asociada al `undoToken` siempre que la revisión remota no haya avanzado desde otro dispositivo.

## MCP Remoto (Streamable HTTP + OAuth 2.1 + RLS)

Para clientes web/móviles como **Gemini** (conector MCP personalizado por HTTPS), ActiveCard expone exactamente las mismas 9 herramientas y validaciones mediante transporte **Streamable HTTP** protegido con **Supabase Auth OAuth 2.1** y **Postgres RLS**.

### Arquitectura en 3 piezas (USD 0/mes)

1. **Cloudflare Worker Gateway (`mcp-gateway/worker.js`)** → `https://activecard-mcp.martinvicentemendoza2007.workers.dev`
   - Sirve metadata RFC 9728 (`/.well-known/oauth-protected-resource` y `/.well-known/oauth-protected-resource/mcp`) y discovery OAuth (`/.well-known/oauth-authorization-server`).
   - Rechaza peticiones sin `Authorization: Bearer <token>` devolviendo `401 Unauthorized` con `WWW-Authenticate: Bearer realm="activecard-mcp", resource_metadata="..."`.
   - Reenvía `/mcp` al motor Edge con consumo <1 ms de CPU.
2. **Supabase Edge Function (`supabase/functions/activecard-mcp/`)**
   - Compilada con `npm run mcp:build:edge` (`mcp/src/edgeEntry.ts` → `supabase/functions/activecard-mcp/bundle.js`) reutilizando `mcp/src/tools.ts`, `mcp/src/protocol.ts` y `src/lib/*`.
   - Desplegada con `--no-verify-jwt` para soportar tokens `ES256` de OAuth 2.1 y devolver `401 WWW-Authenticate` estándar.
   - Valida cada Bearer token contra `/auth/v1/user` (usuario autenticado, no anónimo, email confirmado; soporte opcional de `MCP_ALLOWED_USER_IDS`) y `/rest/v1/rpc/activecard_access`, leyendo y escribiendo `activecard_sync`, `activecard-private` y `activecard_commit` exclusivamente bajo el token del usuario y RLS (`auth.uid()`).
   - Mantiene caché cálida por `userId` dentro del isolate (verificando `revision` y SHA-256 de blobs con concurrencia 16 en frío), firma `undoToken` por usuario con `ACTIVECARD_MCP_UNDO_SECRET` (HMAC-SHA256 Web Crypto) y calcula fechas lógicas con `MCP_DEFAULT_TZ_OFFSET_MINUTES` (`-180` ARG por defecto, o header `X-ActiveCard-Timezone-Offset`).
3. **Pantalla de consentimiento OAuth 2.1 compartida** → `https://reancla.pages.dev/oauth/consent/`
   - Reutiliza el consentimiento ya activo en el proyecto Supabase compartido (`grhgrlaltuolzlorgaeg.supabase.co`) sin tocar GitHub Pages ni modificar `Site URL` / `Authorization Path` en Supabase Dashboard.

### Conexión en Gemini

- **URL del servidor de MCP:** `https://activecard-mcp.martinvicentemendoza2007.workers.dev/mcp`
- **ID de cliente / Secreto del cliente:** dejar vacío si usa registro dinámico (DCR).

```powershell
# Recompilar el bundle Edge tras cambios en mcp/src/ o src/lib/
npm run mcp:build:edge
```
