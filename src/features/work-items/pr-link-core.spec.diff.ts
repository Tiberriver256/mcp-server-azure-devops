import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  findArtifactLinkIndexes,
  planGuidResolution,
  planPullRequestLink,
} from './pr-link-core.ts';
import type { RelationLike } from './pr-link-core.ts';

const RUNS = { numRuns: 100 };

const URIS = [
  'vstfs:///Git/PullRequestId/p%2Fr%2F1',
  'VSTFS:///GIT/PULLREQUESTID/P%2fR%2f1',
  'vstfs:///Git/PullRequestId/p%2Fr%2F2',
  'vstfs:///Git/Commit/p%2Fr%2Fabc',
];

const relationArb: fc.Arbitrary<RelationLike> = fc.record(
  {
    rel: fc.constantFrom('ArtifactLink', 'Hyperlink', 'artifactlink'),
    url: fc.constantFrom(...URIS, ' ' + URIS[0] + ' '),
  },
  { requiredKeys: [] },
);

interface PatchOperation {
  readonly op: string;
  readonly path: string;
  readonly value?: unknown;
}

interface Workitem {
  rev: number;
  relations: RelationLike[];
}

class PatchRejected extends Error {}

/** Independent JSON Patch applier for the three operations the planner emits. */
function applyPatch(
  item: Workitem,
  document: readonly PatchOperation[],
): Workitem {
  const copy: Workitem = {
    rev: item.rev,
    relations: item.relations.map((r) => ({ ...r })),
  };
  for (const operation of document) {
    if (operation.op === 'test') {
      if (operation.path !== '/rev' || operation.value !== copy.rev) {
        throw new PatchRejected('test failed');
      }
    } else if (operation.op === 'add') {
      assert.strictEqual(operation.path, '/relations/-');
      const value = operation.value as { rel: string; url: string };
      copy.relations.push({ rel: value.rel, url: value.url });
    } else {
      const match = /^\/relations\/(\d+)$/.exec(operation.path);
      assert.ok(match);
      assert.strictEqual(operation.op, 'remove');
      const index = Number(match[1]);
      if (index >= copy.relations.length) {
        throw new PatchRejected('index out of range');
      }
      copy.relations.splice(index, 1);
    }
  }
  return copy;
}

function oracleHasLink(
  relations: readonly RelationLike[],
  uri: string,
): boolean {
  const wanted = uri.trim().toLowerCase();
  return relations.some(
    (r) =>
      r.rel === 'ArtifactLink' &&
      r.url !== undefined &&
      r.url.trim().toLowerCase() === wanted,
  );
}

void describe('pr-link-core differential tests', () => {
  void it('findArtifactLinkIndexes matches a naive all-matches scan', async () => {
    await fc.assert(
      fc.property(
        fc.option(fc.array(relationArb, { maxLength: 8 }), { nil: undefined }),
        fc.constantFrom(...URIS),
        (relations, uri) => {
          const expected: number[] = [];
          const list = relations ?? [];
          for (let i = 0; i < list.length; i += 1) {
            const relation = list[i];
            if (
              relation?.rel === 'ArtifactLink' &&
              relation.url !== undefined &&
              relation.url.trim().toLowerCase() === uri.trim().toLowerCase()
            ) {
              expected.push(i);
            }
          }
          assert.deepStrictEqual(
            findArtifactLinkIndexes(relations, uri),
            expected,
          );
        },
      ),
      RUNS,
    );
  });

  void it('applying a plan yields the desired link state and replaying it is a noop', async () => {
    await fc.assert(
      fc.property(
        fc.array(relationArb, { maxLength: 8 }),
        fc.constantFrom(...URIS),
        fc.constantFrom<'add' | 'remove'>('add', 'remove'),
        fc.nat({ max: 50 }),
        fc.boolean(),
        (relations, uri, action, rev, withRev) => {
          const item: Workitem = { rev, relations };
          const plan = planPullRequestLink(
            action,
            uri,
            relations,
            withRev ? rev : undefined,
          );
          const wantLink = action === 'add';
          if (oracleHasLink(relations, uri) === wantLink) {
            assert.strictEqual(plan.changed, false);
            return;
          }
          assert.ok(plan.changed);
          const patched = applyPatch(item, plan.document);
          assert.strictEqual(oracleHasLink(patched.relations, uri), wantLink);
          const replay = planPullRequestLink(
            action,
            uri,
            patched.relations,
            rev,
          );
          assert.strictEqual(replay.changed, false);
          if (action === 'remove') {
            const matching = relations.filter((r) =>
              oracleHasLink([r], uri),
            ).length;
            assert.strictEqual(
              patched.relations.length,
              relations.length - matching,
            );
          } else {
            assert.strictEqual(patched.relations.length, relations.length + 1);
          }
        },
      ),
      RUNS,
    );
  });

  void it('a stale rev makes the guarded patch fail instead of shifting the remove index', async () => {
    await fc.assert(
      fc.property(
        fc.array(relationArb, { maxLength: 8 }),
        fc.constantFrom(...URIS),
        fc.nat({ max: 50 }),
        (relations, uri, rev) => {
          const plan = planPullRequestLink('remove', uri, relations, rev);
          if (plan.changed) {
            assert.throws(
              () => applyPatch({ rev: rev + 1, relations }, plan.document),
              PatchRejected,
            );
          }
        },
      ),
      RUNS,
    );
  });

  void it('planGuidResolution matches a truth-table oracle', async () => {
    const guid = '11111111-2222-3333-4444-555555555555';
    const guidOrUndefined = fc.constantFrom<string | undefined>(
      guid,
      undefined,
    );
    const repoArb = fc.constantFrom<string | undefined>(
      undefined,
      '',
      '  ',
      ' repo ',
    );
    await fc.assert(
      fc.property(
        repoArb,
        guidOrUndefined,
        guidOrUndefined,
        (repo, project, repository) => {
          let expected: string;
          if (project !== undefined && repository !== undefined) {
            expected = 'resolved';
          } else if (project !== undefined || repository !== undefined) {
            expected = 'throw';
          } else if (repo !== undefined && repo.trim() !== '') {
            expected = 'lookup';
          } else {
            expected = 'throw';
          }
          const run = () =>
            planGuidResolution(repo, {
              projectGuid: project,
              repositoryGuid: repository,
            });
          if (expected === 'throw') {
            assert.throws(run);
          } else if (expected === 'resolved') {
            assert.deepStrictEqual(run(), {
              resolved: true,
              ids: { projectGuid: guid, repositoryGuid: guid },
            });
          } else {
            assert.deepStrictEqual(run(), {
              resolved: false,
              repositoryId: 'repo',
            });
          }
        },
      ),
      RUNS,
    );
  });
});
