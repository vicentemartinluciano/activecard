import { createMcpServer } from "./protocol";
import {
  RemoteAuthError,
  type RemoteSyncConfig,
  type RemoteUserCache,
  createBearerActiveCardRemote,
  createRemoteUserCache,
  derivePerUserUndoKey,
  verifyBearerUser,
} from "./remoteAuth";
import { type UndoEntry, createActiveCardStore } from "./store";
import { ACTIVECARD_MCP_INSTRUCTIONS, MCP_TOOL_COUNT, createActiveCardTools } from "./tools";

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_WARM_USERS = 8;
const MAX_UNDO_ENTRIES_PER_USER = 10;
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const DEFAULT_GATEWAY_ORIGIN = "https://activecard-mcp.martinvicentemendoza2007.workers.dev";

const textEncoder = new TextEncoder();

function randomFallbackHex(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function buildCorsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-ActiveCard-Timezone-Offset",
    "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, MCP-Protocol-Version",
  };
}

function jsonResponse(body: unknown, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(),
      ...extraHeaders,
    },
  });
}

function extractBearerToken(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match ? match[1] : null;
}

function resolveResourceMetadataUrl(request: Request, fallbackUrl: string, allowedUrls?: Set<string>): string {
  const candidate = request.headers.get("X-ActiveCard-Resource-Metadata")?.trim();
  if (!candidate) return fallbackUrl;
  if (candidate === fallbackUrl || allowedUrls?.has(candidate)) return candidate;
  if (candidate.startsWith(`${DEFAULT_GATEWAY_ORIGIN}/`) && !/\s|"/.test(candidate)) {
    return candidate;
  }
  return fallbackUrl;
}

function resolveTimezoneOffset(request: Request, defaultOffset: number): number {
  const raw = request.headers.get("X-ActiveCard-Timezone-Offset")?.trim();
  if (!raw || !/^-?\d+$/.test(raw)) return defaultOffset;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < -720 || parsed > 840) return defaultOffset;
  return parsed;
}

function negotiateHeaderVersion(request: Request, rpcResult: unknown): string {
  if (
    rpcResult &&
    typeof rpcResult === "object" &&
    !Array.isArray(rpcResult) &&
    "result" in rpcResult &&
    rpcResult.result &&
    typeof rpcResult.result === "object" &&
    "protocolVersion" in rpcResult.result &&
    typeof (rpcResult.result as { protocolVersion?: unknown }).protocolVersion === "string"
  ) {
    return (rpcResult.result as { protocolVersion: string }).protocolVersion;
  }
  const reqVer = request.headers.get("MCP-Protocol-Version")?.trim();
  if (reqVer && /^[\w.-]{4,32}$/.test(reqVer)) return reqVer;
  return DEFAULT_PROTOCOL_VERSION;
}

function getOrCreateBounded<T>(map: Map<string, T>, key: string, factory: () => T): T {
  const existing = map.get(key);
  if (existing) {
    map.delete(key);
    map.set(key, existing);
    return existing;
  }
  const created = factory();
  map.set(key, created);
  while (map.size > MAX_WARM_USERS) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
  return created;
}

export interface McpHttpHandlerOptions {
  config: RemoteSyncConfig;
  resourceMetadataUrl: string;
  allowedResourceMetadataUrls?: Set<string>;
  allowedUserIds?: Set<string>;
  undoSecret?: string;
  defaultTzOffsetMinutes?: number;
  readConcurrency?: number;
  retryBaseDelayMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  onLog?: (entry: { event: string; method: string; path: string; status: number; durationMs: number }) => void;
}

export function createMcpHttpHandler(options: McpHttpHandlerOptions) {
  const {
    config,
    resourceMetadataUrl,
    allowedResourceMetadataUrls,
    allowedUserIds,
    undoSecret,
    defaultTzOffsetMinutes = -180,
    readConcurrency,
    retryBaseDelayMs,
    fetchImpl,
    now = () => Date.now(),
    onLog,
  } = options;

  const trimmedSecret = undoSecret?.trim() || "";
  const hasPersistentUndoSecret = trimmedSecret.length >= 16;
  const ephemeralUndoKey = randomFallbackHex(32);

  // Cachés cálidas acotadas dentro del isolate y estrictamente particionadas por userId.
  const userCaches = new Map<string, RemoteUserCache>();
  const undoHistories = new Map<string, Map<string, UndoEntry>>();

  return async function handleMcpHttpRequest(request: Request): Promise<Response> {
    const started = Date.now();
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    const finish = (response: Response): Response => {
      onLog?.({
        event: "mcp_http_request",
        method,
        path: url.pathname,
        status: response.status,
        durationMs: Date.now() - started,
      });
      return response;
    };

    if (method === "OPTIONS") {
      return finish(
        new Response(null, {
          status: 204,
          headers: buildCorsHeaders(),
        })
      );
    }

    if (method === "GET") {
      if (url.pathname === "/health" || url.pathname.endsWith("/health")) {
        return finish(
          jsonResponse(
            {
              ok: true,
              service: "activecard-mcp-edge",
              protocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
              tools: MCP_TOOL_COUNT,
              authMode: "supabase-oauth-2.1-rls",
              allowlistActive: Boolean(allowedUserIds && allowedUserIds.size > 0),
              undoPersistence: hasPersistentUndoSecret ? "secret" : "ephemeral",
              defaultTzOffsetMinutes,
            },
            200
          )
        );
      }

      return finish(
        jsonResponse({ error: "Method Not Allowed. Usá POST para mensajes JSON-RPC MCP." }, 405, {
          Allow: "POST, DELETE, OPTIONS",
        })
      );
    }

    if (method === "DELETE") {
      return finish(
        new Response(null, {
          status: 204,
          headers: {
            "Cache-Control": "no-store",
            ...buildCorsHeaders(),
          },
        })
      );
    }

    if (method !== "POST") {
      return finish(jsonResponse({ error: "Method Not Allowed" }, 405, { Allow: "POST, DELETE, OPTIONS" }));
    }

    const effectiveResourceMetadataUrl = resolveResourceMetadataUrl(
      request,
      resourceMetadataUrl,
      allowedResourceMetadataUrls
    );
    const token = extractBearerToken(request.headers.get("Authorization"));
    if (!token) {
      return finish(
        jsonResponse(
          {
            error: "unauthorized",
            message: "Se requiere autenticación Bearer OAuth 2.1.",
          },
          401,
          {
            "WWW-Authenticate": `Bearer realm="activecard-mcp", resource_metadata="${effectiveResourceMetadataUrl}"`,
          }
        )
      );
    }

    const contentType = request.headers.get("Content-Type")?.toLowerCase() || "";
    if (!contentType.includes("application/json")) {
      return finish(
        jsonResponse({ error: "unsupported_media_type", message: "Content-Type debe incluir application/json." }, 415)
      );
    }

    const rawBody = await request.text();
    if (textEncoder.encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return finish(
        jsonResponse({ error: "payload_too_large", message: "El cuerpo supera el límite permitido (1 MB)." }, 413)
      );
    }

    let user: { userId: string; email: string };
    try {
      user = await verifyBearerUser({
        token,
        config,
        allowedUserIds,
        fetchImpl,
      });
    } catch (error) {
      if (error instanceof RemoteAuthError) {
        const extra: Record<string, string> =
          error.status === 401
            ? {
                "WWW-Authenticate": `Bearer realm="activecard-mcp", error="invalid_token", resource_metadata="${effectiveResourceMetadataUrl}"`,
              }
            : {};
        return finish(
          jsonResponse(
            {
              error: error.status === 401 ? "invalid_token" : error.status === 403 ? "forbidden" : "auth_unavailable",
              message: error.message,
            },
            error.status,
            extra
          )
        );
      }
      return finish(jsonResponse({ error: "auth_unavailable", message: "Error validando autenticación." }, 503));
    }

    const tzOffsetMinutes = resolveTimezoneOffset(request, defaultTzOffsetMinutes);
    const undoKey = hasPersistentUndoSecret
      ? await derivePerUserUndoKey(trimmedSecret, user.userId)
      : ephemeralUndoKey;
    const userCache = getOrCreateBounded(userCaches, user.userId, createRemoteUserCache);
    const undoHistory = getOrCreateBounded(undoHistories, user.userId, () => new Map<string, UndoEntry>());

    const remote = createBearerActiveCardRemote({
      config,
      accessToken: token,
      userId: user.userId,
      email: user.email,
      fetchImpl,
      concurrency: readConcurrency,
      retryBaseDelayMs,
      userCache,
    });
    const store = createActiveCardStore({
      remote,
      undoKey,
      tzOffsetMinutes,
      undoHistory,
      maxUndoEntries: MAX_UNDO_ENTRIES_PER_USER,
      now,
    });
    const tools = createActiveCardTools(store);
    const server = createMcpServer({
      tools,
      instructions: ACTIVECARD_MCP_INSTRUCTIONS,
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      onError(err) {
        const msg = err instanceof Error ? err.message : String(err);
        onLog?.({
          event: `mcp_tool_error:${msg.slice(0, 120)}`,
          method,
          path: url.pathname,
          status: 500,
          durationMs: Date.now() - started,
        });
      },
    });

    const rpcResult = await server.handleRawText(rawBody);
    const protocolHeader = negotiateHeaderVersion(request, rpcResult);

    if (rpcResult === null) {
      return finish(
        new Response(null, {
          status: 202,
          headers: {
            "Cache-Control": "no-store",
            "MCP-Protocol-Version": protocolHeader,
            ...buildCorsHeaders(),
          },
        })
      );
    }

    return finish(
      jsonResponse(rpcResult, 200, {
        "MCP-Protocol-Version": protocolHeader,
      })
    );
  };
}
