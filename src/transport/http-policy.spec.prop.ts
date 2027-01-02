import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AzureDevOpsValidationError } from '../shared/errors/azure-devops-errors.ts';
import {
  DEFAULT_HOST,
  DEFAULT_PATH,
  HEALTHZ_PATH,
  READYZ_PATH,
  WEBHOOK_PATH,
  classifyHttpRoute,
  classifyStatefulMcpRequest,
  evaluateHealthEndpointResponse,
  evaluatePerRequestPat,
  evaluatePostBodySessionGuard,
  formatHostForUrl,
  formatListenUrl,
  getRequestPathname,
  hashPat,
  isInitializePayload,
  isJsonContentType,
  normalizeHttpPath,
  parseJsonRpcRequestBody,
  resolveHttpTransportConfig,
  selectIdleSessionIds,
  verifySessionPatBinding,
} from './http-policy.ts';
import type {
  IdleSessionCandidate,
  StreamableHttpMode,
} from './http-policy.ts';

const modeArb: fc.Arbitrary<StreamableHttpMode> = fc.constantFrom(
  'stateful',
  'stateless',
);

const nonEmptyTokenArb = fc
  .string({ minLength: 1, maxLength: 64 })
  .filter((s) => s.trim().length > 0);

const whitespaceArb = fc
  .array(fc.constantFrom(' ', '\t', '\r', '\n'), { maxLength: 6 })
  .map((parts) => parts.join(''));

const pathSegmentArb = fc
  .stringMatching(/^[a-zA-Z0-9._-]{1,16}$/)
  .filter((seg) => seg !== '.' && seg !== '..');

const httpMethodArb = fc.constantFrom(
  'GET',
  'POST',
  'DELETE',
  'PUT',
  'PATCH',
  'HEAD',
  'OPTIONS',
  'get',
  'post',
  'delete',
  'put',
);

const nonGetMethodArb = fc.constantFrom(
  'POST',
  'DELETE',
  'PUT',
  'PATCH',
  'HEAD',
  'OPTIONS',
  'post',
  'put',
);

const unsupportedStatefulMethodArb = fc.constantFrom(
  'PUT',
  'PATCH',
  'HEAD',
  'OPTIONS',
  'TRACE',
  'put',
  'patch',
);

void describe('http-policy properties', () => {
  void it('normalizeHttpPath always starts with /, strips trailing slashes except root, and is idempotent', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 64 }), (rawPath) => {
        const normalized = normalizeHttpPath(rawPath);
        assert.strictEqual(normalized.startsWith('/'), true);
        if (normalized.length > 1) {
          assert.strictEqual(normalized.endsWith('/'), false);
        }
        assert.strictEqual(normalizeHttpPath(normalized), normalized);
        if (rawPath.trim().length === 0) {
          assert.strictEqual(normalized, DEFAULT_PATH);
        }
      }),
      { numRuns: 200 },
    );
  });

  void it('formatHostForUrl brackets bare IPv6 hosts and formatListenUrl produces a canonical HTTP URL', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(
          '127.0.0.1',
          'localhost',
          '0.0.0.0',
          '::1',
          '::',
          '[::1]',
          'fe80::1',
        ),
        fc.integer({ min: 0, max: 65535 }),
        fc.array(pathSegmentArb, { minLength: 1, maxLength: 3 }),
        (host, port, segments) => {
          const formattedHost = formatHostForUrl(host);
          if (host.includes(':')) {
            assert.strictEqual(formattedHost.startsWith('['), true);
            assert.strictEqual(formattedHost.endsWith(']'), true);
          } else {
            assert.strictEqual(formattedHost, host);
          }

          const rawPath = `${segments.join('/')}/`;
          const listenUrl = formatListenUrl(host, port, rawPath);
          const expectedPath = `/${segments.join('/')}`;
          assert.strictEqual(
            listenUrl,
            `http://${formattedHost}:${port}${expectedPath}`,
          );
          const parsed = new URL(listenUrl);
          assert.strictEqual(parsed.pathname, expectedPath);
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('classifyHttpRoute matches known routes with query strings and normalizes HTTP method', async () => {
    await fc.assert(
      fc.property(
        pathSegmentArb.filter(
          (seg) =>
            `/${seg}` !== HEALTHZ_PATH &&
            `/${seg}` !== READYZ_PATH &&
            `/${seg}` !== WEBHOOK_PATH,
        ),
        pathSegmentArb,
        fc.option(httpMethodArb, { nil: undefined }),
        fc.stringMatching(/^[a-zA-Z0-9=&_-]{0,20}$/),
        (mcpSeg, otherSeg, rawMethod, query) => {
          const mcpPath = `/${mcpSeg}`;
          const suffix = query.length > 0 ? `?${query}` : '';
          const expectedMethod = (rawMethod ?? 'GET').toUpperCase();

          const h = classifyHttpRoute(
            `${HEALTHZ_PATH}${suffix}`,
            rawMethod,
            mcpPath,
          );
          assert.deepStrictEqual(h, {
            kind: 'healthz',
            pathname: HEALTHZ_PATH,
            method: expectedMethod,
          });

          const r = classifyHttpRoute(
            `${READYZ_PATH}${suffix}`,
            rawMethod,
            mcpPath,
          );
          assert.deepStrictEqual(r, {
            kind: 'readyz',
            pathname: READYZ_PATH,
            method: expectedMethod,
          });

          const w = classifyHttpRoute(
            `${WEBHOOK_PATH}${suffix}`,
            rawMethod,
            mcpPath,
          );
          assert.deepStrictEqual(w, {
            kind: 'webhook',
            pathname: WEBHOOK_PATH,
            method: expectedMethod,
          });

          const m = classifyHttpRoute(
            `${mcpPath}${suffix}`,
            rawMethod,
            mcpPath,
          );
          assert.deepStrictEqual(m, {
            kind: 'mcp',
            pathname: mcpPath,
            method: expectedMethod,
          });

          const unknownPath = `/unknown-${otherSeg}`;
          if (unknownPath !== mcpPath) {
            const u = classifyHttpRoute(
              `${unknownPath}${suffix}`,
              rawMethod,
              mcpPath,
            );
            assert.deepStrictEqual(u, {
              kind: 'not-found',
              pathname: unknownPath,
              method: expectedMethod,
            });
          }

          assert.strictEqual(getRequestPathname(undefined), '/');
        },
      ),
      { numRuns: 200 },
    );

    // Malformed URLs fall back cleanly to '/' -> not-found (unless mcpPath === '/')
    for (const malformedUrl of ['http://[::1', 'http://bad host/healthz']) {
      assert.strictEqual(getRequestPathname(malformedUrl), '/');
      assert.deepStrictEqual(
        classifyHttpRoute(malformedUrl, 'GET', DEFAULT_PATH),
        { kind: 'not-found', pathname: '/', method: 'GET' },
      );
    }

    // Dot-segment path normalization: /mcp/../healthz resolves to /healthz
    assert.deepStrictEqual(
      classifyHttpRoute('/mcp/../healthz?v=1', 'get', DEFAULT_PATH),
      { kind: 'healthz', pathname: HEALTHZ_PATH, method: 'GET' },
    );
    assert.deepStrictEqual(
      classifyHttpRoute('/a/../readyz?check=true', 'GET', DEFAULT_PATH),
      { kind: 'readyz', pathname: READYZ_PATH, method: 'GET' },
    );
    assert.deepStrictEqual(
      classifyHttpRoute('/a/b/../../webhooks/ado', 'post', DEFAULT_PATH),
      { kind: 'webhook', pathname: WEBHOOK_PATH, method: 'POST' },
    );

    // Built-in route precedence over colliding mcpPath
    assert.strictEqual(
      classifyHttpRoute(HEALTHZ_PATH, 'GET', HEALTHZ_PATH).kind,
      'healthz',
    );
    assert.strictEqual(
      classifyHttpRoute(READYZ_PATH, 'GET', READYZ_PATH).kind,
      'readyz',
    );
    assert.strictEqual(
      classifyHttpRoute(WEBHOOK_PATH, 'POST', WEBHOOK_PATH).kind,
      'webhook',
    );
  });

  void it('resolveHttpTransportConfig validates all 13 numeric guards, trims whitespace, maintains reaperIntervalMs monotonicity, and enforces entra-obo conflict rules', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 65535 }),
        fc.integer({ min: 1, max: 500 }),
        fc.integer({ min: 1, max: 600_000 }),
        fc.integer({ min: 1, max: 600_000 }),
        fc.integer({ min: 0, max: 60_000 }),
        fc.boolean(),
        fc.boolean(),
        whitespaceArb,
        fc.option(nonEmptyTokenArb, { nil: undefined }),
        fc.option(nonEmptyTokenArb, { nil: undefined }),
        fc.option(nonEmptyTokenArb, { nil: undefined }),
        (
          port,
          maxSessions,
          timeoutA,
          timeoutB,
          shutdownDrainMs,
          allowPerRequestPat,
          requirePerRequestPat,
          pad,
          rawHost,
          rawAuthToken,
          rawWebhookSecret,
        ) => {
          const lowTimeout = Math.min(timeoutA, timeoutB);
          const highTimeout = Math.max(timeoutA, timeoutB);
          const resolvedLow = resolveHttpTransportConfig({
            host: rawHost !== undefined ? `${pad}${rawHost}${pad}` : pad,
            port,
            maxSessions,
            sessionIdleTimeoutMs: lowTimeout,
            shutdownDrainMs,
            allowPerRequestPat,
            requirePerRequestPat,
            authToken:
              rawAuthToken !== undefined ? `${pad}${rawAuthToken}${pad}` : pad,
            webhookSecret:
              rawWebhookSecret !== undefined
                ? `${pad}${rawWebhookSecret}${pad}`
                : pad,
            version: '1.2.3',
          });
          const resolvedHigh = resolveHttpTransportConfig({
            port,
            maxSessions,
            sessionIdleTimeoutMs: highTimeout,
            shutdownDrainMs,
            version: '1.2.3',
          });

          assert.strictEqual(
            resolvedLow.host,
            rawHost !== undefined ? rawHost.trim() : DEFAULT_HOST,
          );
          assert.strictEqual(
            resolvedLow.authToken,
            rawAuthToken !== undefined ? rawAuthToken.trim() : undefined,
          );
          assert.strictEqual(
            resolvedLow.webhookSecret,
            rawWebhookSecret !== undefined
              ? rawWebhookSecret.trim()
              : undefined,
          );
          assert.strictEqual(resolvedLow.port, port);
          assert.strictEqual(resolvedLow.maxSessions, maxSessions);
          assert.strictEqual(
            resolvedLow.maxConcurrentStatelessRequests,
            maxSessions,
          );
          assert.strictEqual(
            resolvedLow.requirePerRequestPat,
            allowPerRequestPat && requirePerRequestPat,
          );
          assert.ok(resolvedLow.reaperIntervalMs >= 1000);
          assert.ok(resolvedLow.reaperIntervalMs <= 60_000);
          // Monotonicity in sessionIdleTimeoutMs
          assert.ok(
            resolvedLow.reaperIntervalMs <= resolvedHigh.reaperIntervalMs,
          );
        },
      ),
      { numRuns: 150 },
    );

    // Invalid-input coverage across ALL 13 numeric validation guards
    const badPositiveIntArb = fc.oneof(
      fc.integer({ min: -100, max: 0 }),
      fc.double({ min: 1.1, max: 50.9, noInteger: true, noNaN: true }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
    );
    const badPositiveFiniteArb = fc.oneof(
      fc.double({ max: 0.999, noNaN: true, noDefaultInfinity: true }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
    );
    const badNonNegFiniteArb = fc.oneof(
      fc.double({ max: -0.001, noNaN: true, noDefaultInfinity: true }),
      fc.constant(Number.NaN),
      fc.constant(Number.POSITIVE_INFINITY),
      fc.constant(Number.NEGATIVE_INFINITY),
    );
    const badPortArb = fc.oneof(
      fc.integer({ min: -100, max: -1 }),
      fc.integer({ min: 65536, max: 100_000 }),
      fc.double({ min: 1.5, max: 65534.5, noInteger: true, noNaN: true }),
      fc.constant(Number.NaN),
    );

    const positiveIntFields = [
      'maxSessions',
      'maxConcurrentStatelessRequests',
      'webhookRateLimitPerMinute',
      'webhookAuthFailLimitPerMinute',
      'mcpRateLimitPerMinute',
      'mcpAuthFailLimitPerMinute',
      'healthRateLimitPerMinute',
      'maxTrackedRateLimitKeys',
    ] as const;
    const positiveFiniteFields = [
      'sessionIdleTimeoutMs',
      'webhookRateLimitWindowMs',
      'mcpRateLimitWindowMs',
    ] as const;

    await fc.assert(
      fc.property(
        badPortArb,
        badPositiveIntArb,
        badPositiveFiniteArb,
        badNonNegFiniteArb,
        (badPort, badPosInt, badPosFin, badNonNegFin) => {
          assert.throws(
            () =>
              resolveHttpTransportConfig({ port: badPort, version: '1.0.0' }),
            AzureDevOpsValidationError,
          );
          for (const field of positiveIntFields) {
            assert.throws(
              () =>
                resolveHttpTransportConfig({
                  [field]: badPosInt,
                  version: '1.0.0',
                }),
              AzureDevOpsValidationError,
            );
          }
          for (const field of positiveFiniteFields) {
            assert.throws(
              () =>
                resolveHttpTransportConfig({
                  [field]: badPosFin,
                  version: '1.0.0',
                }),
              AzureDevOpsValidationError,
            );
          }
          assert.throws(
            () =>
              resolveHttpTransportConfig({
                shutdownDrainMs: badNonNegFin,
                version: '1.0.0',
              }),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 60 },
    );

    await fc.assert(
      fc.property(nonEmptyTokenArb, (token) => {
        assert.throws(
          () =>
            resolveHttpTransportConfig({
              version: '1.0.0',
              mode: 'stateful',
              authenticateRequest: () => Promise.resolve(),
            }),
          AzureDevOpsValidationError,
        );
        assert.throws(
          () =>
            resolveHttpTransportConfig({
              version: '1.0.0',
              mode: 'stateless',
              authToken: token,
              authenticateRequest: () => Promise.resolve(),
            }),
          AzureDevOpsValidationError,
        );
        assert.throws(
          () =>
            resolveHttpTransportConfig({
              version: '1.0.0',
              mode: 'stateless',
              allowPerRequestPat: true,
              authenticateRequest: () => Promise.resolve(),
            }),
          AzureDevOpsValidationError,
        );
        const validObo = resolveHttpTransportConfig({
          version: '1.0.0',
          mode: 'stateless',
          authenticateRequest: () => Promise.resolve(),
        });
        assert.strictEqual(validObo.hasAuthenticateRequest, true);
        assert.strictEqual(validObo.mode, 'stateless');
      }),
      { numRuns: 50 },
    );
  });

  void it('SECURITY INVARIANT: evaluateHealthEndpointResponse in anonymous mode never leaks version, mode, or activeSessions and rejects non-GET with 405 Allow: GET', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom('healthz' as const, 'readyz' as const),
        fc.string({ minLength: 1, maxLength: 24 }),
        modeArb,
        fc.integer({ min: 0, max: 1000 }),
        fc.boolean(),
        nonGetMethodArb,
        (route, version, mode, activeSessions, draining, nonGetMethod) => {
          const anonRes = evaluateHealthEndpointResponse(route, 'GET', {
            anonymous: true,
            version,
            mode,
            activeSessions,
            draining,
          });
          const anonBody = anonRes.body as Record<string, unknown>;
          assert.strictEqual('version' in anonBody, false);
          assert.strictEqual('mode' in anonBody, false);
          assert.strictEqual('activeSessions' in anonBody, false);
          assert.deepStrictEqual(Object.keys(anonBody), ['status']);

          const fullRes = evaluateHealthEndpointResponse(route, 'GET', {
            anonymous: false,
            version,
            mode,
            activeSessions,
            draining,
          });
          if (route === 'healthz') {
            assert.strictEqual(anonRes.status, 200);
            assert.deepStrictEqual(anonRes.body, { status: 'ok' });
            assert.strictEqual(fullRes.status, 200);
            assert.deepStrictEqual(fullRes.body, { status: 'ok', version });
          } else if (draining) {
            assert.strictEqual(anonRes.status, 503);
            assert.deepStrictEqual(anonRes.body, { status: 'draining' });
            assert.deepStrictEqual(anonRes.headers, { Connection: 'close' });
            assert.strictEqual(fullRes.status, 503);
            assert.deepStrictEqual(fullRes.body, {
              status: 'draining',
              mode,
              activeSessions,
            });
            assert.deepStrictEqual(fullRes.headers, { Connection: 'close' });
          } else {
            assert.strictEqual(anonRes.status, 200);
            assert.deepStrictEqual(anonRes.body, { status: 'ready' });
            assert.strictEqual(fullRes.status, 200);
            assert.deepStrictEqual(fullRes.body, {
              status: 'ready',
              mode,
              activeSessions,
            });
          }

          const methodNotAllowed = evaluateHealthEndpointResponse(
            route,
            nonGetMethod,
            {
              anonymous: true,
              version,
              mode,
              activeSessions,
              draining,
            },
          );
          assert.deepStrictEqual(methodNotAllowed, {
            status: 405,
            body: { error: 'Method Not Allowed' },
            headers: { Allow: 'GET' },
          });
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('SECURITY INVARIANT: evaluatePerRequestPat enforces disabled, duplicate, required, and trimmed PAT semantics', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(undefined),
          whitespaceArb,
          nonEmptyTokenArb,
          fc.array(fc.string({ maxLength: 16 }), {
            minLength: 1,
            maxLength: 3,
          }),
        ),
        fc.boolean(),
        fc.boolean(),
        (patHeader, allowPerRequestPat, requirePerRequestPat) => {
          const decision = evaluatePerRequestPat(patHeader, {
            allowPerRequestPat,
            requirePerRequestPat,
          });

          if (!allowPerRequestPat) {
            assert.deepStrictEqual(decision, { ok: true, pat: undefined });
            return;
          }

          if (Array.isArray(patHeader)) {
            assert.strictEqual(decision.ok, false);
            assert.strictEqual(decision.error.status, 401);
            assert.strictEqual(decision.error.code, -32000);
            assert.strictEqual(
              decision.error.message,
              'Unauthorized: Duplicate X-Azure-DevOps-PAT headers are not allowed',
            );
            return;
          }

          const trimmed =
            typeof patHeader === 'string' && patHeader.trim().length > 0
              ? patHeader.trim()
              : undefined;

          if (requirePerRequestPat && trimmed === undefined) {
            assert.strictEqual(decision.ok, false);
            assert.strictEqual(decision.error.status, 401);
            assert.strictEqual(decision.error.code, -32000);
            assert.strictEqual(
              decision.error.message,
              'Unauthorized: X-Azure-DevOps-PAT header is required',
            );
            return;
          }

          assert.deepStrictEqual(decision, { ok: true, pat: trimmed });
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('SECURITY INVARIANT: verifySessionPatBinding rejects mismatched, missing, wrong-length digests, and unexpected PATs; hashPat is deterministic and collision-distinct', async () => {
    await fc.assert(
      fc.property(
        nonEmptyTokenArb,
        nonEmptyTokenArb,
        fc.constantFrom(0, 1, 16, 31, 33, 64),
        (boundPat, otherPat, wrongLen) => {
          const boundDigest = hashPat(boundPat);
          // hashPat determinism and SHA-256 32-byte digest length
          assert.strictEqual(boundDigest.length, 32);
          assert.strictEqual(boundDigest.equals(hashPat(boundPat)), true);
          if (otherPat !== boundPat) {
            assert.strictEqual(boundDigest.equals(hashPat(otherPat)), false);
          }

          // Matching PAT always passes
          assert.deepStrictEqual(
            verifySessionPatBinding(true, boundDigest, boundPat),
            { ok: true },
          );

          // Wrong-length boundDigest buffers must NEVER throw RangeError from timingSafeEqual
          const wrongLenResult = verifySessionPatBinding(
            true,
            Buffer.alloc(wrongLen),
            boundPat,
          );
          assert.strictEqual(wrongLenResult.ok, false);
          assert.strictEqual(wrongLenResult.error.status, 401);
          assert.strictEqual(wrongLenResult.error.code, -32000);

          // Missing PAT on a bound session always fails with 401
          const missingResult = verifySessionPatBinding(
            true,
            boundDigest,
            undefined,
          );
          assert.strictEqual(missingResult.ok, false);
          assert.strictEqual(missingResult.error.status, 401);
          assert.strictEqual(missingResult.error.code, -32000);

          // Distinct PAT on a bound session always fails with 401
          if (otherPat !== boundPat) {
            const mismatchResult = verifySessionPatBinding(
              true,
              boundDigest,
              otherPat,
            );
            assert.strictEqual(mismatchResult.ok, false);
            assert.strictEqual(mismatchResult.error.status, 401);
            assert.strictEqual(mismatchResult.error.code, -32000);
          }

          // Unbound session accepts missing PAT and rejects any unexpected PAT
          assert.deepStrictEqual(
            verifySessionPatBinding(true, undefined, undefined),
            { ok: true },
          );
          const unexpectedResult = verifySessionPatBinding(
            true,
            undefined,
            boundPat,
          );
          assert.strictEqual(unexpectedResult.ok, false);
          assert.strictEqual(unexpectedResult.error.status, 401);
          assert.strictEqual(unexpectedResult.error.code, -32000);

          // When allowPerRequestPat is false, check is bypassed
          assert.deepStrictEqual(
            verifySessionPatBinding(false, boundDigest, undefined),
            { ok: true },
          );
          assert.deepStrictEqual(
            verifySessionPatBinding(false, undefined, boundPat),
            { ok: true },
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('isInitializePayload rejects batch arrays, null, primitives, and case mismatches while accepting plain initialize objects', async () => {
    for (const nonInit of [
      null,
      undefined,
      'initialize',
      42,
      true,
      [],
      [{ jsonrpc: '2.0', id: 1, method: 'initialize' }],
      { method: 'Initialize' },
      { method: 'INITIALIZE' },
      { method: 'initialize ' },
      { method: 'tools/list' },
      {},
    ]) {
      assert.strictEqual(isInitializePayload(nonInit), false);
    }

    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1000 }),
        fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.string()),
        (id, extra) => {
          const payload = {
            ...extra,
            jsonrpc: '2.0',
            id,
            method: 'initialize',
          };
          assert.strictEqual(isInitializePayload(payload), true);
          assert.strictEqual(isInitializePayload([payload]), false);
        },
      ),
      { numRuns: 80 },
    );
  });

  void it('parseJsonRpcRequestBody enforces 415 Content-Type, 400/-32700 JSON parse, and optional initialize requirement', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(undefined),
          fc.constant('text/plain'),
          fc.constant('text/html; charset=utf-8'),
          fc.constant('application/octet-stream'),
          fc.constant(['application/json']),
        ),
        fc.string({ maxLength: 64 }),
        fc.boolean(),
        (badContentType, rawText, requireInitialize) => {
          assert.strictEqual(isJsonContentType(badContentType), false);
          const result = parseJsonRpcRequestBody(badContentType, rawText, {
            requireInitialize,
          });
          assert.strictEqual(result.ok, false);
          assert.strictEqual(result.error.status, 415);
          assert.strictEqual(result.error.code, -32000);
        },
      ),
      { numRuns: 150 },
    );

    await fc.assert(
      fc.property(
        fc.constantFrom(
          'application/json',
          'APPLICATION/JSON',
          'application/json; charset=utf-8',
          '  Application/Json ; charset=UTF-8 ',
        ),
        fc.constantFrom('{', '[1, 2', 'undefined', '{bad: true}', ''),
        fc.boolean(),
        (jsonContentType, invalidJson, requireInitialize) => {
          assert.strictEqual(isJsonContentType(jsonContentType), true);
          const result = parseJsonRpcRequestBody(jsonContentType, invalidJson, {
            requireInitialize,
          });
          assert.strictEqual(result.ok, false);
          assert.strictEqual(result.error.status, 400);
          assert.strictEqual(result.error.code, -32700);
          assert.strictEqual(result.error.message, 'Parse error: Invalid JSON');
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(fc.jsonValue(), fc.boolean(), (value, requireInitialize) => {
        const rawText = JSON.stringify(value);
        const result = parseJsonRpcRequestBody('application/json', rawText, {
          requireInitialize,
        });
        // Independent structural oracle (does NOT invoke SUT isInitializePayload)
        const expectedInit =
          typeof value === 'object' &&
          value !== null &&
          !Array.isArray(value) &&
          Object.hasOwn(value, 'method') &&
          (value as Record<string, unknown>)['method'] === 'initialize';

        if (requireInitialize && !expectedInit) {
          assert.strictEqual(result.ok, false);
          assert.strictEqual(result.error.status, 400);
          assert.strictEqual(result.error.code, -32000);
          assert.strictEqual(
            result.error.message,
            'Bad Request: Mcp-Session-Id header is required',
          );
        } else {
          assert.strictEqual(result.ok, true);
          assert.deepStrictEqual(result.body, JSON.parse(rawText));
        }
      }),
      { numRuns: 200 },
    );

    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 1000 }), (id) => {
        const initBody = { jsonrpc: '2.0', id, method: 'initialize' };
        const result = parseJsonRpcRequestBody(
          'application/json; charset=utf-8',
          JSON.stringify(initBody),
          { requireInitialize: true },
        );
        assert.deepStrictEqual(result, { ok: true, body: initBody });
      }),
      { numRuns: 50 },
    );
  });

  void it('classifyStatefulMcpRequest validates method allowlist, duplicate headers, and initialize vs session dispatch', async () => {
    await fc.assert(
      fc.property(
        unsupportedStatefulMethodArb,
        fc.oneof(
          fc.constant(undefined),
          nonEmptyTokenArb,
          fc.array(nonEmptyTokenArb, { minLength: 1, maxLength: 2 }),
        ),
        (badMethod, sessionHeader) => {
          const decision = classifyStatefulMcpRequest(badMethod, sessionHeader);
          assert.deepStrictEqual(decision, {
            kind: 'error',
            error: {
              status: 405,
              code: -32000,
              message: 'Method not allowed.',
              headers: { Allow: 'GET, POST, DELETE' },
            },
          });
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.constantFrom('GET', 'POST', 'DELETE', 'get', 'post', 'delete'),
        fc.array(fc.string({ maxLength: 24 }), { minLength: 1, maxLength: 3 }),
        (method, duplicateHeaders) => {
          const decision = classifyStatefulMcpRequest(method, duplicateHeaders);
          assert.deepStrictEqual(decision, {
            kind: 'error',
            error: {
              status: 400,
              code: -32000,
              message:
                'Bad Request: Duplicate Mcp-Session-Id headers are not allowed',
            },
          });
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.constantFrom('GET', 'DELETE', 'get', 'delete', undefined),
        fc.oneof(fc.constant(undefined), whitespaceArb),
        (method, emptyHeader) => {
          const decision = classifyStatefulMcpRequest(method, emptyHeader);
          assert.deepStrictEqual(decision, {
            kind: 'error',
            error: {
              status: 400,
              code: -32000,
              message: 'Bad Request: Mcp-Session-Id header is required',
            },
          });
        },
      ),
      { numRuns: 100 },
    );

    await fc.assert(
      fc.property(
        fc.constantFrom('POST', 'post'),
        fc.oneof(fc.constant(undefined), whitespaceArb),
        (postMethod, emptyHeader) => {
          assert.deepStrictEqual(
            classifyStatefulMcpRequest(postMethod, emptyHeader),
            { kind: 'initialize' },
          );
        },
      ),
      { numRuns: 50 },
    );

    await fc.assert(
      fc.property(
        fc.constantFrom('GET', 'POST', 'DELETE', 'get', 'post', 'delete'),
        whitespaceArb,
        nonEmptyTokenArb,
        whitespaceArb,
        (method, padLeft, token, padRight) => {
          const decision = classifyStatefulMcpRequest(
            method,
            `${padLeft}${token}${padRight}`,
          );
          assert.deepStrictEqual(decision, {
            kind: 'session',
            method: method.toUpperCase(),
            sessionId: token.trim(),
          });
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('evaluatePostBodySessionGuard ALWAYS returns 503 when draining even if entryCleanedUp is true and sessionStillExists is false', async () => {
    await fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (draining, entryCleanedUp, sessionStillExists) => {
          const error = evaluatePostBodySessionGuard({
            draining,
            entryCleanedUp,
            sessionStillExists,
          });

          if (draining) {
            assert.deepStrictEqual(error, {
              status: 503,
              code: -32000,
              message: 'Server is shutting down',
              headers: { Connection: 'close' },
            });
          } else if (entryCleanedUp || !sessionStillExists) {
            assert.deepStrictEqual(error, {
              status: 404,
              code: -32001,
              message: 'Session not found',
            });
          } else {
            assert.strictEqual(error, undefined);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('selectIdleSessionIds obeys monotonicity in nowMs, anti-monotonicity in idleTimeoutMs, exact cutoff equality, openResponses protection, and Iterable inputs', async () => {
    const candidateArb: fc.Arbitrary<IdleSessionCandidate> = fc.record({
      sessionId: nonEmptyTokenArb,
      openResponses: fc.integer({ min: 0, max: 5 }),
      lastActive: fc.integer({ min: 0, max: 10_000 }),
    });

    await fc.assert(
      fc.property(
        fc.array(candidateArb, { maxLength: 30 }),
        fc.integer({ min: 0, max: 12_000 }),
        fc.integer({ min: 0, max: 12_000 }),
        fc.integer({ min: 1, max: 5_000 }),
        fc.integer({ min: 1, max: 5_000 }),
        (candidates, nowA, nowB, timeoutA, timeoutB) => {
          const uniqueCandidates = candidates.map((c, idx) => ({
            ...c,
            sessionId: `sess-${idx}-${c.sessionId}`,
          }));
          const nowLow = Math.min(nowA, nowB);
          const nowHigh = Math.max(nowA, nowB);
          const timeoutLow = Math.min(timeoutA, timeoutB);
          const timeoutHigh = Math.max(timeoutA, timeoutB);

          // Works identically across Array, Map.values(), and generator Iterable inputs
          const byArray = selectIdleSessionIds(
            uniqueCandidates,
            nowLow,
            timeoutLow,
          );
          const asMap = new Map(
            uniqueCandidates.map((c) => [c.sessionId, c] as const),
          );
          const byMapValues = selectIdleSessionIds(
            asMap.values(),
            nowLow,
            timeoutLow,
          );
          function* gen(): Generator<IdleSessionCandidate> {
            for (const c of uniqueCandidates) {
              yield c;
            }
          }
          const byGenerator = selectIdleSessionIds(gen(), nowLow, timeoutLow);
          assert.deepStrictEqual(byMapValues, byArray);
          assert.deepStrictEqual(byGenerator, byArray);

          // openResponses > 0 is NEVER reaped even at nowHigh with minimum timeout
          const reapedAtHighNow = new Set(
            selectIdleSessionIds(uniqueCandidates, nowHigh, timeoutLow),
          );
          for (const candidate of uniqueCandidates) {
            if (candidate.openResponses > 0) {
              assert.strictEqual(
                reapedAtHighNow.has(candidate.sessionId),
                false,
              );
            }
          }

          // Monotonicity in nowMs: nowLow <= nowHigh => reaped(nowLow) ⊆ reaped(nowHigh)
          for (const id of byArray) {
            assert.strictEqual(reapedAtHighNow.has(id), true);
          }

          // Anti-monotonicity in idleTimeoutMs: timeoutLow <= timeoutHigh => reaped(timeoutHigh) ⊆ reaped(timeoutLow)
          const reapedAtHighTimeout = selectIdleSessionIds(
            uniqueCandidates,
            nowLow,
            timeoutHigh,
          );
          const reapedAtLowTimeoutSet = new Set(byArray);
          for (const id of reapedAtHighTimeout) {
            assert.strictEqual(reapedAtLowTimeoutSet.has(id), true);
          }

          // Exact cutoff equality: lastActive === nowMs - idleTimeoutMs IS reaped, +1 is NOT
          const cutoff = nowLow - timeoutLow;
          const boundarySessions: IdleSessionCandidate[] = [
            { sessionId: 'at-cutoff', openResponses: 0, lastActive: cutoff },
            {
              sessionId: 'one-ms-after',
              openResponses: 0,
              lastActive: cutoff + 1,
            },
            {
              sessionId: 'at-cutoff-busy',
              openResponses: 1,
              lastActive: cutoff,
            },
          ];
          assert.deepStrictEqual(
            selectIdleSessionIds(boundarySessions, nowLow, timeoutLow),
            ['at-cutoff'],
          );
        },
      ),
      { numRuns: 200 },
    );
  });
});
