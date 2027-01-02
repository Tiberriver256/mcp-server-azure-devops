import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it, mock } from 'node:test';
import * as fc from 'fast-check';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { GitChange } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { GitObjectType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  buildBatchGitChangesDiffs,
  buildGitChangesDiffs,
} from '../../utils/git-diff.ts';

type SyntheticEntry =
  | {
      readonly kind: 'blob';
      readonly path: string;
      readonly oldSha: string;
      readonly newSha: string;
      readonly oldText: string;
      readonly newText: string;
      readonly objectTypeMode: 'string' | 'number' | 'omitted';
    }
  | {
      readonly kind: 'non-blob';
      readonly path: string;
      readonly sha: string;
      readonly variant:
        | 'str-tree-folder'
        | 'str-tree-only'
        | 'num-tree'
        | 'is-folder-only'
        | 'str-commit'
        | 'num-commit'
        | 'str-tag'
        | 'num-tag'
        | 'str-bad'
        | 'num-bad';
    };

function toGitChange(entry: SyntheticEntry): GitChange {
  if (entry.kind === 'blob') {
    const gitObjectType =
      entry.objectTypeMode === 'string'
        ? ('blob' as unknown as GitObjectType)
        : entry.objectTypeMode === 'number'
          ? GitObjectType.Blob
          : undefined;
    return {
      item: {
        path: entry.path,
        originalObjectId: entry.oldSha,
        objectId: entry.newSha,
        ...(gitObjectType !== undefined ? { gitObjectType } : {}),
        isFolder: false,
      },
    };
  }

  switch (entry.variant) {
    case 'str-tree-folder':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: 'tree' as unknown as GitObjectType,
          isFolder: true,
        },
      };
    case 'str-tree-only':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: 'tree' as unknown as GitObjectType,
        },
      };
    case 'num-tree':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: GitObjectType.Tree,
        },
      };
    case 'is-folder-only':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          isFolder: true,
        },
      };
    case 'str-commit':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: 'commit' as unknown as GitObjectType,
          isFolder: false,
        },
      };
    case 'num-commit':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: GitObjectType.Commit,
        },
      };
    case 'str-tag':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: 'tag' as unknown as GitObjectType,
        },
      };
    case 'num-tag':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: GitObjectType.Tag,
        },
      };
    case 'str-bad':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: 'bad' as unknown as GitObjectType,
        },
      };
    case 'num-bad':
      return {
        item: {
          path: entry.path,
          objectId: entry.sha,
          gitObjectType: GitObjectType.Bad,
        },
      };
  }
}

const syntheticEntryArb: fc.Arbitrary<SyntheticEntry> = fc.oneof(
  fc.record({
    kind: fc.constant('blob' as const),
    path: fc
      .stringMatching(/^[a-z]{1,6}(?:\/[a-z]{1,6}){0,2}\.ts$/)
      .map((p) => `/${p}`),
    oldSha: fc.integer({ min: 1, max: 12 }).map((n) => `blob-old-${n}`),
    newSha: fc.integer({ min: 1, max: 12 }).map((n) => `blob-new-${n}`),
    oldText: fc.constant('old line\n'),
    newText: fc.constant('new line\n'),
    objectTypeMode: fc.constantFrom(
      'string' as const,
      'number' as const,
      'omitted' as const,
    ),
  }),
  fc.record({
    kind: fc.constant('non-blob' as const),
    path: fc
      .stringMatching(/^[a-z]{1,6}(?:\/[a-z]{1,6}){0,2}$/)
      .map((p) => `/${p}`),
    sha: fc.integer({ min: 1, max: 20 }).map((n) => `non-blob-sha-${n}`),
    variant: fc.constantFrom(
      'str-tree-folder' as const,
      'str-tree-only' as const,
      'num-tree' as const,
      'is-folder-only' as const,
      'str-commit' as const,
      'num-commit' as const,
      'str-tag' as const,
      'num-tag' as const,
      'str-bad' as const,
      'num-bad' as const,
    ),
  }),
);

void describe('Category 5 property: Git diff builders never fetch blobs for non-blob entries', () => {
  void it('buildGitChangesDiffs and buildBatchGitChangesDiffs preserve exact blob-only subset and never touch non-blob objectIds', async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.array(syntheticEntryArb, { maxLength: 8 }), {
          minLength: 1,
          maxLength: 4,
        }),
        async (groups) => {
          const requestedIds: string[] = [];
          const gitApi = {
            getBlobContent: mock.fn((_repo: string, objectId: string) => {
              requestedIds.push(objectId);
              if (objectId.startsWith('non-blob-sha-')) {
                return Promise.reject(
                  new Error(
                    `Expected a Blob, but objectId ${objectId} resolved to a non-Blob`,
                  ),
                );
              }
              return Promise.resolve(
                Readable.from([Buffer.from(`content:${objectId}\n`, 'utf8')]),
              );
            }),
          } as unknown as Pick<IGitApi, 'getBlobContent'>;

          const wireGroups = groups.map((g) => g.map(toGitChange));
          const expectedPathsByGroup = groups.map((g) =>
            g.filter((e) => e.kind === 'blob').map((e) => e.path),
          );

          const batchResult = await buildBatchGitChangesDiffs(
            gitApi,
            'DemoRepo',
            'DemoProject',
            wireGroups,
          );
          assert.deepEqual(
            batchResult.map((g) => g.map((d) => d.path)),
            expectedPathsByGroup,
          );

          const firstWireGroup = wireGroups[0];
          assert.ok(firstWireGroup !== undefined);
          const singleResult = await buildGitChangesDiffs(
            gitApi,
            'DemoRepo',
            'DemoProject',
            firstWireGroup,
          );
          assert.deepEqual(
            singleResult.map((d) => d.path),
            expectedPathsByGroup[0],
          );

          assert.equal(
            requestedIds.some((id) => id.startsWith('non-blob-sha-')),
            false,
            `getBlobContent was invoked with a non-blob objectId: ${JSON.stringify(requestedIds)}`,
          );
        },
      ),
      { numRuns: 40 },
    );
  });
});
