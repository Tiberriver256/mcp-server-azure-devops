import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, test } from 'node:test';
import { loadHegel } from './test/hegel.ts';
import { verifyRs256Jwt, createJwksKeyResolver } from './auth/entra-jwt.ts';
import { resolveEntraOboOptions } from './auth/entra-obo.ts';
import { BoundedRingBuffer } from './events/ring-buffer.ts';
import {
  normalizeAdoWebhookPayload,
  verifyWebhookAuth,
} from './events/webhook-normalizer.ts';
import {
  canonicalizeEventResourceUri,
  matchesEventResourceUri,
  parseEventResourceUri,
} from './events/event-uri.ts';
import { matchesEventFilter } from './events/catalog.ts';
import {
  buildAdoResourceUri,
  isAdoEventResourceUri,
  parseAdoResourceUri,
} from './resources/ado-resource-uri.ts';
import { mapWithConcurrency } from './utils/concurrency.ts';
import { streamToBuffer } from './utils/stream.ts';
import { readZipArchive } from './utils/zip-reader.ts';

const SAFE_SEG = '^[a-zA-Z0-9_-]{1,10}$';

void describe('Round 2 Hegel property invariants (auth, events, URIs, utils)', () => {
  void test('verifyRs256Jwt rejects non-canonical base64url trailing bits', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const header = Buffer.from(
      JSON.stringify({ alg: 'RS256', kid: 'k1' }),
    ).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        iss: 'https://login.microsoftonline.com/t1/v2.0',
        aud: 'api://app',
        exp: 2_000_000_000,
      }),
    ).toString('base64url');
    const sigBuf = sign(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`, 'utf8'),
      privateKey,
    );
    const sig = sigBuf.toString('base64url');

    // Canonical token succeeds
    const verified = await verifyRs256Jwt(
      `${header}.${payload}.${sig}`,
      async () => publicKey,
      {
        issuers: ['https://login.microsoftonline.com/t1/v2.0'],
        audiences: ['api://app'],
        clockToleranceSeconds: 60,
        nowSeconds: 1_900_000_000,
      },
    );
    assert.strictEqual(verified['aud'], 'api://app');

    // Mutate trailing unused bits of a base64url segment (length % 4 === 2 or 3)
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const mutateTrailing = (seg: string): string | null => {
      if (seg.length % 4 === 0) {
        return null;
      }
      const last = seg[seg.length - 1];
      if (last === undefined) {
        return null;
      }
      const idx = alphabet.indexOf(last);
      const next = alphabet[(idx + 1) % alphabet.length];
      const candidate = seg.slice(0, -1) + next;
      if (
        Buffer.from(candidate, 'base64url').equals(
          Buffer.from(seg, 'base64url'),
        )
      ) {
        return candidate;
      }
      return null;
    };

    const mutatedSig = mutateTrailing(sig);
    assert.ok(mutatedSig !== null);
    await assert.rejects(
      () =>
        verifyRs256Jwt(
          `${header}.${payload}.${mutatedSig}`,
          async () => publicKey,
          {
            issuers: ['https://login.microsoftonline.com/t1/v2.0'],
            audiences: ['api://app'],
            clockToleranceSeconds: 60,
            nowSeconds: 1_900_000_000,
          },
        ),
      /compact JWT/,
    );
  });

  void test('createJwksKeyResolver does not refetch on clock=0 and resolveEntraOboOptions trims whitespace MI clientId', async () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    let fetches = 0;
    const resolver = createJwksKeyResolver('https://example.invalid/jwks', {
      now: () => 0,
      fetch: async () => {
        fetches += 1;
        return new Response(
          JSON.stringify({ keys: [{ ...jwk, kid: 'k0', use: 'sig' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    await resolver('k0');
    await resolver('k0');
    assert.strictEqual(fetches, 1);

    const opts = resolveEntraOboOptions({
      AZURE_DEVOPS_OBO_TENANT_ID: '11111111-1111-4111-8111-111111111111',
      AZURE_DEVOPS_OBO_CLIENT_ID: '22222222-2222-4222-8222-222222222222',
      AZURE_DEVOPS_OBO_CLIENT_SECRET: 's3cr3t',
      AZURE_DEVOPS_OBO_MANAGED_IDENTITY_CLIENT_ID: '   ',
    });
    assert.strictEqual(opts.managedIdentityClientId, undefined);
  });

  void test('BoundedRingBuffer handles fractional maxItems in (0, 1) without skipping unread entries', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const frac = tc.draw(
          gs.floats({
            minValue: 0.01,
            maxValue: 0.99,
            allowNan: false,
            allowInfinity: false,
          }),
        );
        const buf = new BoundedRingBuffer<number>({ maxEntries: 10 });
        const start = buf.headCursor;
        for (const v of [1, 2]) {
          buf.push(v);
        }
        const page = buf.readSince(start, frac);
        assert.strictEqual(page.items.length, 1);
        const firstPageItem = page.items[0];
        assert.ok(firstPageItem !== undefined);
        assert.strictEqual(firstPageItem.item, 1);
        assert.strictEqual(page.hasMore, true);
        assert.notStrictEqual(page.cursor, buf.headCursor);
      },
      { testCases: 50 },
    );
  });

  void test('webhook auth rejects non-base64 Basic tokens and normalizer enforces integer IDs and ISO timestamps', async () => {
    assert.strictEqual(
      verifyWebhookAuth(
        { authorization: 'Basic !!!not-base64!!!' },
        Buffer.from('{}'),
        'secret',
      ),
      false,
    );

    // Non-integer / negative workItemId is rejected instead of emitting an invalid schema value
    const fallbackTimestampIso = '2026-12-06T00:00:00.000Z';
    const rejectedNonInt = normalizeAdoWebhookPayload(
      {
        eventType: 'workitem.updated',
        createdDate: '1',
        resource: {
          workItemId: 1.5,
          revision: {
            id: -42,
            fields: {
              'System.TeamProject': 'Proj',
              'System.Title': 'Title',
            },
          },
        },
      },
      fallbackTimestampIso,
    );
    assert.strictEqual(rejectedNonInt.kind, 'ignored');

    // Valid integer workItemId with bogus non-ISO createdDate falls back to valid ISO timestamp
    const normalized = normalizeAdoWebhookPayload(
      {
        eventType: 'workitem.updated',
        createdDate: '1',
        resource: {
          workItemId: 42,
          revision: {
            id: 42,
            fields: {
              'System.TeamProject': 'Proj',
              'System.Title': 'Title',
            },
          },
        },
      },
      fallbackTimestampIso,
    );
    assert.strictEqual(normalized.kind, 'event');
    assert.strictEqual(normalized.occurrence.timestamp, fallbackTimestampIso);
    assert.strictEqual(normalized.occurrence.data['workItemId'], 42);
  });

  void test('event URI and catalog filters never coerce boolean true or [1] to integer 1', () => {
    const parsed = parseEventResourceUri('ado://org/proj/events/work-items/1');
    assert.ok(parsed !== null);
    for (const badId of [true, [1], '', null, 1.5]) {
      assert.strictEqual(
        matchesEventResourceUri(parsed, {
          name: 'ado.work_item.updated',
          eventId: 'e1',
          timestamp: '2026-01-01T00:00:00.000Z',
          data: { project: 'proj', workItemId: badId },
        }),
        false,
      );
      assert.strictEqual(
        matchesEventFilter(
          {
            name: 'ado.work_item.updated',
            eventId: 'e1',
            timestamp: '2026-01-01T00:00:00.000Z',
            data: { project: 'proj', workItemId: badId },
          },
          { workItemId: 1 },
        ),
        false,
      );
    }
  });

  void test('buildAdoResourceUri and parseAdoResourceUri round-trip branches containing contents and dot-segments', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const org = tc.draw(gs.fromRegex(SAFE_SEG));
        const proj = tc.draw(
          gs.oneOf(gs.sampledFrom(['.', '..']), gs.fromRegex(SAFE_SEG)),
        );
        const repo = tc.draw(
          gs.oneOf(
            gs.sampledFrom(['events', '.', '..']),
            gs.fromRegex(SAFE_SEG),
          ),
        );
        const branchPart = tc.draw(
          gs.oneOf(
            gs.sampledFrom(['contents', '.', '..']),
            gs.fromRegex(SAFE_SEG),
          ),
        );
        const filePart = tc.draw(
          gs.oneOf(
            gs.sampledFrom(['contents', '.', '..']),
            gs.fromRegex(SAFE_SEG),
          ),
        );

        const original = {
          organization: org,
          project: proj,
          repository: repo,
          path: `/${filePart}/app.ts`,
          ref: { kind: 'branch' as const, branch: `feature/${branchPart}` },
        };
        const built = buildAdoResourceUri(original);
        const parsed = parseAdoResourceUri(built);
        assert.deepStrictEqual(parsed, original);
        assert.strictEqual(isAdoEventResourceUri(built), false);
      },
      { testCases: 120 },
    );

    // Event URI canonicalization preserves dot-segments cleanly
    const ev = parseEventResourceUri('ado://myorg/%2E%2E/events/feed');
    assert.ok(ev !== null);
    assert.strictEqual(ev.project, '..');
    assert.strictEqual(
      parseEventResourceUri(canonicalizeEventResourceUri(ev))?.project,
      '..',
    );
  });

  void test('mapWithConcurrency stops launching new items after an earlier failure', async () => {
    const started: number[] = [];
    await assert.rejects(
      () =>
        mapWithConcurrency([0, 1, 2, 3, 4, 5, 6, 7], 2, async (item) => {
          started.push(item);
          if (item === 0) {
            throw new Error('boom');
          }
          await new Promise<void>((r) => {
            setTimeout(r, 15);
          });
          return item;
        }),
      /boom/,
    );
    await new Promise<void>((r) => {
      setTimeout(r, 30);
    });
    assert.ok(
      started.length <= 2,
      `Expected <=2 items started, got ${started.length}`,
    );
  });

  void test('streamToBuffer and readZipArchive reject NaN/negative DoS limits', async () => {
    await assert.rejects(
      () => streamToBuffer(Readable.from(['hello']), Number.NaN),
      RangeError,
    );
    assert.throws(
      () => readZipArchive(Buffer.alloc(0), { maxEntries: Number.NaN }),
      RangeError,
    );
  });
});
