import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Readable } from 'stream';
import type { GitChange } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { buildBatchGitChangesDiffs, buildGitChangesDiffs } from './git-diff.ts';

void describe('git-diff utilities', () => {
  void it('keeps buildGitChangesDiffs behavior unchanged', async () => {
    const getBlobContent = mock.fn((_repo: string, objectId: string) =>
      Promise.resolve(Readable.from([`blob:${objectId}\n`])),
    );

    const diffs = await buildGitChangesDiffs(
      { getBlobContent },
      'repo-1',
      'proj-1',
      [
        {
          item: {
            path: '/a.ts',
            originalObjectId: 'old-a',
            objectId: 'new-a',
          },
          originalPath: '/a.ts',
        },
      ],
    );

    assert.strictEqual(diffs.length, 1);
    const firstDiff = diffs[0];
    assert.ok(firstDiff !== undefined);
    assert.strictEqual(firstDiff.path, '/a.ts');
    assert.ok(firstDiff.patch.includes('-blob:old-a'));
    assert.ok(firstDiff.patch.includes('+blob:new-a'));
    assert.strictEqual(getBlobContent.mock.callCount(), 2);
  });

  void it('regroups empty and non-empty change groups in exact order', async () => {
    const getBlobContent = mock.fn((_repo: string, objectId: string) =>
      Promise.resolve(Readable.from([`${objectId}\n`])),
    );

    const groups: GitChange[][] = [
      [],
      [
        {
          item: { path: '/g1-f0.ts', objectId: 'g1-0' },
        },
        {
          item: { path: '/g1-f1.ts', objectId: 'g1-1' },
        },
      ],
      [],
      [
        {
          item: { path: '/g3-f0.ts', objectId: 'g3-0' },
        },
      ],
    ];

    const grouped = await buildBatchGitChangesDiffs(
      { getBlobContent },
      'repo-1',
      'proj-1',
      groups,
    );

    assert.strictEqual(grouped.length, 4);
    assert.deepStrictEqual(grouped[0], []);
    assert.deepStrictEqual(
      grouped[1]?.map((d) => d.path),
      ['/g1-f0.ts', '/g1-f1.ts'],
    );
    assert.deepStrictEqual(grouped[2], []);
    assert.deepStrictEqual(
      grouped[3]?.map((d) => d.path),
      ['/g3-f0.ts'],
    );
  });

  void it('deduplicates shared blobs across groups and within the same change entry', async () => {
    const readCounts = new Map<string, number>();
    const getBlobContent = mock.fn(async (_repo: string, objectId: string) => {
      readCounts.set(objectId, (readCounts.get(objectId) ?? 0) + 1);
      await delay(5);
      return Readable.from([`text-${objectId}\n`]);
    });

    const groups: GitChange[][] = [
      [
        {
          item: {
            path: '/same.ts',
            originalObjectId: 'same-id',
            objectId: 'same-id',
          },
          originalPath: '/same.ts',
        },
        {
          item: {
            path: '/chain.ts',
            originalObjectId: 'unique-1',
            objectId: 'shared-mid',
          },
          originalPath: '/chain.ts',
        },
      ],
      [
        {
          item: {
            path: '/chain.ts',
            originalObjectId: 'shared-mid',
            objectId: 'unique-2',
          },
          originalPath: '/chain.ts',
        },
      ],
    ];

    const grouped = await buildBatchGitChangesDiffs(
      { getBlobContent },
      'repo-1',
      'proj-1',
      groups,
    );

    assert.strictEqual(grouped.length, 2);
    assert.strictEqual(getBlobContent.mock.callCount(), 4);
    assert.strictEqual(readCounts.get('same-id'), 1);
    assert.strictEqual(readCounts.get('shared-mid'), 1);
    assert.strictEqual(readCounts.get('unique-1'), 1);
    assert.strictEqual(readCounts.get('unique-2'), 1);
    assert.ok(grouped[0]?.[1]?.patch.includes('+text-shared-mid'));
    assert.ok(grouped[1]?.[0]?.patch.includes('-text-shared-mid'));
  });
});
