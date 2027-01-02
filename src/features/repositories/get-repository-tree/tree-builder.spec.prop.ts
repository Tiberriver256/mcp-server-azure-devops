import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import type { GitItem } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { buildRepositoryTree, normalizeScopePath } from './tree-builder.ts';

const segmentArb = fc.stringMatching(/^[a-zA-Z0-9._-]{1,10}$/);

const rawPathArb = fc.oneof(
  fc.constant(undefined),
  fc.constant(''),
  fc.constant('/'),
  fc.constant('///'),
  fc.constant('\\'),
  fc
    .tuple(
      fc.constantFrom('', ' ', '  ', '\t'),
      fc.array(
        fc.tuple(
          fc.constantFrom('', '/', '//', '\\', '\\\\', '/\\'),
          segmentArb,
        ),
        { minLength: 0, maxLength: 5 },
      ),
      fc.constantFrom('', '/', '//', '\\', '\\\\', '  '),
    )
    .map(
      ([lead, pairs, trail]) =>
        `${lead}${pairs.map(([sep, seg]) => `${sep}${seg}`).join('')}${trail}`,
    ),
);

const normalizedRootArb = fc
  .array(segmentArb, { minLength: 0, maxLength: 3 })
  .map((segs) => (segs.length === 0 ? '/' : `/${segs.join('/')}`));

void describe('get-repository-tree tree-builder property tests', () => {
  void it('normalizeScopePath is idempotent and always produces canonical slash form', async () => {
    await fc.assert(
      fc.property(rawPathArb, (input) => {
        const normalized = normalizeScopePath(input);
        assert.strictEqual(normalizeScopePath(normalized), normalized);
        assert.ok(
          normalized.startsWith('/'),
          `Expected leading slash: ${normalized}`,
        );
        assert.ok(
          !normalized.includes('\\'),
          `Unexpected backslash: ${normalized}`,
        );
        assert.ok(
          !normalized.includes('//'),
          `Unexpected double slash: ${normalized}`,
        );
        if (normalized !== '/') {
          assert.ok(
            !normalized.endsWith('/'),
            `Unexpected trailing slash: ${normalized}`,
          );
        }
      }),
      { numRuns: 250 },
    );
  });

  void it('buildRepositoryTree preserves stats, depth, root exclusion, and prefix invariants', async () => {
    const itemPathArb = (rootPath: string) =>
      fc.oneof(
        fc.constant(undefined),
        fc.constant(''),
        fc.constant(rootPath),
        fc.constant(`${rootPath}/`),
        fc.constant(
          rootPath === '/' ? 'bare-file.ts' : `${rootPath}-other/a.ts`,
        ),
        fc
          .array(segmentArb, { minLength: 1, maxLength: 4 })
          .map((segs) =>
            rootPath === '/'
              ? `/${segs.join('/')}`
              : `${rootPath}/${segs.join('/')}`,
          ),
        fc
          .array(segmentArb, { minLength: 1, maxLength: 3 })
          .map((segs) => `/${segs.join('/')}`),
      );

    const scenarioArb = normalizedRootArb.chain((rootPath) =>
      fc.record({
        rootPath: fc.constant(rootPath),
        depth: fc.oneof(fc.constant(undefined), fc.integer({ min: 0, max: 5 })),
        items: fc.array(
          fc
            .record({
              path: itemPathArb(rootPath),
              isFolder: fc.boolean(),
              gitObjectType: fc.constantFrom(undefined, 0, 2, 3),
            })
            .map((item): GitItem => ({
              ...(item.path !== undefined ? { path: item.path } : {}),
              isFolder: item.isFolder,
              ...(item.gitObjectType !== undefined
                ? { gitObjectType: item.gitObjectType }
                : {}),
            })),
          { maxLength: 30 },
        ),
      }),
    );

    await fc.assert(
      fc.property(scenarioArb, ({ rootPath, depth, items }) => {
        const result = buildRepositoryTree({
          repositoryName: 'prop-repo',
          rootPath,
          items,
          depth,
        });

        assert.strictEqual(
          result.stats.directories + result.stats.files,
          result.tree.length,
        );

        const expectedPrefix = rootPath === '/' ? '/' : `${rootPath}/`;
        for (const entry of result.tree) {
          assert.ok(
            entry.level >= 1,
            `Expected level >= 1, got ${entry.level}`,
          );
          if (depth !== undefined && depth > 0) {
            assert.ok(
              entry.level <= depth,
              `Expected level ${entry.level} <= depth ${depth}`,
            );
          }
          assert.notStrictEqual(entry.path, rootPath);
          assert.ok(entry.path.startsWith('/'));
          assert.ok(
            entry.path.startsWith(expectedPrefix),
            `Expected ${entry.path} to start with ${expectedPrefix}`,
          );
        }
      }),
      { numRuns: 200 },
    );
  });
});
