import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  buildBranchArtifactUri,
  buildCommitArtifactUri,
  buildPullRequestArtifactUri,
  collectUniqueWorkItemIds,
  mapArtifactQueryResult,
  normalizeRawArtifactUris,
} from './vstfs-artifact-uri.ts';

const RUNS = { numRuns: 100 };
const HEX = '0123456789abcdefABCDEF'.split('');

const hexArb = (length: number) =>
  fc
    .array(fc.constantFrom(...HEX), { minLength: length, maxLength: length })
    .map((chars) => chars.join(''));

const guidArb = fc
  .tuple(hexArb(8), hexArb(4), hexArb(4), hexArb(4), hexArb(12))
  .map((parts) => parts.join('-'));

const ARTIFACT_URI_RE =
  /^vstfs:\/\/\/Git\/(PullRequestId|Commit|Ref)\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})%2F([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})%2F(.+)$/;

function parseArtifactUri(uri: string) {
  const match = ARTIFACT_URI_RE.exec(uri);
  assert.ok(match, `URI does not match the vstfs grammar: ${uri}`);
  return {
    kind: match[1],
    project: match[2],
    repository: match[3],
    tail: match[4] ?? '',
  };
}

function oracleEncodeBranch(name: string): string {
  return name.split('/').map(encodeURIComponent).join('%2F');
}

void describe('vstfs-artifact-uri differential tests', () => {
  void it('pull request URIs match the regex grammar and carry the same fields', async () => {
    await fc.assert(
      fc.property(
        guidArb,
        guidArb,
        fc.integer({ min: 1, max: 2 ** 31 - 1 }),
        (project, repository, id) => {
          const uri = buildPullRequestArtifactUri(
            { projectGuid: project, repositoryGuid: repository },
            id,
          );
          const parsed = parseArtifactUri(uri);
          assert.strictEqual(parsed.kind, 'PullRequestId');
          assert.strictEqual(parsed.project, project.toLowerCase());
          assert.strictEqual(parsed.repository, repository.toLowerCase());
          assert.strictEqual(parsed.tail, String(id));
          assert.strictEqual(
            decodeURIComponent(uri),
            [
              'vstfs:///Git/PullRequestId',
              project.toLowerCase(),
              repository.toLowerCase(),
              id,
            ].join('/'),
          );
        },
      ),
      RUNS,
    );
  });

  void it('commit URIs match the regex grammar for SHA-1 and SHA-256 ids', async () => {
    await fc.assert(
      fc.property(
        guidArb,
        guidArb,
        fc.constantFrom(40, 64).chain((n) => hexArb(n)),
        fc.boolean(),
        (project, repository, sha, padded) => {
          const uri = buildCommitArtifactUri(
            { projectGuid: project, repositoryGuid: repository },
            padded ? `\t${sha}\n` : sha,
          );
          const parsed = parseArtifactUri(uri);
          assert.strictEqual(parsed.kind, 'Commit');
          assert.strictEqual(parsed.tail, sha.toLowerCase());
          assert.match(parsed.tail, /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
          assert.strictEqual(
            decodeURIComponent(uri),
            [
              'vstfs:///Git/Commit',
              project.toLowerCase(),
              repository.toLowerCase(),
              sha.toLowerCase(),
            ].join('/'),
          );
        },
      ),
      RUNS,
    );
  });

  void it('branch URIs equal an oracle that encodes each path segment separately', async () => {
    const branchArb = fc
      .array(fc.string({ minLength: 1, maxLength: 8 }), {
        minLength: 1,
        maxLength: 4,
      })
      .map((segments) => segments.join('/'))
      .filter(
        (s) => s.trim() === s && s !== '' && !s.startsWith('refs/heads/'),
      );
    await fc.assert(
      fc.property(
        guidArb,
        guidArb,
        branchArb,
        fc.boolean(),
        (project, repository, branch, prefixed) => {
          const uri = buildBranchArtifactUri(
            { projectGuid: project, repositoryGuid: repository },
            prefixed ? `refs/heads/${branch}` : branch,
          );
          const parsed = parseArtifactUri(uri);
          assert.strictEqual(parsed.kind, 'Ref');
          assert.strictEqual(parsed.tail, `GB${oracleEncodeBranch(branch)}`);
          assert.strictEqual(
            decodeURIComponent(uri),
            [
              'vstfs:///Git/Ref',
              project.toLowerCase(),
              repository.toLowerCase(),
              `GB${branch}`,
            ].join('/'),
          );
        },
      ),
      RUNS,
    );
  });

  void it('normalizeRawArtifactUris matches a naive quadratic oracle', async () => {
    const uriArb = fc
      .constantFrom(
        'vstfs:///A/1',
        'VSTFS:///a/1',
        'vstfs:///Git/x%2fy',
        'vstfs:///Git/X%2Fy',
        'vstfs:///b',
      )
      .chain((base) =>
        fc.constantFrom('', ' ', '\t').map((pad) => `${pad}${base}${pad}`),
      );
    await fc.assert(
      fc.property(fc.array(uriArb, { maxLength: 10 }), (uris) => {
        const expected: string[] = [];
        for (const raw of uris) {
          const candidate = raw.trim();
          const duplicate = expected.some(
            (kept) => kept.toLowerCase() === candidate.toLowerCase(),
          );
          if (!duplicate) {
            expected.push(candidate);
          }
        }
        assert.deepStrictEqual(normalizeRawArtifactUris(uris), expected);
      }),
      RUNS,
    );
  });

  void it('normalizeRawArtifactUris accepts exactly the strings a regex oracle accepts', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 14 }),
          fc.string({ maxLength: 6 }).map((s) => `vstfs:///${s}`),
          fc.string({ maxLength: 6 }).map((s) => ` VstFs:///${s} `),
        ),
        (input) => {
          const accepted = /^vstfs:\/\/\/.+$/is.test(input.trim());
          if (accepted) {
            assert.deepStrictEqual(normalizeRawArtifactUris([input]), [
              input.trim(),
            ]);
          } else {
            assert.throws(() => normalizeRawArtifactUris([input]));
          }
        },
      ),
      RUNS,
    );
  });

  void it('mapArtifactQueryResult matches a naive scan oracle with last-key-wins on case collisions', async () => {
    const keyArb = fc.constantFrom(
      'vstfs:///a/1',
      'VSTFS:///A/1',
      'vstfs:///b%2fc',
      'vstfs:///B%2Fc',
      'vstfs:///d',
    );
    const refArb = fc.oneof(
      fc.constant(null),
      fc.constant(undefined),
      fc.record({
        id: fc.option(fc.integer({ min: -2, max: 6 }), { nil: undefined }),
      }),
    );
    await fc.assert(
      fc.property(
        fc.array(keyArb, { maxLength: 6 }),
        fc.array(fc.tuple(keyArb, fc.array(refArb, { maxLength: 6 })), {
          maxLength: 5,
        }),
        (requested, entries) => {
          const dictionary: Record<
            string,
            Array<{ id?: number } | null | undefined>
          > = {};
          for (const [key, refs] of entries) {
            dictionary[key] = refs.map((ref) =>
              ref === null || ref === undefined
                ? ref
                : ref.id !== undefined
                  ? { id: ref.id }
                  : {},
            );
          }
          const actual = mapArtifactQueryResult(requested, {
            artifactUrisQueryResult: dictionary,
          });

          const keys = Object.keys(dictionary);
          const expected = requested.map((artifactUri) => {
            let found: Array<{ id?: number } | null | undefined> = [];
            for (const key of keys) {
              if (key.toLowerCase() === artifactUri.toLowerCase()) {
                found = dictionary[key] ?? [];
              }
            }
            const ids: number[] = [];
            for (const ref of found) {
              const id = ref?.id;
              if (id !== undefined && id > 0 && !ids.includes(id)) {
                ids.push(id);
              }
            }
            return { artifactUri, workItemIds: ids };
          });
          assert.deepStrictEqual(actual, expected);
        },
      ),
      RUNS,
    );
  });

  void it('collectUniqueWorkItemIds matches a filter-based oracle', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.array(fc.nat({ max: 15 }), { maxLength: 6 }), {
          maxLength: 6,
        }),
        (lists) => {
          const flat = lists.flat();
          const expected = flat.filter((id, i) => flat.indexOf(id) === i);
          assert.deepStrictEqual(
            collectUniqueWorkItemIds(
              lists.map((workItemIds) => ({ artifactUri: 'u', workItemIds })),
            ),
            expected,
          );
        },
      ),
      RUNS,
    );
  });
});
