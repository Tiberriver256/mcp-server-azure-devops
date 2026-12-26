import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { ENTRA_OBO_DISABLED_TOOLS } from '../index.ts';
import { createAzureDevOpsServer } from '../server.ts';
import { createHttpServerFactory } from './http-server-factory.ts';
import { AuthenticationMethod } from '../shared/auth/index.ts';
import type {
  AuthProvider,
  EntraRequestAuthResult,
} from '../shared/auth/index.ts';
import { AzureDevOpsValidationError } from '../shared/errors/index.ts';
import { EventEngine } from '../shared/events/index.ts';
import { startStreamableHttpServer } from './http.ts';
import type { HttpServerFactoryOverrides } from './http.ts';

function fakeProvider(label: string): AuthProvider {
  return {
    method: AuthenticationMethod.EntraObo,
    getAuthorizationHeader: () => Promise.resolve(`Bearer ${label}`),
    getBearerToken: () => Promise.resolve(label),
    createRequestHandler: () => Promise.reject(new Error('unused')),
  };
}

/** Authenticates `Bearer user-<name>` as <name>; anything else is a 401. */
function fakeAuthenticator(req: {
  headers: { authorization?: string };
}): Promise<EntraRequestAuthResult> {
  const match = /^Bearer user-(\w+)$/.exec(req.headers.authorization ?? '');
  if (!match) {
    return Promise.resolve({
      ok: false,
      status: 401,
      reason: 'Unauthorized: invalid or expired Entra ID token',
      wwwAuthenticate: 'Bearer error="invalid_token"',
      countsAsAuthFailure: true,
    });
  }
  const name = match[1] ?? '';
  return Promise.resolve({
    ok: true,
    user: { oid: `oid-${name}`, tid: 't', upn: `${name}@contoso.com` },
    authProvider: fakeProvider(`ado-token-${name}`),
  });
}

/** MCP server whose one tool reports which Azure DevOps credential it got. */
function createWhoAmIServer(overrides: HttpServerFactoryOverrides): Server {
  const server = new Server(
    { name: 'test', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      { name: 'whoami', description: 'x', inputSchema: { type: 'object' } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          oid: overrides.user?.oid,
          auth: await overrides.authProvider?.getAuthorizationHeader(),
        }),
      },
    ],
  }));
  return server;
}

async function callWhoAmI(baseUrl: string, authorization?: string) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'whoami', arguments: {} },
    }),
  });
  const body = (await res.json()) as {
    result?: { content: Array<{ text: string }> };
    error?: { message: string };
  };
  return { res, body };
}

void describe('HTTP transport with per-user (entra-obo) authentication', () => {
  void it('requires stateless mode and excludes shared tokens and per-request PATs', async () => {
    const base = {
      host: '127.0.0.1',
      port: 0,
      version: '1.0.0',
      authenticateRequest: fakeAuthenticator,
      createServer: (o: HttpServerFactoryOverrides) => ({
        server: createWhoAmIServer(o),
      }),
    };
    await assert.rejects(
      startStreamableHttpServer({ ...base, mode: 'stateful' }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      startStreamableHttpServer({
        ...base,
        mode: 'stateless',
        authToken: 'shared',
      }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      startStreamableHttpServer({
        ...base,
        mode: 'stateless',
        allowPerRequestPat: true,
      }),
      AzureDevOpsValidationError,
    );
  });

  void it('binds a non-loopback host without --http-auth-token, since every request is authenticated', async (t) => {
    const started = await startStreamableHttpServer({
      host: '0.0.0.0',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      allowedHosts: ['127.0.0.1'],
      version: '1.0.0',
      authenticateRequest: fakeAuthenticator,
      createServer: (o) => ({ server: createWhoAmIServer(o) }),
    });
    t.after(() => started.close());
    const { res } = await callWhoAmI(`http://127.0.0.1:${started.port}`);
    assert.equal(res.status, 401);
  });

  void it('rejects unauthenticated callers with the authenticator challenge', async (t) => {
    let created = 0;
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: fakeAuthenticator,
      createServer: (o) => {
        created += 1;
        return { server: createWhoAmIServer(o) };
      },
    });
    t.after(() => started.close());
    const baseUrl = `http://127.0.0.1:${started.port}`;

    for (const auth of [undefined, 'Bearer forged', 'Basic abc']) {
      const { res, body } = await callWhoAmI(baseUrl, auth);
      assert.equal(res.status, 401);
      assert.equal(
        res.headers.get('www-authenticate'),
        'Bearer error="invalid_token"',
      );
      assert.match(body.error?.message ?? '', /Unauthorized/);
    }
    assert.equal(created, 0, 'no MCP server is created for a rejected caller');
  });

  void it('gives each request a server bound to that caller, with no cross-talk', async (t) => {
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      version: '1.0.0',
      authenticateRequest: fakeAuthenticator,
      createServer: (o) => ({ server: createWhoAmIServer(o) }),
    });
    t.after(() => started.close());
    const baseUrl = `http://127.0.0.1:${started.port}`;

    const results = await Promise.all(
      ['alice', 'bob', 'alice', 'carol', 'bob'].map(async (name) => {
        const { res, body } = await callWhoAmI(baseUrl, `Bearer user-${name}`);
        assert.equal(res.status, 200);
        return [
          name,
          JSON.parse(body.result?.content[0]?.text ?? '{}'),
        ] as const;
      }),
    );
    for (const [name, seen] of results) {
      assert.deepEqual(seen, {
        oid: `oid-${name}`,
        auth: `Bearer ado-token-${name}`,
      });
    }
  });
});

void describe('HTTP transport entra-obo concurrency', () => {
  void it('holds a stateless slot while authenticating, so slow token exchanges cannot exceed the limit', async (t) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      maxConcurrentStatelessRequests: 1,
      version: '1.0.0',
      authenticateRequest: async (req) => {
        await gate;
        return await fakeAuthenticator(req);
      },
      createServer: (o) => ({ server: createWhoAmIServer(o) }),
    });
    t.after(() => started.close());
    const baseUrl = `http://127.0.0.1:${started.port}`;

    const first = callWhoAmI(baseUrl, 'Bearer user-alice');
    await delay(50);
    const second = callWhoAmI(baseUrl, 'Bearer user-bob');
    const outcome = await Promise.race([
      second.then(({ res }) => res.status),
      delay(500, 'still waiting'),
    ]);
    release();
    await second;
    assert.equal(
      outcome,
      503,
      'second request must be refused while the first holds the only slot',
    );
    const { res } = await first;
    assert.equal(res.status, 200);
  });
});

void describe('HTTP transport entra-obo hardening', () => {
  void it('releases the slot when a caller disconnects during authentication', async (t) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      enableJsonResponse: true,
      maxConcurrentStatelessRequests: 1,
      version: '1.0.0',
      authenticateRequest: async (req) => {
        calls += 1;
        if (calls === 1) {
          await gate;
        }
        return await fakeAuthenticator(req);
      },
      createServer: (o) => ({ server: createWhoAmIServer(o) }),
    });
    t.after(() => started.close());

    // First caller sends headers only, then disconnects while authentication waits.
    const dropped = http.request({
      host: '127.0.0.1',
      port: started.port,
      path: '/mcp',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer user-alice',
        'Content-Length': '64',
      },
    });
    dropped.on('error', () => undefined);
    dropped.flushHeaders();
    await delay(50);
    dropped.destroy();
    await delay(50);
    release();
    await delay(100);

    const outcome = await Promise.race([
      callWhoAmI(`http://127.0.0.1:${started.port}`, 'Bearer user-bob').then(
        ({ res }) => res.status,
      ),
      delay(1000, 'still waiting'),
    ]);
    assert.equal(
      outcome,
      200,
      'the slot must be free after the dropped request',
    );
  });

  void it('serves bare health responses in entra-obo mode', async (t) => {
    const started = await startStreamableHttpServer({
      host: '127.0.0.1',
      port: 0,
      mode: 'stateless',
      version: '9.9.9',
      authenticateRequest: fakeAuthenticator,
      createServer: (o) => ({ server: createWhoAmIServer(o) }),
    });
    t.after(() => started.close());
    const base = `http://127.0.0.1:${started.port}`;
    const healthz = (await (await fetch(`${base}/healthz`)).json()) as Record<
      string,
      unknown
    >;
    const readyz = (await (await fetch(`${base}/readyz`)).json()) as Record<
      string,
      unknown
    >;
    assert.deepEqual(healthz, { status: 'ok' });
    assert.deepEqual(readyz, { status: 'ready' });
  });
});

void describe('createHttpServerFactory with an entra-obo caller', () => {
  void it('disables the shared event tools and uses the caller provider', async () => {
    const shared = new EventEngine({ bufferSize: 10, pollIntervalMs: 60_000 });
    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.EntraObo,
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      shared,
      createAzureDevOpsServer,
    );
    const { server, cleanup } = factory({
      disabledTools: [],
      authProvider: fakeProvider('ado-token-alice'),
      user: { oid: 'oid-alice', tid: 't' },
    });
    try {
      const { Client } =
        await import('@modelcontextprotocol/sdk/client/index.js');
      const { InMemoryTransport } =
        await import('@modelcontextprotocol/sdk/inMemory.js');
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await server.connect(serverSide);
      const client = new Client({ name: 't', version: '1' });
      await client.connect(clientSide);
      const { tools } = await client.listTools();
      const names = new Set(tools.map((tool) => tool.name));
      for (const disabled of ENTRA_OBO_DISABLED_TOOLS) {
        assert.equal(
          names.has(disabled),
          false,
          `${disabled} must be disabled`,
        );
      }
      assert.ok(names.has('get_work_item'));
      await client.close();
    } finally {
      await server.close();
      await cleanup?.();
      shared.close();
    }
  });

  void it('reuses WebApi for repeat requests with the same user provider and isolates distinct users', async () => {
    const { createAzureDevOpsSession } =
      await import('../shared/session/azure-devops-session.ts');
    const shared = new EventEngine({ bufferSize: 10, pollIntervalMs: 60_000 });
    const sessions: Array<ReturnType<typeof createAzureDevOpsSession>> = [];
    const seenProvidersByApi = new Map<object, AuthProvider>();
    let webApiFactoryCalls = 0;

    const factory = createHttpServerFactory(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.EntraObo,
      },
      {
        allowPerRequestPat: false,
        eventBufferSize: 10,
        eventPollIntervalMs: 60_000,
      },
      shared,
      (cfg, sessionDeps) => {
        const session = createAzureDevOpsSession(cfg, {
          ...sessionDeps,
          webApiFactory: (url, provider) => {
            webApiFactoryCalls += 1;
            const api = {
              serverUrl: `${url}#${webApiFactoryCalls}`,
            } as Awaited<ReturnType<typeof session.getWebApi>>;
            seenProvidersByApi.set(api, provider);
            return Promise.resolve(api);
          },
        });
        sessions.push(session);
        return new Server(
          { name: 'test', version: '1.0.0' },
          { capabilities: { tools: {} } },
        );
      },
    );

    try {
      const aliceProvider = fakeProvider('ado-token-alice');
      const bobProvider = fakeProvider('ado-token-bob');

      const runRequest = async (
        provider: AuthProvider,
        oid: string,
      ): Promise<{
        api: Awaited<ReturnType<(typeof sessions)[number]['getWebApi']>>;
        authHeader: string;
      }> => {
        const { server, cleanup } = factory({
          disabledTools: [],
          authProvider: provider,
          user: { oid, tid: 'tenant-1' },
        });
        const session = sessions.at(-1);
        assert.ok(session);
        const api = await session.getWebApi();
        const authHeader = await session.getAuthHeader();
        await server.close();
        await cleanup?.();
        return { api, authHeader };
      };

      const alice1 = await runRequest(aliceProvider, 'oid-alice');
      const alice2 = await runRequest(aliceProvider, 'oid-alice');
      const bob1 = await runRequest(bobProvider, 'oid-bob');
      const bob2 = await runRequest(bobProvider, 'oid-bob');

      assert.equal(alice1.api, alice2.api);
      assert.equal(bob1.api, bob2.api);
      assert.notEqual(alice1.api, bob1.api);
      assert.equal(alice1.authHeader, 'Bearer ado-token-alice');
      assert.equal(bob1.authHeader, 'Bearer ado-token-bob');
      assert.equal(seenProvidersByApi.get(alice1.api), aliceProvider);
      assert.equal(seenProvidersByApi.get(bob1.api), bobProvider);
      assert.equal(webApiFactoryCalls, 2);

      // A refreshed/new AuthProvider instance (e.g. after authenticator eviction) gets a fresh WebApi.
      const aliceRefreshedProvider = fakeProvider('ado-token-alice-v2');
      const alice3 = await runRequest(aliceRefreshedProvider, 'oid-alice');
      assert.notEqual(alice3.api, alice1.api);
      assert.equal(alice3.authHeader, 'Bearer ado-token-alice-v2');
      assert.equal(webApiFactoryCalls, 3);
    } finally {
      shared.close();
    }
  });
});
