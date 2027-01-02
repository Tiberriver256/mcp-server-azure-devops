import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  buildOAuthResourceMetadataUrl,
  formatBearerChallengeWithResourceMetadata,
} from './http-policy.ts';

interface ParsedChallenge {
  readonly scheme: string;
  readonly params: ReadonlyMap<string, string>;
}

/**
 * Independent RFC 6750 / RFC 9110 `WWW-Authenticate` Bearer challenge parser
 * oracle implementing `auth-scheme 1*SP #( auth-param )` with token and
 * `quoted-string` (`quoted-pair` unescaping).
 */
function oracleParseWwwAuthenticate(header: string): ParsedChallenge {
  const input = header.trim();
  const spaceIdx = input.search(/[ \t]/);
  if (spaceIdx === -1) {
    return { scheme: input.toLowerCase(), params: new Map() };
  }
  const scheme = input.slice(0, spaceIdx).toLowerCase();
  const params = new Map<string, string>();
  let i = spaceIdx;

  const skipOws = () => {
    while (i < input.length && (input[i] === ' ' || input[i] === '\t')) {
      i += 1;
    }
  };

  while (i < input.length) {
    skipOws();
    if (i >= input.length) {
      break;
    }
    // Parse token name
    const nameStart = i;
    while (i < input.length) {
      const tokenChar = input[i];
      if (
        tokenChar === undefined ||
        !/^[A-Za-z0-9!#$%&'*+\-.^_`|~]$/.test(tokenChar)
      ) {
        break;
      }
      i += 1;
    }
    const name = input.slice(nameStart, i).toLowerCase();
    assert.ok(
      name.length > 0,
      `Expected param name at offset ${nameStart} in ${header}`,
    );
    skipOws();
    assert.strictEqual(
      input[i],
      '=',
      `Expected '=' after ${name} in ${header}`,
    );
    i += 1;
    skipOws();

    let value = '';
    if (input[i] === '"') {
      i += 1;
      let closed = false;
      while (i < input.length) {
        const ch = input[i];
        if (ch === '\\') {
          i += 1;
          assert.ok(i < input.length, `Dangling escape in ${header}`);
          value += input[i];
          i += 1;
        } else if (ch === '"') {
          i += 1;
          closed = true;
          break;
        } else {
          value += ch;
          i += 1;
        }
      }
      assert.strictEqual(
        closed,
        true,
        `Unterminated quoted-string in ${header}`,
      );
    } else {
      const valStart = i;
      while (
        i < input.length &&
        input[i] !== ',' &&
        input[i] !== ' ' &&
        input[i] !== '\t'
      ) {
        i += 1;
      }
      value = input.slice(valStart, i);
    }

    assert.strictEqual(
      params.has(name),
      false,
      `Duplicate auth-param "${name}" in ${header}`,
    );
    params.set(name, value);

    skipOws();
    if (i < input.length) {
      assert.strictEqual(
        input[i],
        ',',
        `Expected ',' separator at offset ${i} in ${header}`,
      );
      i += 1;
    }
  }

  return { scheme, params };
}

const originArb = fc.oneof(
  fc
    .tuple(
      fc.constantFrom('http', 'https'),
      fc.stringMatching(/^[a-z0-9][a-z0-9.-]{0,20}[a-z0-9]$/),
      fc.option(fc.integer({ min: 1, max: 65535 }), { nil: undefined }),
    )
    .map(([scheme, host, port]) =>
      port !== undefined
        ? `${scheme}://${host}:${port}`
        : `${scheme}://${host}`,
    ),
);

const scopeArb = fc
  .tuple(
    fc.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    ),
    fc.constantFrom('Mcp.Invoke', 'user_impersonation', 'Tools.Read'),
  )
  .map(([cid, scp]) => `api://${cid}/${scp}`);

const errorCodeArb = fc.constantFrom(
  'invalid_token',
  'insufficient_scope',
  'insufficient_claims',
);

void describe('RFC 9728 / RFC 6750 WWW-Authenticate challenge differential tests', () => {
  void it('formatted Bearer challenges parse cleanly under independent RFC 6750/9110 parser oracle with exact resource_metadata and preserved params', async () => {
    await fc.assert(
      fc.property(
        originArb,
        scopeArb,
        fc.option(errorCodeArb, { nil: undefined }),
        fc.option(fc.stringMatching(/^[A-Za-z0-9+/=]{8,32}$/), {
          nil: undefined,
        }),
        (origin, scope, errorCode, claims) => {
          const metadataUrl = buildOAuthResourceMetadataUrl(origin);
          const baseParts: string[] = [];
          if (errorCode) {
            baseParts.push(`error="${errorCode}"`);
          }
          baseParts.push(`scope="${scope}"`);
          if (claims) {
            baseParts.push(`claims="${claims}"`);
          }
          const existing =
            baseParts.length > 0 ? `Bearer ${baseParts.join(', ')}` : 'Bearer';

          const formatted = formatBearerChallengeWithResourceMetadata(
            existing,
            metadataUrl,
          );
          // Must never contain CR or LF (header injection guard)
          assert.strictEqual(/[\r\n]/.test(formatted), false);

          const parsed = oracleParseWwwAuthenticate(formatted);
          assert.strictEqual(parsed.scheme, 'bearer');
          assert.strictEqual(
            parsed.params.get('resource_metadata'),
            metadataUrl,
          );
          assert.strictEqual(parsed.params.get('scope'), scope);
          if (errorCode) {
            assert.strictEqual(parsed.params.get('error'), errorCode);
          }
          if (claims) {
            assert.strictEqual(parsed.params.get('claims'), claims);
          }

          // Bare challenge and undefined challenge also parse cleanly
          const fromEmpty = oracleParseWwwAuthenticate(
            formatBearerChallengeWithResourceMetadata(undefined, metadataUrl),
          );
          assert.strictEqual(fromEmpty.scheme, 'bearer');
          assert.strictEqual(fromEmpty.params.size, 1);
          assert.strictEqual(
            fromEmpty.params.get('resource_metadata'),
            metadataUrl,
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});
