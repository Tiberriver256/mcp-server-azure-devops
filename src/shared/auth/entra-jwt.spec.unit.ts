import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { describe, it } from 'node:test';
import { signJwt } from '../test/jwt.ts';
import {
  SigningKeyServiceError,
  createJwksKeyResolver,
  verifyRs256Jwt,
} from './entra-jwt.ts';

const ISSUER = 'https://login.microsoftonline.com/tenant/v2.0';
const AUDIENCE = 'api://server';
const NOW = 1_800_000_000;

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const getKey = (): Promise<KeyObject> => Promise.resolve(publicKey);
const expected = {
  issuers: [ISSUER],
  audiences: [AUDIENCE],
  clockToleranceSeconds: 60,
  nowSeconds: NOW,
};

function token(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
  key: KeyObject = privateKey,
): string {
  return signJwt(
    key,
    { alg: 'RS256', typ: 'JWT', kid: 'k1', ...header },
    { iss: ISSUER, aud: AUDIENCE, exp: NOW + 600, ...claims },
  );
}

void describe('verifyRs256Jwt', () => {
  void it('accepts a valid token and an audience array', async () => {
    assert.equal(
      (await verifyRs256Jwt(token(), getKey, expected))['iss'],
      ISSUER,
    );
    const multi = token({ aud: ['other', AUDIENCE] });
    assert.ok(await verifyRs256Jwt(multi, getKey, expected));
  });

  void it('accepts a token inside the clock tolerance', async () => {
    assert.ok(
      await verifyRs256Jwt(
        token({ exp: NOW - 30, nbf: NOW + 30 }),
        getKey,
        expected,
      ),
    );
  });

  const rejected: Array<[string, () => string]> = [
    [
      'alg none',
      () => {
        const [h, p] = token().split('.');
        const none = Buffer.from(
          JSON.stringify({ alg: 'none', kid: 'k1' }),
        ).toString('base64url');
        return `${none}.${p}.${h}`;
      },
    ],
    ['an HS256 header', () => token({}, { alg: 'HS256' })],
    ['a missing kid', () => token({}, { kid: undefined })],
    [
      'a tampered payload',
      () => {
        const [h, , sig] = token().split('.');
        const forged = Buffer.from(
          JSON.stringify({
            iss: ISSUER,
            aud: AUDIENCE,
            exp: NOW + 600,
            oid: 'mallory',
          }),
        ).toString('base64url');
        return `${h}.${forged}.${sig}`;
      },
    ],
    ['a signature from another key', () => token({}, {}, other.privateKey)],
    ['an expired token', () => token({ exp: NOW - 120 })],
    ['a missing exp', () => token({ exp: undefined })],
    ['a future nbf', () => token({ nbf: NOW + 120 })],
    ['a wrong issuer', () => token({ iss: 'https://evil.example/v2.0' })],
    ['a wrong audience', () => token({ aud: 'api://someone-else' })],
    ['a non-JWT string', () => 'not-a-jwt'],
    ['an empty segment', () => `${token().split('.')[0]}..sig`],
  ];
  for (const [label, make] of rejected) {
    void it(`rejects ${label}`, async () => {
      await assert.rejects(verifyRs256Jwt(make(), getKey, expected));
    });
  }
});

function jwksResponse(keys: KeyObject[], kids: string[]): Response {
  return new Response(
    JSON.stringify({
      keys: keys.map((key, i) => ({
        ...key.export({ format: 'jwk' }),
        kid: kids[i],
        use: 'sig',
      })),
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

void describe('createJwksKeyResolver', () => {
  void it('resolves a key by kid and caches the key set', async () => {
    let calls = 0;
    const resolve = createJwksKeyResolver('https://jwks', {
      fetch: () => {
        calls += 1;
        return Promise.resolve(jwksResponse([publicKey], ['k1']));
      },
    });
    assert.ok(await resolve('k1'));
    assert.ok(await resolve('k1'));
    assert.equal(calls, 1);
  });

  const outages: Array<[string, () => Promise<Response>]> = [
    ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
    [
      'an HTTP 500',
      () => Promise.resolve(new Response('oops', { status: 500 })),
    ],
    [
      'a non-JSON body',
      () => Promise.resolve(new Response('<html>', { status: 200 })),
    ],
    [
      'a key set with no RSA keys',
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ keys: [{ kty: 'EC', kid: 'k1' }] }), {
            status: 200,
          }),
        ),
    ],
  ];
  for (const [label, fetchImpl] of outages) {
    void it(`reports ${label} as a signing-key service failure`, async () => {
      const resolve = createJwksKeyResolver('https://jwks', {
        fetch: fetchImpl,
      });
      await assert.rejects(resolve('k1'), SigningKeyServiceError);
    });
  }

  void it('treats an unknown kid as a token problem, refetching at most once per cooldown', async () => {
    let calls = 0;
    let now = 1_000_000;
    const resolve = createJwksKeyResolver('https://jwks', {
      now: () => now,
      fetch: () => {
        calls += 1;
        return Promise.resolve(jwksResponse([publicKey], ['k1']));
      },
    });
    assert.ok(await resolve('k1'));
    now += 60_000;
    const unknown = await resolve('k2').then(
      () => 'resolved',
      (error: unknown) => error,
    );
    assert.ok(unknown instanceof Error);
    assert.ok(!(unknown instanceof SigningKeyServiceError));
    assert.equal(calls, 2, 'an unknown kid triggers one refetch');
    await assert.rejects(resolve('k2'));
    assert.equal(calls, 2, 'no second refetch inside the cooldown');
  });

  void it('escapes an attacker-supplied kid in its error message', async () => {
    const resolve = createJwksKeyResolver('https://jwks', {
      fetch: () => Promise.resolve(jwksResponse([publicKey], ['k1'])),
    });
    const error = await resolve('x\nentra-obo request: oid=forged').then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(error instanceof Error);
    assert.ok(!error.message.includes('\n'), 'no raw newline in the message');
  });

  void it('picks up a rotated key on refetch', async () => {
    let keys: [KeyObject[], string[]] = [[publicKey], ['k1']];
    let now = 1_000_000;
    const resolve = createJwksKeyResolver('https://jwks', {
      now: () => now,
      fetch: () => Promise.resolve(jwksResponse(...keys)),
    });
    assert.ok(await resolve('k1'));
    keys = [
      [publicKey, other.publicKey],
      ['k1', 'k2'],
    ];
    now += 60_000;
    assert.ok(await resolve('k2'));
  });
});
