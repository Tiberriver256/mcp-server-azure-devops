import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AzureDevOpsValidationError } from '../shared/errors/azure-devops-errors.ts';
import {
  OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH,
  buildOAuthProtectedResourceMetadata,
  buildOAuthResourceMetadataUrl,
  classifyHttpRoute,
  evaluateOAuthProtectedResourceResponse,
  formatBearerChallengeWithResourceMetadata,
  resolveHttpTransportConfig,
  resolveRequestOrigin,
} from './http-policy.ts';
import {
  isTrustedProxyPeer,
  normalizeTrustedProxies,
} from './http-security-policy.ts';

const hostArb = fc.constantFrom(
  '127.0.0.1:3000',
  'localhost:8080',
  'mcp.contoso.com',
  'mcp.contoso.com:8443',
  '[::1]:3000',
  '::1',
);
const pathSegmentArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,12}$/);
const guidArb = fc.stringMatching(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
);

void describe('RFC 9728 OAuth Protected Resource Metadata properties and unit coverage', () => {
  void it('classifyHttpRoute matches both root and path-suffixed well-known URLs and rejects unrelated well-known paths', async () => {
    await fc.assert(
      fc.property(
        pathSegmentArb,
        fc.constantFrom('GET', 'POST', 'HEAD', 'get'),
        (seg, method) => {
          const mcpPath = `/${seg}`;
          const rootRoute = classifyHttpRoute(
            OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH,
            method,
            mcpPath,
          );
          assert.deepStrictEqual(rootRoute, {
            kind: 'oauth-protected-resource',
            pathname: OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH,
            method: method.toUpperCase(),
          });

          const suffixedPath = `${OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH}${mcpPath}`;
          const suffixedRoute = classifyHttpRoute(
            `${suffixedPath}?foo=1`,
            method,
            mcpPath,
          );
          assert.deepStrictEqual(suffixedRoute, {
            kind: 'oauth-protected-resource',
            pathname: suffixedPath,
            method: method.toUpperCase(),
          });

          const other = classifyHttpRoute(
            `${OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH}/other-${seg}`,
            method,
            mcpPath,
          );
          assert.strictEqual(other.kind, 'not-found');
        },
      ),
      { numRuns: 100 },
    );

    // Root mcpPath '/' only matches bare well-known path without double slash
    assert.strictEqual(
      classifyHttpRoute(OAUTH_PROTECTED_RESOURCE_WELL_KNOWN_PATH, 'GET', '/')
        .kind,
      'oauth-protected-resource',
    );
  });

  void it('resolveRequestOrigin honors X-Forwarded-Proto ONLY from trusted proxies and falls back safely on invalid Host', async () => {
    await fc.assert(
      fc.property(
        hostArb,
        fc.constantFrom('http', 'https', 'HTTPS, http', 'ftp', ''),
        fc.boolean(),
        (hostHeader, proto, isFromTrustedProxy) => {
          const origin = resolveRequestOrigin({
            hostHeader,
            forwardedProtoHeader: proto,
            isFromTrustedProxy,
            fallbackHost: '127.0.0.1',
            fallbackPort: 3000,
          });
          const expectedScheme =
            isFromTrustedProxy && proto.toLowerCase().startsWith('https')
              ? 'https:'
              : 'http:';
          const parsed = new URL(origin);
          assert.strictEqual(parsed.protocol, expectedScheme);
          assert.strictEqual(origin, parsed.origin);
        },
      ),
      { numRuns: 150 },
    );

    // Array X-Forwarded-Proto (populated and empty), invalid/missing Host headers, and credentials-in-host fallback
    assert.strictEqual(
      resolveRequestOrigin({
        hostHeader: 'mcp.contoso.com',
        forwardedProtoHeader: ['https', 'http'],
        isFromTrustedProxy: true,
        fallbackHost: '127.0.0.1',
        fallbackPort: 3000,
      }),
      'https://mcp.contoso.com',
    );
    assert.strictEqual(
      resolveRequestOrigin({
        hostHeader: 'mcp.contoso.com',
        forwardedProtoHeader: [],
        isFromTrustedProxy: true,
        fallbackHost: '127.0.0.1',
        fallbackPort: 3000,
      }),
      'http://mcp.contoso.com',
    );
    assert.strictEqual(
      resolveRequestOrigin({
        hostHeader: ['127.0.0.1:3000'],
        forwardedProtoHeader: 'https',
        isFromTrustedProxy: false,
        fallbackHost: '127.0.0.1',
        fallbackPort: 3000,
      }),
      'http://127.0.0.1:3000',
    );
    assert.strictEqual(
      resolveRequestOrigin({
        hostHeader: 'user:pass@evil.example',
        isFromTrustedProxy: false,
        fallbackHost: '::1',
        fallbackPort: 4000,
      }),
      'http://[::1]:4000',
    );
    assert.strictEqual(
      resolveRequestOrigin({
        hostHeader: 'bad host/path',
        isFromTrustedProxy: false,
        fallbackHost: '127.0.0.1',
        fallbackPort: 4000,
      }),
      'http://127.0.0.1:4000',
    );
    assert.strictEqual(
      resolveRequestOrigin({
        hostHeader: '::bad::host::',
        isFromTrustedProxy: false,
        fallbackHost: '127.0.0.1',
        fallbackPort: 4000,
      }),
      'http://127.0.0.1:4000',
    );
  });

  void it('buildOAuthProtectedResourceMetadata and evaluateOAuthProtectedResourceResponse enforce RFC 9728 shape, 404 when disabled, and 405 on non-GET', async () => {
    await fc.assert(
      fc.property(
        guidArb,
        guidArb,
        pathSegmentArb,
        fc.constantFrom('POST', 'PUT', 'DELETE', 'HEAD'),
        (tenantId, clientId, seg, nonGet) => {
          const origin = 'https://mcp.contoso.com/';
          const httpPath = `/${seg}`;
          const cfg = {
            authorizationServers: [
              `https://login.microsoftonline.com/${tenantId}/v2.0`,
            ],
            scopesSupported: [`api://${clientId}/Mcp.Invoke`],
          };

          const ok = evaluateOAuthProtectedResourceResponse(
            'GET',
            origin,
            httpPath,
            cfg,
          );
          assert.strictEqual(ok.status, 200);
          assert.deepStrictEqual(ok.headers, { 'Cache-Control': 'no-store' });
          assert.deepStrictEqual(ok.body, {
            resource: `https://mcp.contoso.com/${seg}`,
            authorization_servers: [
              `https://login.microsoftonline.com/${tenantId}/v2.0`,
            ],
            scopes_supported: [`api://${clientId}/Mcp.Invoke`],
            bearer_methods_supported: ['header'],
          });

          const methodNotAllowed = evaluateOAuthProtectedResourceResponse(
            nonGet,
            origin,
            httpPath,
            cfg,
          );
          assert.strictEqual(methodNotAllowed.status, 405);
          assert.deepStrictEqual(methodNotAllowed.headers, { Allow: 'GET' });

          const disabled = evaluateOAuthProtectedResourceResponse(
            'GET',
            origin,
            httpPath,
            undefined,
          );
          assert.strictEqual(disabled.status, 404);
        },
      ),
      { numRuns: 100 },
    );

    // Root path '/' uses origin without trailing slash
    assert.strictEqual(
      buildOAuthProtectedResourceMetadata('https://mcp.contoso.com/', '/', {
        authorizationServers: ['https://login.microsoftonline.com/t/v2.0'],
        scopesSupported: ['api://c/Mcp.Invoke'],
      }).resource,
      'https://mcp.contoso.com',
    );
    assert.strictEqual(
      buildOAuthResourceMetadataUrl('https://mcp.contoso.com///'),
      'https://mcp.contoso.com/.well-known/oauth-protected-resource',
    );
  });

  void it('formatBearerChallengeWithResourceMetadata is idempotent, escapes quotes/backslashes, strips control chars, and preserves non-Bearer schemes', () => {
    const url = 'https://mcp.contoso.com/.well-known/oauth-protected-resource';
    assert.strictEqual(
      formatBearerChallengeWithResourceMetadata(undefined, url),
      `Bearer resource_metadata="${url}"`,
    );
    assert.strictEqual(
      formatBearerChallengeWithResourceMetadata('Bearer', url),
      `Bearer resource_metadata="${url}"`,
    );
    const withParams = formatBearerChallengeWithResourceMetadata(
      'Bearer error="invalid_token", scope="api://c/Mcp.Invoke"',
      url,
    );
    assert.strictEqual(
      withParams,
      `Bearer error="invalid_token", scope="api://c/Mcp.Invoke", resource_metadata="${url}"`,
    );
    // Idempotent when called twice
    assert.strictEqual(
      formatBearerChallengeWithResourceMetadata(withParams, url),
      withParams,
    );
    // Non-Bearer preserved
    assert.strictEqual(
      formatBearerChallengeWithResourceMetadata('Basic realm="ado"', url),
      'Basic realm="ado"',
    );
    // Control chars stripped and quotes/backslashes escaped
    assert.strictEqual(
      formatBearerChallengeWithResourceMetadata(
        'Bearer',
        'https://a.test/x"\\y\r\n\u0007\u0080',
      ),
      'Bearer resource_metadata="https://a.test/x\\"\\\\y"',
    );
  });

  void it('resolveHttpTransportConfig validates oauthProtectedResource invariants and deduplicates entries', () => {
    const valid = resolveHttpTransportConfig({
      mode: 'stateless',
      version: '1.0.0',
      authenticateRequest: () => Promise.resolve(),
      oauthProtectedResource: {
        authorizationServers: [
          ' https://login.microsoftonline.com/t/v2.0 ',
          'https://login.microsoftonline.com/t/v2.0',
        ],
        scopesSupported: [' api://c/Mcp.Invoke ', 'api://c/Mcp.Invoke'],
      },
    });
    assert.deepStrictEqual(valid.oauthProtectedResource, {
      authorizationServers: ['https://login.microsoftonline.com/t/v2.0'],
      scopesSupported: ['api://c/Mcp.Invoke'],
    });

    // Requires authenticateRequest
    assert.throws(
      () =>
        resolveHttpTransportConfig({
          mode: 'stateless',
          version: '1.0.0',
          oauthProtectedResource: {
            authorizationServers: ['https://login.microsoftonline.com/t/v2.0'],
            scopesSupported: ['api://c/Mcp.Invoke'],
          },
        }),
      AzureDevOpsValidationError,
    );

    // Rejects invalid/empty authorizationServers and scopesSupported
    for (const bad of [
      { authorizationServers: [], scopesSupported: ['api://c/Mcp.Invoke'] },
      {
        authorizationServers: ['not-a-url'],
        scopesSupported: ['api://c/Mcp.Invoke'],
      },
      {
        authorizationServers: ['https://bad host/v2.0'],
        scopesSupported: ['api://c/Mcp.Invoke'],
      },
      {
        authorizationServers: ['ftp://login.microsoftonline.com/t/v2.0'],
        scopesSupported: ['api://c/Mcp.Invoke'],
      },
      {
        authorizationServers: ['https://login.microsoftonline.com/t/v2.0'],
        scopesSupported: [],
      },
      {
        authorizationServers: ['https://login.microsoftonline.com/t/v2.0'],
        scopesSupported: ['bad scope with space'],
      },
      {
        authorizationServers: ['https://login.microsoftonline.com/t/v2.0'],
        scopesSupported: ['bad\u007fscope'],
      },
    ]) {
      assert.throws(
        () =>
          resolveHttpTransportConfig({
            mode: 'stateless',
            version: '1.0.0',
            authenticateRequest: () => Promise.resolve(),
            oauthProtectedResource: bad,
          }),
        AzureDevOpsValidationError,
      );
    }

    // isTrustedProxyPeer pure helper coverage
    const matcher = normalizeTrustedProxies(['100.100.0.0/16', '::1']);
    assert.strictEqual(isTrustedProxyPeer(undefined, matcher), false);
    assert.strictEqual(isTrustedProxyPeer('100.100.1.5', undefined), false);
    assert.strictEqual(
      isTrustedProxyPeer('100.100.1.5', normalizeTrustedProxies([])),
      false,
    );
    assert.strictEqual(isTrustedProxyPeer('::ffff:100.100.1.5', matcher), true);
    assert.strictEqual(isTrustedProxyPeer('192.0.2.10', matcher), false);
  });
});
