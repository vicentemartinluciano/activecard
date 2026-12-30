import path from "node:path";
import process from "node:process";
import { createAuthenticatedClient, runCliLogin, runCliLogout, runCliStatus, runCliWarmCache } from "./auth";
import {
  type McpConfigClient,
  type McpConfigMode,
  formatMcpConfigOutput,
  resolveRemoteMcpUrl,
} from "./configSnippet";
import { createMcpServer } from "./protocol";
import { createActiveCardStore } from "./store";
import { ACTIVECARD_MCP_INSTRUCTIONS, createActiveCardTools } from "./tools";

const VALID_CLIENTS = new Set<McpConfigClient>(["all", "antigravity", "codex", "gemini"]);

function parseArgs(argv: string[]) {
  const args = argv.slice(2);
  let command = "serve";
  let sessionPath: string | undefined;
  let mode: McpConfigMode = "remote";
  let client: McpConfigClient = "all";

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h" || arg === "help") {
      command = "help";
      continue;
    }
    if (arg === "--local") {
      mode = "local";
      continue;
    }
    if (arg === "--client" && i + 1 < args.length) {
      const value = args[i + 1].trim().toLowerCase() as McpConfigClient;
      if (!VALID_CLIENTS.has(value)) {
        throw new Error(`Cliente desconocido: ${args[i + 1]}. Valores válidos: all, antigravity, codex, gemini.`);
      }
      client = value;
      i += 1;
      continue;
    }
    if (arg.startsWith("--client=")) {
      const value = arg.slice("--client=".length).trim().toLowerCase() as McpConfigClient;
      if (!VALID_CLIENTS.has(value)) {
        throw new Error(`Cliente desconocido: ${value}. Valores válidos: all, antigravity, codex, gemini.`);
      }
      client = value;
      continue;
    }
    if (arg === "--session" && i + 1 < args.length) {
      sessionPath = args[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--session=")) {
      sessionPath = arg.slice("--session=".length);
      continue;
    }
    if (
      !arg.startsWith("-") &&
      command === "serve" &&
      ["login", "logout", "status", "warm-cache", "config", "serve"].includes(arg)
    ) {
      command = arg;
      continue;
    }
    throw new Error(`Argumento desconocido: ${arg}. Usá --help para ver las opciones.`);
  }

  return { command, sessionPath, mode, client };
}

function printUsage() {
  process.stderr.write(
    [
      "ActiveCard MCP Server (remoto OAuth 2.1 recomendado / local por stdio)",
      "",
      "Uso:",
      "  node mcp/dist/server.mjs [serve] [--session <ruta>]          Inicia el servidor MCP por stdio (default).",
      "  node mcp/dist/server.mjs config [--local] [--client <tipo>]  Imprime la configuración para Antigravity, Codex o Gemini.",
      "                                                               Tipos: all (default), antigravity, codex, gemini.",
      "  node mcp/dist/server.mjs login [--session <ruta>]            Inicia sesión local con tu cuenta (sin guardar contraseña).",
      "  node mcp/dist/server.mjs status [--session <ruta>]           Verifica la sesión conectada y la revisión en Supabase.",
      "  node mcp/dist/server.mjs warm-cache [--session <ruta>]       Puebla la caché remota activecard_mcp_cache.",
      "  node mcp/dist/server.mjs logout [--session <ruta>]           Cierra sesión y borra el archivo de sesión.",
      "",
      "Variables opcionales:",
      "  ACTIVECARD_MCP_URL        URL remota del endpoint MCP (por defecto el Cloudflare Worker de ActiveCard).",
      "  ACTIVECARD_SESSION_PATH   Ruta al archivo de sesión (para usar otro perfil).",
      "  ACTIVECARD_SUPABASE_URL   URL HTTPS del proyecto Supabase (opcional; usa ActiveCard por defecto).",
      "  ACTIVECARD_SUPABASE_KEY   Clave publishable/anon de Supabase (nunca service_role).",
      "  ACTIVECARD_REFRESH_TOKEN  Refresh token directo en memoria/env (entornos headless).",
      "",
    ].join("\n")
  );
}

async function main() {
  const { command, sessionPath, mode, client } = parseArgs(process.argv);

  if (command === "help") {
    printUsage();
    return;
  }
  if (command === "config") {
    const serverEntryPath = process.argv[1] ? path.resolve(process.argv[1]) : path.resolve("mcp/dist/server.mjs");
    process.stdout.write(
      formatMcpConfigOutput({
        remoteUrl: resolveRemoteMcpUrl(process.env),
        serverEntryPath,
        mode,
        client,
      })
    );
    return;
  }
  if (command === "login") {
    await runCliLogin({ sessionPath });
    return;
  }
  if (command === "logout") {
    await runCliLogout({ sessionPath });
    return;
  }
  if (command === "status") {
    await runCliStatus({ sessionPath });
    return;
  }
  if (command === "warm-cache") {
    await runCliWarmCache({ sessionPath });
    return;
  }

  const store = createActiveCardStore({
    async resolveRemote() {
      const auth = await createAuthenticatedClient({ sessionPath, requireSession: true });
      return auth.remote;
    },
  });
  const tools = createActiveCardTools(store);
  const server = createMcpServer({
    tools,
    instructions: ACTIVECARD_MCP_INSTRUCTIONS,
    onError(error) {
      const msg = error instanceof Error ? error.stack || error.message : String(error);
      process.stderr.write(`[activecard-mcp] ${msg}\n`);
    },
  });

  const stop = server.serveStdio({ input: process.stdin, output: process.stdout });
  const shutdown = () => {
    stop();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  const msg = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[activecard-mcp] Error: ${msg}\n`);
  process.exitCode = 1;
});
