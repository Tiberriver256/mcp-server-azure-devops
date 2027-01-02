import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { GitItem } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { toOutputJsonSchema } from '../../../shared/utils/to-json-schema.ts';
import { GetRepositoryTreeOutputSchema } from '../output-schemas.ts';
import type { RepositoryTreeItem, RepositoryTreeResponse } from '../types.ts';
import { buildRepositoryTree, normalizeScopePath } from './tree-builder.ts';

function oracleNormalizeScopePath(raw?: string): string {
  if (!raw) {
    return '/';
  }
  const trimmed = raw.trim().replace(/[\s/\\]+$/, '');
  const segments = trimmed.split(/[\\/]+/).filter((part) => part.length > 0);
  if (segments.length === 0) {
    return '/';
  }
  return `/${segments.join('/')}`;
}

function oracleBuildRepositoryTree(params: {
  repositoryName: string;
  rootPath: string;
  items: readonly GitItem[] | null | undefined;
  depth?: number | undefined;
}): RepositoryTreeResponse {
  const root = oracleNormalizeScopePath(params.rootPath);
  const rootSegments = root === '/' ? [] : root.slice(1).split('/');
  const maxDepth = params.depth && params.depth > 0 ? params.depth : Infinity;

  const tree: RepositoryTreeItem[] = [];
  let directories = 0;
  let files = 0;

  for (const item of params.items ?? []) {
    if (!item.path || (item.gitObjectType as number | undefined) === 0) {
      continue;
    }
    if (!item.path.startsWith('/')) {
      continue;
    }
    if (item.path === root) {
      continue;
    }

    const itemSegments = item.path.slice(1).split('/');
    if (itemSegments.length <= rootSegments.length) {
      continue;
    }
    const matchesRoot = rootSegments.every(
      (seg, idx) => itemSegments[idx] === seg,
    );
    if (!matchesRoot) {
      continue;
    }

    const relativeSegments = itemSegments.slice(rootSegments.length);
    if (relativeSegments.length === 1 && relativeSegments[0] === '') {
      continue;
    }
    const level = relativeSegments.length;
    if (level > maxDepth) {
      continue;
    }

    const name = relativeSegments[relativeSegments.length - 1];
    if (name === undefined) {
      continue;
    }
    const isFolder = Boolean(item.isFolder);
    tree.push({
      name,
      path: item.path,
      isFolder,
      level,
    });
    if (isFolder) {
      directories += 1;
    } else {
      files += 1;
    }
  }

  return {
    name: params.repositoryName,
    tree,
    stats: { directories, files },
  };
}

const segmentArb = fc.stringMatching(/^[a-zA-Z0-9._-]{1,8}$/);

void describe('get-repository-tree differential oracle and AJV outputSchema validation', () => {
  void it('normalizeScopePath matches independent segment-splitting oracle', async () => {
    const rawPathArb = fc.oneof(
      fc.constant(undefined),
      fc.constant(''),
      fc.constant('   '),
      fc.constant('/'),
      fc.constant('///'),
      fc.constant('\\'),
      fc
        .tuple(
          fc.constantFrom('', ' ', '\t'),
          fc.array(
            fc.tuple(fc.constantFrom('', '/', '//', '\\', '\\\\'), segmentArb),
            { minLength: 0, maxLength: 4 },
          ),
          fc.constantFrom('', '/', '//', '\\', '  '),
        )
        .map(
          ([lead, pairs, trail]) =>
            `${lead}${pairs.map(([sep, seg]) => `${sep}${seg}`).join('')}${trail}`,
        ),
    );

    await fc.assert(
      fc.property(rawPathArb, (input) => {
        assert.strictEqual(
          normalizeScopePath(input),
          oracleNormalizeScopePath(input),
        );
      }),
      { numRuns: 200 },
    );
  });

  void it('buildRepositoryTree matches segment-splitting oracle and passes AJV GetRepositoryTreeOutputSchema', async () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(GetRepositoryTreeOutputSchema),
    );

    const rootArb = fc
      .array(segmentArb, { minLength: 0, maxLength: 3 })
      .map((segs) => (segs.length === 0 ? '/' : `/${segs.join('/')}`));

    const scenarioArb = rootArb.chain((rootPath) =>
      fc.record({
        repositoryName: fc.stringMatching(/^[a-z0-9-]{1,12}$/),
        rootPath: fc.constant(rootPath),
        depth: fc.oneof(fc.constant(undefined), fc.integer({ min: 0, max: 4 })),
        items: fc.array(
          fc
            .record({
              path: fc.oneof(
                fc.constant(undefined),
                fc.constant(''),
                fc.constant(rootPath),
                fc.constant(`${rootPath}/`),
                fc.constant(
                  rootPath === '/'
                    ? 'orphan.ts'
                    : `${rootPath}-sibling/file.ts`,
                ),
                fc
                  .array(segmentArb, { minLength: 1, maxLength: 4 })
                  .map((segs) =>
                    rootPath === '/'
                      ? `/${segs.join('/')}`
                      : `${rootPath}/${segs.join('/')}`,
                  ),
              ),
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
          { maxLength: 20 },
        ),
      }),
    );

    await fc.assert(
      fc.property(scenarioArb, ({ repositoryName, rootPath, depth, items }) => {
        const actual = buildRepositoryTree({
          repositoryName,
          rootPath,
          items,
          depth,
        });
        const expected = oracleBuildRepositoryTree({
          repositoryName,
          rootPath,
          items,
          depth,
        });

        assert.deepStrictEqual(actual, expected);

        const checked = validator(actual);
        assert.strictEqual(
          checked.valid,
          true,
          checked.valid ? undefined : checked.errorMessage,
        );
      }),
      { numRuns: 150 },
    );
  });
});
