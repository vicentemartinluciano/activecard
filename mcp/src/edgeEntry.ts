import { PUBLIC_KEY, SYNC_URL } from "../../src/lib/syncRemote";
import { createMcpHttpHandler } from "./http";
import { parseAllowedUserIds, validateRemoteSyncConfig } from "./remoteAuth";

const DEFAULT_RESOURCE_METADATA_URL =
  "https://activecard-mcp.martinvicentemendoza2007.workers.dev/.well-known/oauth-protected-resource/mcp";

function parseDefaultTzOffset(raw?: string): number {
  if (!raw || !/^-?\d+$/.test(raw.trim())) return -180;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(parsed) && parsed >= -720 && parsed <= 840 ? parsed : -180;
}

export function createEdgeHandler(env: Record<string, string | undefined> = {}) {
  const config = validateRemoteSyncConfig({
    url: env.ACTIVECARD_SUPABASE_URL?.trim() || SYNC_URL,
    publicKey: env.ACTIVECARD_SUPABASE_KEY?.trim() || PUBLIC_KEY,
  });

  const resourceMetadataUrl = env.MCP_RESOURCE_METADATA_URL?.trim() || DEFAULT_RESOURCE_METADATA_URL;
  const allowedUserIds = parseAllowedUserIds(env.MCP_ALLOWED_USER_IDS);
  const undoSecret = env.ACTIVECARD_MCP_UNDO_SECRET?.trim() || env.MCP_UNDO_SECRET?.trim() || "";
  const defaultTzOffsetMinutes = parseDefaultTzOffset(env.MCP_DEFAULT_TZ_OFFSET_MINUTES);

  return createMcpHttpHandler({
    config,
    resourceMetadataUrl,
    allowedUserIds,
    undoSecret,
    defaultTzOffsetMinutes,
    onLog(entry) {
      console.log(JSON.stringify(entry));
    },
  });
}
