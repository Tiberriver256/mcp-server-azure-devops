import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  MAX_ARTIFACT_URIS,
  buildBranchArtifactUri,
  buildCommitArtifactUri,
  buildPullRequestArtifactUri,
  canonicalizeArtifactUri,
  collectRepositoryIds,
  collectUniqueWorkItemIds,
  combineArtifactUris,
  isGuid,
  mapArtifactQueryResult,
  normalizeBranchName,
  normalizeGuid,
  normalizeRawArtifactUris,
} from './vstfs-artifact-uri.ts';
import type { ResolvedGitIds } from './vstfs-artifact-uri.ts';

const RUNS = { numRuns: 100 };

const hexArb = (length: number) =>
  fc
    .array(fc.constantFrom(...'0123456789abcdefABCDEF'.split('')), {
      minLength: length,
      maxLength: length,
    })
    .map((chars) => chars.join(''));

const guidArb = fc
  .tuple(hexArb(8), hexArb(4), hexArb(4), hexArb(4), hexArb(12))
  .map((parts) => parts.join('-'));

const idsArb: fc.Arbitrary<ResolvedGitIds> = fc.record({
  projectGuid: guidArb,
  repositoryGuid: guidArb,
});

const branchArb = fc
  .string({ minLength: 1, maxLength: 24 })
  .filter((s) => s.trim().length > 0 && !s.trim().startsWith('refs/heads/'));

const uriArb = fc
  .string({ minLength: 1, maxLength: 16 })
  .map((s) => `vstfs:///${s.trim() || 'x'}`);

void describe('vstfs-artifact-uri property tests', () => {
  void it('normalizeGuid lowercases valid GUIDs and is idempotent', async () => {
    await fc.assert(
      fc.property(guidArb, (guid) => {
        assert.strictEqual(isGuid(guid), true);
        const once = normalizeGuid('g', guid);
        assert.strictEqual(once, guid.toLowerCase());
        assert.strictEqual(normalizeGuid('g', once), once);
      }),
      RUNS,
    );
  });

  void it('isGuid rejects any string that is not exactly 36 characters long', async () => {
    await fc.assert(
      fc.property(
        fc.string({ maxLength: 60 }).filter((s) => s.length !== 36),
        (value) => {
          assert.strictEqual(isGuid(value), false);
        },
      ),
      RUNS,
    );
  });

  void it('canonicalizeArtifactUri is idempotent and ignores case and %2f casing', async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (value) => {
        const once = canonicalizeArtifactUri(value);
        assert.strictEqual(canonicalizeArtifactUri(once), once);
        assert.strictEqual(
          canonicalizeArtifactUri(value.toUpperCase()),
          canonicalizeArtifactUri(value.toLowerCase()),
        );
      }),
      RUNS,
    );
  });

  void it('pull request URIs always decode to project/repo/id', async () => {
    await fc.assert(
      fc.property(
        idsArb,
        fc.integer({ min: 1, max: 2 ** 31 - 1 }),
        (ids, id) => {
          const uri = buildPullRequestArtifactUri(ids, id);
          assert.strictEqual(
            decodeURIComponent(uri),
            `vstfs:///Git/PullRequestId/${ids.projectGuid.toLowerCase()}/${ids.repositoryGuid.toLowerCase()}/${id}`,
          );
        },
      ),
      RUNS,
    );
  });

  void it('pull request ids that are not positive integers always throw', async () => {
    await fc.assert(
      fc.property(
        idsArb,
        fc.oneof(
          fc.integer({ max: 0 }),
          fc.double({ noInteger: true, noNaN: true }),
          fc.constant(Number.NaN),
        ),
        (ids, bad) => {
          assert.throws(() => buildPullRequestArtifactUri(ids, bad));
        },
      ),
      RUNS,
    );
  });

  void it('commit URIs lowercase the hash and accept only 40 or 64 hex digits', async () => {
    await fc.assert(
      fc.property(
        idsArb,
        fc.constantFrom(40, 64).chain((n) => hexArb(n)),
        (ids, hash) => {
          const uri = buildCommitArtifactUri(ids, ` ${hash} `);
          assert.ok(uri.endsWith(`%2F${hash.toLowerCase()}`));
        },
      ),
      RUNS,
    );
    await fc.assert(
      fc.property(
        idsArb,
        fc
          .integer({ min: 0, max: 100 })
          .filter((n) => n !== 40 && n !== 64)
          .chain((n) => hexArb(n)),
        (ids, hash) => {
          assert.throws(() => buildCommitArtifactUri(ids, hash));
        },
      ),
      RUNS,
    );
  });

  void it('branch URIs encode the name so decoding restores it and slashes never leak', async () => {
    await fc.assert(
      fc.property(idsArb, branchArb, fc.boolean(), (ids, branch, prefixed) => {
        const input = prefixed ? `refs/heads/${branch}` : branch;
        const uri = buildBranchArtifactUri(ids, input);
        const tail = uri.slice('vstfs:///Git/Ref/'.length);
        assert.ok(!tail.includes('/'));
        const bare = normalizeBranchName(input);
        assert.strictEqual(bare, prefixed ? branch.trimEnd() : branch.trim());
        assert.strictEqual(
          decodeURIComponent(tail),
          `${ids.projectGuid.toLowerCase()}/${ids.repositoryGuid.toLowerCase()}/GB${bare}`,
        );
      }),
      RUNS,
    );
  });

  void it('normalizeBranchName is idempotent for names that do not start with refs/heads/', async () => {
    await fc.assert(
      fc.property(branchArb, (branch) => {
        const once = normalizeBranchName(branch);
        assert.strictEqual(normalizeBranchName(once), once);
      }),
      RUNS,
    );
  });

  void it('normalizeRawArtifactUris is idempotent, ordered, and free of case-insensitive duplicates', async () => {
    await fc.assert(
      fc.property(fc.array(uriArb, { maxLength: 12 }), (uris) => {
        const once = normalizeRawArtifactUris(uris);
        assert.deepStrictEqual(normalizeRawArtifactUris(once), once);
        const keys = once.map(canonicalizeArtifactUri);
        assert.strictEqual(new Set(keys).size, keys.length);
        const inputKeys = new Set(uris.map(canonicalizeArtifactUri));
        assert.strictEqual(inputKeys.size, once.length);
        assert.deepStrictEqual(
          normalizeRawArtifactUris([
            ...uris,
            ...uris.map((u) => u.toUpperCase()),
          ]),
          once,
        );
      }),
      RUNS,
    );
  });

  void it('collectRepositoryIds returns distinct trimmed ids in first-seen order', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc
            .string({ minLength: 1, maxLength: 6 })
            .filter((s) => s.trim() !== ''),
          { maxLength: 12 },
        ),
        (names) => {
          const result = collectRepositoryIds(
            names.map((repositoryId) => ({
              kind: 'branch' as const,
              repositoryId: ` ${repositoryId} `,
              branchName: 'x',
            })),
          );
          assert.deepStrictEqual(result, [
            ...new Set(names.map((n) => n.trim())),
          ]);
        },
      ),
      RUNS,
    );
  });

  void it('combineArtifactUris enforces 1..100 distinct entries', async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.nat({ max: 1000 }), { minLength: 0, maxLength: 130 }),
        fc.nat({ max: 130 }),
        (numbers, split) => {
          const uris = numbers.map((n) => `vstfs:///a/${n}`);
          const cut = Math.min(split, uris.length);
          const run = () =>
            combineArtifactUris(uris.slice(0, cut), uris.slice(cut));
          if (uris.length === 0 || uris.length > MAX_ARTIFACT_URIS) {
            assert.throws(run);
          } else {
            assert.deepStrictEqual(run(), uris);
          }
        },
      ),
      RUNS,
    );
  });

  void it('mapArtifactQueryResult preserves request order and returns unique positive integer ids', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.nat({ max: 5 }), { maxLength: 6 }),
        fc.array(fc.oneof(fc.integer({ min: -3, max: 6 }), fc.constant(null)), {
          maxLength: 12,
        }),
        (keys, rawIds) => {
          const requested = keys.map((k) => `vstfs:///Git/Commit/K${k}`);
          const refs = rawIds.map((id) => (id === null ? null : { id }));
          const result = mapArtifactQueryResult(requested, {
            artifactUrisQueryResult: { 'VSTFS:///git/commit/k0': refs },
          });
          assert.deepStrictEqual(
            result.map((r) => r.artifactUri),
            requested,
          );
          for (const entry of result) {
            assert.strictEqual(
              new Set(entry.workItemIds).size,
              entry.workItemIds.length,
            );
            assert.ok(
              entry.workItemIds.every((id) => Number.isInteger(id) && id > 0),
            );
          }
        },
      ),
      RUNS,
    );
  });

  void it('collectUniqueWorkItemIds returns the distinct ids of all matches', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.array(fc.nat({ max: 20 }), { maxLength: 8 }), {
          maxLength: 6,
        }),
        (lists) => {
          const result = collectUniqueWorkItemIds(
            lists.map((workItemIds, i) => ({
              artifactUri: `u${i}`,
              workItemIds,
            })),
          );
          assert.deepStrictEqual(result, [...new Set(lists.flat())]);
        },
      ),
      RUNS,
    );
  });
});
