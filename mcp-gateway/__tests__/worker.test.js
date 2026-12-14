/** @jest-environment node */
import { createGatewayHandler } from "../worker";

describe("ActiveCard MCP Cloudflare Worker Gateway", () => {
  const publicOrigin = "https://activecard-mcp.martinvicentemendoza2007.workers.dev";
  const supabaseUrl = "https://grhgrlaltuolzlorgaeg.supabase.co";
  const edgeFunctionUrl = `${supabaseUrl}/functions/v1/activecard-mcp`;

  test("expone RFC 9728 protected resource metadata, root info, health y CORS", async () => {
    const logs = [];
    const handler = createGatewayHandler({
      publicOrigin,
      supabaseUrl,
      edgeFunctionUrl,
      log: (entry) => logs.push(entry),
      fetchImpl: async (url) => {
        if (url === `${edgeFunctionUrl}/health`) {
          return new Response(JSON.stringify({ ok: true, tools: 13 }), { status: 200 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      },
    });

    const rootRes = await handler(new Request(`${publicOrigin}/`));
    expect(rootRes.status).toBe(200);
    expect(await rootRes.json()).toMatchObject({
      service: "activecard-mcp-gateway",
      mcp_endpoint: `${publicOrigin}/mcp`,
    });

    const meta1 = await handler(new Request(`${publicOrigin}/.well-known/oauth-protected-resource`));
    expect(meta1.status).toBe(200);
    expect(await meta1.json()).toEqual({
      resource: `${publicOrigin}/mcp`,
      authorization_servers: [`${supabaseUrl}/auth/v1`],
      bearer_methods_supported: ["header"],
      scopes_supported: ["openid", "email", "profile"],
    });

    const meta2 = await handler(new Request(`${publicOrigin}/.well-known/oauth-protected-resource/mcp`));
    expect(meta2.status).toBe(200);
    expect((await meta2.json()).resource).toBe(`${publicOrigin}/mcp`);

    const health = await handler(new Request(`${publicOrigin}/health?upstream=1`));
    expect(health.status).toBe(200);
    const healthJson = await health.json();
    expect(healthJson.ok).toBe(true);
    expect(healthJson.upstream.tools).toBe(13);

    const opt = await handler(new Request(`${publicOrigin}/mcp`, { method: "OPTIONS" }));
    expect(opt.status).toBe(204);
    expect(opt.headers.get("Access-Control-Expose-Headers")).toContain("WWW-Authenticate");
    expect(opt.headers.get("Access-Control-Allow-Headers")).toContain("X-ActiveCard-Timezone-Offset");
    expect(logs.length).toBe(5);
  });

  test("rechaza /mcp sin Bearer con 401 WWW-Authenticate y reenvía con Bearer preservando headers", async () => {
    const captured = [];
    const handler = createGatewayHandler({
      publicOrigin,
      supabaseUrl,
      edgeFunctionUrl,
      log: () => {},
      fetchImpl: async (url, init) => {
        captured.push({ url, method: init.method, headers: init.headers });
        if (init.headers.get("Authorization") === "Bearer expired") {
          return new Response(JSON.stringify({ error: "invalid_token" }), { status: 401 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "MCP-Protocol-Version": "2025-06-18",
          },
        });
      },
    });

    const unauth = await handler(
      new Request(`${publicOrigin}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      })
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toBe(
      `Bearer realm="activecard-mcp", resource_metadata="${publicOrigin}/.well-known/oauth-protected-resource/mcp"`
    );
    expect(captured).toHaveLength(0);

    const ok = await handler(
      new Request(`${publicOrigin}/mcp`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-jwt",
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2025-06-18",
          "X-ActiveCard-Timezone-Offset": "-180",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      })
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("MCP-Protocol-Version")).toBe("2025-06-18");
    expect(captured[0].url).toBe(edgeFunctionUrl);
    expect(captured[0].headers.get("X-ActiveCard-Timezone-Offset")).toBe("-180");
    expect(captured[0].headers.get("X-ActiveCard-Resource-Metadata")).toBe(
      `${publicOrigin}/.well-known/oauth-protected-resource/mcp`
    );

    const expired = await handler(
      new Request(`${publicOrigin}/mcp`, {
        method: "POST",
        headers: { Authorization: "Bearer expired", "Content-Type": "application/json" },
        body: "{}",
      })
    );
    expect(expired.status).toBe(401);
    expect(expired.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  test("proxy oauth-authorization-server devuelve metadata o 503 si Supabase OAuth no responde", async () => {
    let mode = "disabled";
    const handler = createGatewayHandler({
      publicOrigin,
      supabaseUrl,
      edgeFunctionUrl,
      log: () => {},
      fetchImpl: async (url) => {
        expect(url).toBe(`${supabaseUrl}/.well-known/oauth-authorization-server/auth/v1`);
        if (mode === "disabled") {
          return new Response(JSON.stringify({ message: "not enabled" }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            issuer: `${supabaseUrl}/auth/v1`,
            authorization_endpoint: `${supabaseUrl}/auth/v1/oauth/authorize`,
            token_endpoint: `${supabaseUrl}/auth/v1/oauth/token`,
            registration_endpoint: `${supabaseUrl}/auth/v1/oauth/clients/register`,
          }),
          { status: 200 }
        );
      },
    });

    const disabledRes = await handler(new Request(`${publicOrigin}/.well-known/oauth-authorization-server`));
    expect(disabledRes.status).toBe(503);

    mode = "enabled";
    const enabledRes = await handler(new Request(`${publicOrigin}/.well-known/oauth-authorization-server`));
    expect(enabledRes.status).toBe(200);
    expect((await enabledRes.json()).registration_endpoint).toBe(`${supabaseUrl}/auth/v1/oauth/clients/register`);
  });
});
