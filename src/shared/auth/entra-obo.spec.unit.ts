import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AzureDevOpsValidationError } from '../errors/index.ts';
import { SigningKeyServiceError } from './entra-jwt.ts';
import { signJwt } from '../test/jwt.ts';
import {
  createEntraRequestAuthenticator,
  createEntraUserTokenVerifier,
  extractBearerToken,
  mapOboFailure,
  resolveEntraOboOptions,
} from './entra-obo.ts';
import type { EntraOboOptions, VerifiedEntraUser } from './entra-obo.ts';
import type { TokenCredentialLike } from './auth-factory.ts';

const TENANT = '11111111-1111-1111-1111-111111111111';
const CLIENT = '22222222-2222-2222-2222-222222222222';
const OTHER_TENANT = '99999999-9999-9999-9999-999999999999';
const ORG_URL = 'https://dev.azure.com/contoso';

const OPTIONS: EntraOboOptions = {
  tenantId: TENANT,
  clientId: CLIENT,
  audiences: [`api://${CLIENT}`, CLIENT],
  requiredScope: 'Mcp.Invoke',
  clientSecret: 'test-secret',
};

const PRIMARY_RSA_KEY_PAIR = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
let secondaryRsaKeyPair: typeof PRIMARY_RSA_KEY_PAIR | undefined;

function getTestRsaKeyPair(alternateKey = false) {
  if (!alternateKey) {
    return PRIMARY_RSA_KEY_PAIR;
  }
  secondaryRsaKeyPair ??= generateKeyPairSync('rsa', { modulusLength: 2048 });
  return secondaryRsaKeyPair;
}

async function makeSigner(options: { alternateKey?: boolean } = {}) {
  const { publicKey, privateKey } = getTestRsaKeyPair(options.alternateKey);
  const sign = async (
    claims: Record<string, unknown>,
    overrides: { iss?: string; aud?: string; exp?: number } = {},
  ): Promise<string> => {
    const now = Math.floor(Date.now() / 1000);
    return await Promise.resolve(
      signJwt(
        privateKey,
        { alg: 'RS256', typ: 'JWT', kid: 'test-kid' },
        {
          tid: TENANT,
          oid: 'oid-alice',
          upn: 'alice@contoso.com',
          scp: 'Mcp.Invoke',
          iss:
            overrides.iss ?? `https://login.microsoftonline.com/${TENANT}/v2.0`,
          aud: overrides.aud ?? CLIENT,
          iat: now,
          exp: overrides.exp ?? now + 3600,
          ...claims,
        },
      ),
    );
  };
  return {
    sign,
    publicKey,
    privateKey,
    getKey: async () => await Promise.resolve(publicKey),
  };
}

function fakeRequest(authorization?: string): IncomingMessage {
  return {
    headers: authorization === undefined ? {} : { authorization },
  } as IncomingMessage;
}

void describe('resolveEntraOboOptions', () => {
  const base = {
    AZURE_DEVOPS_OBO_TENANT_ID: TENANT,
    AZURE_DEVOPS_OBO_CLIENT_ID: CLIENT,
  };

  void it('defaults the audience to api://<client> and the scope to Mcp.Invoke', () => {
    const options = resolveEntraOboOptions({
      ...base,
      AZURE_DEVOPS_OBO_CLIENT_SECRET: 's',
    });
    assert.deepEqual(options.audiences, [`api://${CLIENT}`, CLIENT]);
    assert.equal(options.requiredScope, 'Mcp.Invoke');
  });

  void it('requires exactly one app credential', () => {
    assert.throws(
      () => resolveEntraOboOptions(base),
      AzureDevOpsValidationError,
    );
    assert.throws(
      () =>
        resolveEntraOboOptions({
          ...base,
          AZURE_DEVOPS_OBO_CLIENT_SECRET: 's',
          AZURE_DEVOPS_OBO_CLIENT_CERTIFICATE_PATH: '/c.pem',
        }),
      AzureDevOpsValidationError,
    );
  });

  void it('rejects non-GUID tenant and client ids', () => {
    assert.throws(
      () =>
        resolveEntraOboOptions({
          ...base,
          AZURE_DEVOPS_OBO_TENANT_ID: 'contoso.onmicrosoft.com',
          AZURE_DEVOPS_OBO_CLIENT_SECRET: 's',
        }),
      AzureDevOpsValidationError,
    );
  });
});

void describe('extractBearerToken', () => {
  void it('reads only well-formed Bearer headers', () => {
    assert.equal(
      extractBearerToken(fakeRequest('Bearer abc.def.ghi')),
      'abc.def.ghi',
    );
    assert.equal(extractBearerToken(fakeRequest('bearer  tok')), 'tok');
    assert.equal(extractBearerToken(fakeRequest('Basic abc')), undefined);
    assert.equal(extractBearerToken(fakeRequest('Bearer a b')), undefined);
    assert.equal(extractBearerToken(fakeRequest()), undefined);
  });
});

void describe('createEntraUserTokenVerifier', () => {
  void it('accepts a delegated v2 token for this app and tenant', async () => {
    const { sign, getKey } = await makeSigner();
    const verify = createEntraUserTokenVerifier(OPTIONS, { getKey });
    const user = await verify(await sign({}));
    assert.deepEqual(user, {
      oid: 'oid-alice',
      tid: TENANT,
      upn: 'alice@contoso.com',
    });
  });

  void it('accepts a v1 token (sts.windows.net issuer, api:// audience)', async () => {
    const { sign, getKey } = await makeSigner();
    const verify = createEntraUserTokenVerifier(OPTIONS, { getKey });
    const token = await sign(
      {},
      { iss: `https://sts.windows.net/${TENANT}/`, aud: `api://${CLIENT}` },
    );
    assert.equal((await verify(token)).oid, 'oid-alice');
  });

  const rejections: Array<
    [
      string,
      Record<string, unknown>,
      { iss?: string; aud?: string; exp?: number },
    ]
  > = [
    ['a token for another audience', {}, { aud: 'api://someone-else' }],
    [
      'a token from another tenant issuer',
      {},
      { iss: `https://login.microsoftonline.com/${OTHER_TENANT}/v2.0` },
    ],
    ['a tid that does not match the tenant', { tid: OTHER_TENANT }, {}],
    ['an expired token', {}, { exp: Math.floor(Date.now() / 1000) - 3600 }],
    ['a token without the required scope', { scp: 'User.Read' }, {}],
    ['an app-only token', { idtyp: 'app', scp: undefined }, {}],
    ['a token without oid', { oid: undefined }, {}],
  ];
  for (const [label, claims, overrides] of rejections) {
    void it(`rejects ${label}`, async () => {
      const { sign, getKey } = await makeSigner();
      const verify = createEntraUserTokenVerifier(OPTIONS, { getKey });
      await assert.rejects(verify(await sign(claims, overrides)));
    });
  }

  void it('rejects a token signed by a different key', async () => {
    const { sign } = await makeSigner();
    const other = await makeSigner({ alternateKey: true });
    const verify = createEntraUserTokenVerifier(OPTIONS, {
      getKey: other.getKey,
    });
    await assert.rejects(verify(await sign({})));
  });
});

function recordingCredentialFactory(token = 'ado-token') {
  const assertions: string[] = [];
  const factory = (assertion: string): Promise<TokenCredentialLike> => {
    assertions.push(assertion);
    return Promise.resolve({
      getToken: () =>
        Promise.resolve({
          token: `${token}-for-${assertion.slice(-8)}`,
          expiresOnTimestamp: Date.now() + 3_600_000,
        }),
    });
  };
  return { assertions, factory };
}

void describe('createEntraRequestAuthenticator', () => {
  void it('returns 401 with a challenge when no bearer token is sent', async () => {
    const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
      verifyToken: () => Promise.reject(new Error('unused')),
      createCredential: recordingCredentialFactory().factory,
    });
    const result = await authenticate(fakeRequest());
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
    assert.equal(result.status, 401);
    assert.equal(result.countsAsAuthFailure, true);
    assert.match(result.wwwAuthenticate ?? '', /^Bearer scope="api:\/\//);
  });

  void it('returns 401 invalid_token when verification fails', async () => {
    const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
      verifyToken: () => Promise.reject(new Error('bad signature')),
      createCredential: recordingCredentialFactory().factory,
    });
    const result = await authenticate(fakeRequest('Bearer x.y.z'));
    assert.ok(!result.ok);
    assert.equal(result.status, 401);
    assert.match(result.wwwAuthenticate ?? '', /invalid_token/);
  });

  void it('exchanges exactly the caller token, per user, and caches per token', async () => {
    const { sign, getKey } = await makeSigner();
    const { assertions, factory } = recordingCredentialFactory();
    const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
      verifyToken: createEntraUserTokenVerifier(OPTIONS, { getKey }),
      createCredential: factory,
    });

    const alice = await sign({});
    const bob = await sign({ oid: 'oid-bob', upn: 'bob@contoso.com' });

    const [a1, b1] = await Promise.all([
      authenticate(fakeRequest(`Bearer ${alice}`)),
      authenticate(fakeRequest(`Bearer ${bob}`)),
    ]);
    const a2 = await authenticate(fakeRequest(`Bearer ${alice}`));
    assert.ok(a1.ok && b1.ok && a2.ok);

    assert.equal(a1.user.oid, 'oid-alice');
    assert.equal(b1.user.oid, 'oid-bob');
    assert.deepEqual([...assertions].sort(), [alice, bob].sort());

    // Each user gets their own Azure DevOps token; the cached provider is reused.
    assert.equal(
      await a1.authProvider.getAuthorizationHeader(),
      `Bearer ado-token-for-${alice.slice(-8)}`,
    );
    assert.equal(
      await b1.authProvider.getAuthorizationHeader(),
      `Bearer ado-token-for-${bob.slice(-8)}`,
    );
    assert.equal(a1.authProvider, a2.authProvider);
  });

  void it('maps an OBO failure to an HTTP error before any MCP work', async () => {
    const { sign, getKey } = await makeSigner();
    const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
      verifyToken: createEntraUserTokenVerifier(OPTIONS, { getKey }),
      createCredential: () =>
        Promise.resolve({
          getToken: () =>
            Promise.reject(
              new Error(
                'AADSTS65001: The user or administrator has not consented',
              ),
            ),
        }),
    });
    const result = await authenticate(fakeRequest(`Bearer ${await sign({})}`));
    assert.ok(!result.ok);
    assert.equal(result.status, 403);
  });
});

void describe('mapOboFailure', () => {
  const user: VerifiedEntraUser = { oid: 'oid-alice', tid: TENANT };
  const challenge = 'Bearer error="invalid_token"';

  void it('returns a claims challenge for Conditional Access step-up', () => {
    const error = Object.assign(
      new Error('interaction_required: AADSTS50076 MFA required'),
      { claims: '{"access_token":{"acrs":{"essential":true,"value":"c1"}}}' },
    );
    const result = mapOboFailure(error, user, challenge);
    assert.ok(!result.ok);
    assert.equal(result.status, 401);
    assert.equal(result.countsAsAuthFailure, false);
    assert.match(result.wwwAuthenticate ?? '', /insufficient_claims/);
  });

  void it('treats an unexchangeable assertion as a caller auth failure', () => {
    const result = mapOboFailure(
      new Error('invalid_grant AADSTS50013: Assertion failed'),
      user,
      challenge,
    );
    assert.ok(!result.ok);
    assert.equal(result.status, 401);
    assert.equal(result.countsAsAuthFailure, true);
  });

  void it('returns 502 for token-service failures that are not the caller', () => {
    const result = mapOboFailure(new Error('ETIMEDOUT'), user, challenge);
    assert.ok(!result.ok);
    assert.equal(result.status, 502);
  });
});

void describe('createEntraRequestAuthenticator (review follow-ups)', () => {
  void it('keeps the Conditional Access claims challenge through the auth provider', async () => {
    const { sign, getKey } = await makeSigner();
    const claims = '{"access_token":{"acrs":{"essential":true,"value":"c1"}}}';
    const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
      verifyToken: createEntraUserTokenVerifier(OPTIONS, { getKey }),
      createCredential: () =>
        Promise.resolve({
          getToken: () =>
            Promise.reject(
              Object.assign(
                new Error('interaction_required: AADSTS50076 MFA required'),
                { claims },
              ),
            ),
        }),
    });
    const result = await authenticate(fakeRequest(`Bearer ${await sign({})}`));
    assert.ok(!result.ok);
    assert.equal(result.status, 401);
    assert.equal(
      result.wwwAuthenticate,
      `Bearer error="insufficient_claims", claims="${Buffer.from(claims, 'utf8').toString('base64')}"`,
    );
  });

  void it('exchanges a token once when concurrent requests carry it', async () => {
    const { sign, getKey } = await makeSigner();
    let credentials = 0;
    let exchanges = 0;
    const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
      verifyToken: createEntraUserTokenVerifier(OPTIONS, { getKey }),
      createCredential: async () => {
        credentials += 1;
        await delay(20);
        return {
          getToken: () => {
            exchanges += 1;
            return Promise.resolve({
              token: 'ado-token',
              expiresOnTimestamp: Date.now() + 3_600_000,
            });
          },
        };
      },
    });
    const token = await sign({});
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => authenticate(fakeRequest(`Bearer ${token}`))),
    );
    assert.ok(results.every((r) => r.ok));
    assert.equal(credentials, 1);
    assert.equal(exchanges, 1);
  });
});

void describe('createEntraRequestAuthenticator signing-key failures', () => {
  const keyServiceFailures: Array<[string, Error]> = [
    [
      'a signing-key fetch timeout',
      new SigningKeyServiceError('could not fetch signing keys: timed out'),
    ],
    [
      'a non-200 signing-key response',
      new SigningKeyServiceError('signing keys endpoint returned HTTP 503'),
    ],
  ];
  for (const [label, error] of keyServiceFailures) {
    void it(`returns 502 without counting an auth failure for ${label}`, async () => {
      const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
        verifyToken: () => Promise.reject(error),
        createCredential: recordingCredentialFactory().factory,
      });
      const result = await authenticate(fakeRequest('Bearer x.y.z'));
      assert.ok(!result.ok);
      assert.equal(result.status, 502);
      assert.equal(result.countsAsAuthFailure, false);
    });
  }

  void it('still treats a bad token as the caller’s auth failure', async () => {
    const authenticate = createEntraRequestAuthenticator(OPTIONS, ORG_URL, {
      verifyToken: () =>
        Promise.reject(
          Object.assign(new Error('"exp" claim timestamp check failed'), {
            code: 'ERR_JWT_EXPIRED',
          }),
        ),
      createCredential: recordingCredentialFactory().factory,
    });
    const result = await authenticate(fakeRequest('Bearer x.y.z'));
    assert.ok(!result.ok);
    assert.equal(result.status, 401);
    assert.equal(result.countsAsAuthFailure, true);
  });
});
