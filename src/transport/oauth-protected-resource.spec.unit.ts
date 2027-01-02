import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  AuthenticationMethod,
  buildEntraOboProtectedResourceConfig,
  resolveEntraOboOptions,
} from '../shared/auth/index.ts';
import type {
  AuthProvider,
  EntraRequestAuthResult,
} from '../shared/auth/index.ts';
import { startStreamableHttpServer } from './http.ts';

function fakeProvider(): AuthProvider {
  return {
    method: AuthenticationMethod.EntraObo,
    getAuthorizationHeader: () => Promise.resolve('Bearer ado-token'),
    getBearerToken: () => Promise.resolve('ado-token'),
    createRequestHandler: () => Promise.reject(new Error('unused')),
  };
}

function fakeOboAuthenticator(req: {
  headers: { authorization?: string | undefined };
}): Promise<EntraRequestAuthResult> {
  if (req.headers.authorization === 'Bearer valid-user-token') {
    return Promise.resolve({
      ok: true,
      user: { oid: 'oid-1', tid: '11111111-1111-4111-8111-111111111111' },
      authProvider: fakeProvider(),
    });
  }
  return Promise.resolve({
    ok: false,
    status: 401,
    reason: 'Unauthorized: an Entra ID bearer token is required',
    wwwAuthenticate:
      'Bearer scope="api://22222222-2222-4222-8222-222222222222/Mcp.Invoke"',
    countsAsAuthFailure: true,
  });
}

function createMinimalServer(): Server {
  const server = new Server(
    { name: 'test', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
  return server;
}

void describe('HTTP transport RFC 9728 OAuth Protected Resource Metadata', () => {
  const oboOptions = resolveEntraOboOptions({
    AZURE_DEVOPS_OBO_TENANT_ID: '11111111-1111-4111-8111-111111111111',
    AZURE_DEVOPS_OBO_CLIENT_ID: '22222222-2222-4222-8222-222222222222',
    AZURE_DEVOPS_OBO_CLIENT_SECRET: 'dev-secret',
  });
  const oauthProtectedResource =
    buildEntraOboProtectedResourceConfig(oboOptions);

  void it('serves RFC 9728 metadata on root and path-suffixed well-known routes and augments 401 WWW-Authenticate challenges', async (t) => {
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      path: '/custom-mcp',
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: fakeOboAuthenticator,
      oauthProtectedResource,
      createServer: () => ({ server: createMinimalServer() }),
    });
    t.after(() => started.close());

    const origin = `http://127.0.0.1:${started.port}`;

    // 1. Root well-known endpoint
    const rootRes = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
    );
    assert.strictEqual(rootRes.status, 200);
    assert.strictEqual(rootRes.headers.get('cache-control'), 'no-store');
    assert.deepStrictEqual(await rootRes.json(), {
      resource: `${origin}/custom-mcp`,
      authorization_servers: [
        'https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0',
      ],
      scopes_supported: [
        'api://22222222-2222-4222-8222-222222222222/Mcp.Invoke',
      ],
      bearer_methods_supported: ['header'],
    });

    // 2. Path-suffixed well-known endpoint (/.well-known/oauth-protected-resource<httpPath>)
    const suffixedRes = await fetch(
      `${origin}/.well-known/oauth-protected-resource/custom-mcp`,
    );
    assert.strictEqual(suffixedRes.status, 200);
    assert.deepStrictEqual(await suffixedRes.json(), {
      resource: `${origin}/custom-mcp`,
      authorization_servers: [
        'https://login.microsoftonline.com/11111111-1111-4111-8111-111111111111/v2.0',
      ],
      scopes_supported: [
        'api://22222222-2222-4222-8222-222222222222/Mcp.Invoke',
      ],
      bearer_methods_supported: ['header'],
    });

    // 3. Non-GET returns 405 with Allow: GET
    const postRes = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
      { method: 'POST' },
    );
    assert.strictEqual(postRes.status, 405);
    assert.strictEqual(postRes.headers.get('allow'), 'GET');

    // 4. Unauthenticated /custom-mcp returns 401 with resource_metadata in WWW-Authenticate
    const unauthRes = await fetch(`${origin}/custom-mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    });
    assert.strictEqual(unauthRes.status, 401);
    assert.strictEqual(
      unauthRes.headers.get('www-authenticate'),
      `Bearer scope="api://22222222-2222-4222-8222-222222222222/Mcp.Invoke", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
    );
  });

  void it('returns 404 on /.well-known/oauth-protected-resource when entra-obo is not enabled', async (t) => {
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      version: '1.0.0',
      createServer: () => ({ server: createMinimalServer() }),
    });
    t.after(() => started.close());

    const origin = `http://127.0.0.1:${started.port}`;
    const res1 = await fetch(`${origin}/.well-known/oauth-protected-resource`);
    assert.strictEqual(res1.status, 404);
    const res2 = await fetch(
      `${origin}/.well-known/oauth-protected-resource/mcp`,
    );
    assert.strictEqual(res2.status, 404);
  });

  void it('enforces Host/Origin DNS-rebinding protection, rate limits, and trusted-proxy X-Forwarded-Proto', async (t) => {
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      version: '1.0.0',
      allowedHosts: ['mcp.contoso.com'],
      trustedProxies: ['127.0.0.1'],
      healthRateLimitPerMinute: 2,
      authenticateRequest: fakeOboAuthenticator,
      oauthProtectedResource,
      createServer: () => ({ server: createMinimalServer() }),
    });
    t.after(() => started.close());

    const origin = `http://127.0.0.1:${started.port}`;

    // Bad Origin -> 403
    const badOriginRes = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
      { headers: { Origin: 'https://evil.example' } },
    );
    assert.strictEqual(badOriginRes.status, 403);

    // Trusted proxy X-Forwarded-Proto: https -> https:// origin in metadata
    const proxiedRes = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
      {
        headers: {
          'X-Forwarded-Proto': 'https',
        },
      },
    );
    assert.strictEqual(proxiedRes.status, 200);
    const body = (await proxiedRes.json()) as { resource: string };
    assert.strictEqual(body.resource, `https://127.0.0.1:${started.port}/mcp`);

    // 2nd request succeeds, 3rd hits rate limit (429 + Retry-After)
    const second = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
    );
    assert.strictEqual(second.status, 200);
    const limited = await fetch(
      `${origin}/.well-known/oauth-protected-resource`,
    );
    assert.strictEqual(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));
  });
});
