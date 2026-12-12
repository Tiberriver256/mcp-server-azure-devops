import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import {
  ARTIFACT_LINK_REL,
  findArtifactLinkIndex,
  planGuidResolution,
  planPullRequestLink,
} from './pr-link-core.ts';
import type { RelationLike } from './pr-link-core.ts';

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

const uriArb = fc
  .constantFrom('a', 'B', 'c%2fD', 'e%2Ff')
  .map((s) => `vstfs:///Git/PullRequestId/${s}`);

const relationArb: fc.Arbitrary<RelationLike> = fc.record(
  {
    rel: fc.constantFrom(ARTIFACT_LINK_REL, 'Hyperlink', 'Related'),
    url: uriArb,
  },
  { requiredKeys: [] },
);

const relationsArb = fc.array(relationArb, { maxLength: 8 });
const revArb = fc.option(fc.nat({ max: 1000 }), { nil: undefined });

void describe('pr-link-core property tests', () => {
  void it('planGuidResolution returns lowercase pre-resolved GUIDs whenever both are valid', () => {
    fc.assert(
      fc.property(
        fc.option(fc.string(), { nil: undefined }),
        guidArb,
        guidArb,
        (repositoryId, projectGuid, repositoryGuid) => {
          const plan = planGuidResolution(repositoryId, {
            projectGuid,
            repositoryGuid,
          });
          assert.deepStrictEqual(plan, {
            resolved: true,
            ids: {
              projectGuid: projectGuid.toLowerCase(),
              repositoryGuid: repositoryGuid.toLowerCase(),
            },
          });
        },
      ),
      RUNS,
    );
  });

  void it('planGuidResolution without GUIDs returns the trimmed repositoryId or throws', () => {
    fc.assert(
      fc.property(
        fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
        (id) => {
          const trimmed = id?.trim();
          if (trimmed) {
            assert.deepStrictEqual(planGuidResolution(id, {}), {
              resolved: false,
              repositoryId: trimmed,
            });
          } else {
            assert.throws(() => planGuidResolution(id, {}));
          }
        },
      ),
      RUNS,
    );
  });

  void it('planGuidResolution rejects exactly one GUID regardless of repositoryId', () => {
    fc.assert(
      fc.property(
        fc.string(),
        guidArb,
        fc.boolean(),
        (repositoryId, guid, first) => {
          assert.throws(() =>
            planGuidResolution(
              repositoryId,
              first ? { projectGuid: guid } : { repositoryGuid: guid },
            ),
          );
        },
      ),
      RUNS,
    );
  });

  void it('findArtifactLinkIndex returns -1 or the position of an ArtifactLink with the same canonical URL', () => {
    fc.assert(
      fc.property(relationsArb, uriArb, (relations, uri) => {
        const index = findArtifactLinkIndex(relations, uri);
        if (index === -1) {
          assert.ok(
            relations.every(
              (r) =>
                r.rel !== ARTIFACT_LINK_REL ||
                r.url?.toLowerCase() !== uri.toLowerCase(),
            ),
          );
        } else {
          assert.strictEqual(relations[index]?.rel, ARTIFACT_LINK_REL);
          assert.strictEqual(
            relations[index]?.url?.toLowerCase(),
            uri.toLowerCase(),
          );
          assert.ok(
            relations
              .slice(0, index)
              .every(
                (r) =>
                  r.rel !== ARTIFACT_LINK_REL ||
                  r.url?.toLowerCase() !== uri.toLowerCase(),
              ),
          );
        }
      }),
      RUNS,
    );
  });

  void it('add and remove are mutually consistent and report noops without a document', () => {
    fc.assert(
      fc.property(relationsArb, uriArb, revArb, (relations, uri, rev) => {
        const present = findArtifactLinkIndex(relations, uri) >= 0;
        const add = planPullRequestLink('add', uri, relations, rev);
        const remove = planPullRequestLink('remove', uri, relations, rev);
        assert.strictEqual(add.changed, !present);
        assert.strictEqual(remove.changed, present);
        assert.strictEqual(add.outcome, present ? 'already-linked' : 'linked');
        assert.strictEqual(remove.outcome, present ? 'unlinked' : 'not-linked');
        for (const plan of [add, remove]) {
          assert.strictEqual('document' in plan, plan.changed);
          if (plan.changed) {
            const first = plan.document[0];
            assert.strictEqual(first?.op === 'test', rev !== undefined);
            if (first?.op === 'test') {
              assert.deepStrictEqual(first, {
                op: 'test',
                path: '/rev',
                value: rev,
              });
            }
          }
        }
      }),
      RUNS,
    );
  });

  void it('planning is convergent: after an add, a second add is a noop', () => {
    fc.assert(
      fc.property(relationsArb, uriArb, revArb, (relations, uri, rev) => {
        const first = planPullRequestLink('add', uri, relations, rev);
        const after = first.changed
          ? [...relations, { rel: ARTIFACT_LINK_REL, url: uri }]
          : relations;
        assert.deepStrictEqual(planPullRequestLink('add', uri, after, rev), {
          changed: false,
          outcome: 'already-linked',
        });
      }),
      RUNS,
    );
  });
});
