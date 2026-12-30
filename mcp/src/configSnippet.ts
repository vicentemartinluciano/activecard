export const DEFAULT_REMOTE_MCP_URL = "https://activecard-mcp.martinvicentemendoza2007.workers.dev/mcp";

export type McpConfigMode = "remote" | "local";
export type McpConfigClient = "all" | "antigravity" | "codex" | "gemini";

export interface McpClientConfigs {
  mode: McpConfigMode;
  remoteUrl: string;
  serverEntryPath: string;
  antigravity: {
    mcpServers: {
      activecard:
        | { serverUrl: string }
        | { command: "node"; args: [string] };
    };
  };
  codexToml: string;
  gemini: {
    url: string;
    clientId: string;
    clientSecret: string;
  };
}

export function resolveRemoteMcpUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = env.ACTIVECARD_MCP_URL?.trim();
  return raw || DEFAULT_REMOTE_MCP_URL;
}

export function buildMcpClientConfigs(options: {
  remoteUrl?: string;
  serverEntryPath?: string;
  mode?: McpConfigMode;
} = {}): McpClientConfigs {
  const mode: McpConfigMode = options.mode === "local" ? "local" : "remote";
  const remoteUrl = options.remoteUrl?.trim() || DEFAULT_REMOTE_MCP_URL;
  const serverEntryPath = options.serverEntryPath?.trim() || "mcp/dist/server.mjs";

  if (mode === "local") {
    return {
      mode,
      remoteUrl,
      serverEntryPath,
      antigravity: {
        mcpServers: {
          activecard: {
            command: "node",
            args: [serverEntryPath],
          },
        },
      },
      codexToml: [
        "[mcp_servers.activecard]",
        'command = "node"',
        `args = [${JSON.stringify(serverEntryPath)}]`,
        "startup_timeout_sec = 60",
      ].join("\n"),
      gemini: {
        url: remoteUrl,
        clientId: "",
        clientSecret: "",
      },
    };
  }

  return {
    mode,
    remoteUrl,
    serverEntryPath,
    antigravity: {
      mcpServers: {
        activecard: {
          serverUrl: remoteUrl,
        },
      },
    },
    codexToml: ["[mcp_servers.activecard]", `url = ${JSON.stringify(remoteUrl)}`].join("\n"),
    gemini: {
      url: remoteUrl,
      clientId: "",
      clientSecret: "",
    },
  };
}

export function formatMcpConfigOutput(options: {
  remoteUrl?: string;
  serverEntryPath?: string;
  mode?: McpConfigMode;
  client?: McpConfigClient;
} = {}): string {
  const client: McpConfigClient = options.client || "all";
  const configs = buildMcpClientConfigs(options);
  const sections: string[] = [];

  if (client === "all" || client === "antigravity") {
    sections.push(
      [
        `# Antigravity (mcp_config.json - modo ${configs.mode})`,
        JSON.stringify(configs.antigravity, null, 2),
      ].join("\n")
    );
  }

  if (client === "all" || client === "codex") {
    sections.push(
      [
        `# Codex (~/.codex/config.toml - modo ${configs.mode})`,
        configs.codexToml,
      ].join("\n")
    );
  }

  if (configs.mode === "remote" && (client === "all" || client === "gemini")) {
    sections.push(
      [
        "# Gemini / clientes OAuth 2.1 con registro dinámico (DCR)",
        `URL del servidor MCP: ${configs.gemini.url}`,
        "Client ID: (dejar vacío)",
        "Client Secret: (dejar vacío)",
      ].join("\n")
    );
  } else if (configs.mode === "local" && client === "gemini") {
    sections.push(
      [
        "# Gemini requiere conexión remota HTTPS (no soporta stdio local)",
        `URL del servidor MCP: ${configs.gemini.url}`,
      ].join("\n")
    );
  }

  return sections.join("\n\n") + "\n";
}
