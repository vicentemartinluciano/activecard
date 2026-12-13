const DEFAULT_PUBLIC_ORIGIN = "https://activecard-mcp.martinvicentemendoza2007.workers.dev";
const DEFAULT_SUPABASE_URL = "https://grhgrlaltuolzlorgaeg.supabase.co";
const DEFAULT_EDGE_FUNCTION_URL = "https://grhgrlaltuolzlorgaeg.supabase.co/functions/v1/activecard-mcp";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, X-ActiveCard-Timezone-Offset",
    "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id, MCP-Protocol-Version",
  };
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(),
      ...extraHeaders,
    },
  });
}

function extractBearerToken(headerValue) {
  if (!headerValue || typeof headerValue !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match ? match[1] : null;
}

function trimTrailingSlashes(url) {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "");
}

function createGatewayHandler(config = {}) {
  const publicOrigin = trimTrailingSlashes(config.publicOrigin || DEFAULT_PUBLIC_ORIGIN);
  const supabaseUrl = trimTrailingSlashes(config.supabaseUrl || DEFAULT_SUPABASE_URL);
  const edgeFunctionUrl = trimTrailingSlashes(config.edgeFunctionUrl || DEFAULT_EDGE_FUNCTION_URL);
  const fetcher = config.fetchImpl || fetch;
  const logFn = config.log || ((entry) => console.log(JSON.stringify(entry)));

  const resourceMetadataUrl = `${publicOrigin}/.well-known/oauth-protected-resource/mcp`;
  const authServerIssuer = `${supabaseUrl}/auth/v1`;

  return async function handleGatewayRequest(request) {
    const started = Date.now();
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const path = url.pathname;

    const finish = (response) => {
      logFn({
        event: "gateway_request",
        method,
        path,
        status: response.status,
        durationMs: Date.now() - started,
      });
      return response;
    };

    if (method === "OPTIONS") {
      return finish(
        new Response(null, {
          status: 204,
          headers: corsHeaders(),
        })
      );
    }

    if (method === "GET" && path === "/") {
      return finish(
        jsonResponse({
          service: "activecard-mcp-gateway",
          mcp_endpoint: `${publicOrigin}/mcp`,
          health: `${publicOrigin}/health`,
          protected_resource_metadata: resourceMetadataUrl,
          authorization_server: authServerIssuer,
        })
      );
    }

    if (method === "GET" && path === "/health") {
      const result = {
        ok: true,
        service: "activecard-mcp-gateway",
        mcpEndpoint: `${publicOrigin}/mcp`,
        protectedResourceMetadata: resourceMetadataUrl,
      };
      if (url.searchParams.get("upstream") === "1") {
        try {
          const upstreamRes = await fetcher(`${edgeFunctionUrl}/health`, { method: "GET" });
          const upstreamBody = await upstreamRes.json().catch(() => null);
          result.upstream = {
            ok: upstreamRes.ok && Boolean(upstreamBody?.ok),
            status: upstreamRes.status,
            ...(upstreamBody && typeof upstreamBody === "object" ? upstreamBody : {}),
          };
          if (!result.upstream.ok) result.ok = false;
        } catch {
          result.ok = false;
          result.upstream = { ok: false, status: 503, error: "upstream_unreachable" };
        }
      }
      return finish(jsonResponse(result, result.ok ? 200 : 503));
    }

    if (
      method === "GET" &&
      (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp")
    ) {
      return finish(
        jsonResponse(
          {
            resource: `${publicOrigin}/mcp`,
            authorization_servers: [authServerIssuer],
            bearer_methods_supported: ["header"],
            scopes_supported: ["openid", "email", "profile"],
          },
          200,
          { "Cache-Control": "public, max-age=300" }
        )
      );
    }

    if (
      method === "GET" &&
      (path === "/.well-known/oauth-authorization-server" ||
        path === "/.well-known/oauth-authorization-server/auth/v1" ||
        path === "/.well-known/openid-configuration")
    ) {
      const targetUrl =
        path === "/.well-known/openid-configuration"
          ? `${supabaseUrl}/auth/v1/.well-known/openid-configuration`
          : `${supabaseUrl}/.well-known/oauth-authorization-server/auth/v1`;
      try {
        const upstream = await fetcher(targetUrl, { method: "GET" });
        if (!upstream.ok) {
          return finish(
            jsonResponse(
              {
                error: "oauth_server_not_ready",
                message: "El servidor OAuth 2.1 de Supabase aún no está habilitado en Authentication -> OAuth Server.",
                upstreamStatus: upstream.status,
              },
              503
            )
          );
        }
        const metadata = await upstream.json();
        return finish(jsonResponse(metadata, 200, { "Cache-Control": "public, max-age=300" }));
      } catch {
        return finish(
          jsonResponse(
            {
              error: "oauth_discovery_unavailable",
              message: "No pude consultar los metadatos OAuth 2.1 de Supabase.",
            },
            503
          )
        );
      }
    }

    if (path === "/mcp") {
      if (method !== "POST" && method !== "GET" && method !== "DELETE") {
        return finish(
          jsonResponse({ error: "method_not_allowed", message: "Método no permitido en /mcp." }, 405, {
            Allow: "GET, POST, DELETE, OPTIONS",
          })
        );
      }

      const token = extractBearerToken(request.headers.get("Authorization"));
      if (!token) {
        return finish(
          jsonResponse(
            {
              error: "unauthorized",
              message: "Autenticación Bearer OAuth 2.1 requerida para acceder a ActiveCard MCP.",
            },
            401,
            {
              "WWW-Authenticate": `Bearer realm="activecard-mcp", resource_metadata="${resourceMetadataUrl}"`,
            }
          )
        );
      }

      const forwardHeaders = new Headers();
      for (const headerName of [
        "Authorization",
        "Content-Type",
        "Accept",
        "MCP-Protocol-Version",
        "Mcp-Session-Id",
        "X-ActiveCard-Timezone-Offset",
      ]) {
        const val = request.headers.get(headerName);
        if (val) forwardHeaders.set(headerName, val);
      }
      forwardHeaders.set("X-ActiveCard-Resource-Metadata", resourceMetadataUrl);

      let upstreamRes;
      try {
        upstreamRes = await fetcher(edgeFunctionUrl, {
          method,
          headers: forwardHeaders,
          ...(method === "POST" ? { body: request.body } : {}),
        });
      } catch {
        return finish(
          jsonResponse(
            {
              error: "upstream_unavailable",
              message: "No pude comunicarme con el motor MCP de ActiveCard.",
            },
            502
          )
        );
      }

      const outHeaders = new Headers();
      for (const headerName of [
        "Content-Type",
        "MCP-Protocol-Version",
        "Mcp-Session-Id",
        "Allow",
        "WWW-Authenticate",
      ]) {
        const val = upstreamRes.headers.get(headerName);
        if (val) outHeaders.set(headerName, val);
      }
      outHeaders.set("Cache-Control", "no-store");
      for (const [k, v] of Object.entries(corsHeaders())) {
        outHeaders.set(k, v);
      }
      if (upstreamRes.status === 401 && !outHeaders.has("WWW-Authenticate")) {
        outHeaders.set(
          "WWW-Authenticate",
          `Bearer realm="activecard-mcp", error="invalid_token", resource_metadata="${resourceMetadataUrl}"`
        );
      }

      return finish(
        new Response(upstreamRes.body, {
          status: upstreamRes.status,
          headers: outHeaders,
        })
      );
    }

    return finish(jsonResponse({ error: "not_found", message: "Ruta no encontrada." }, 404));
  };
}

export default {
  fetch(request, env) {
    const handler = createGatewayHandler({
      publicOrigin: env?.PUBLIC_ORIGIN,
      supabaseUrl: env?.SUPABASE_URL,
      edgeFunctionUrl: env?.EDGE_FUNCTION_URL,
    });
    return handler(request);
  },
};

export { createGatewayHandler };
