import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import { Readable } from 'node:stream';
import type { WebApi } from 'azure-devops-node-api';
import { VersionControlChangeType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { createTwoFilesPatch } from 'diff';
import { AzureDevOpsError } from '../../../shared/errors/index.ts';
import { loadHegel } from '../../../shared/test/hegel.ts';
import {
  applyLiteralSearchReplace,
  createCommit,
  normalizeGitDiffPath,
  validateAndParseSinglePatch,
} from './feature.ts';

const PATH_SEGMENT_REGEX = '^[a-zA-Z0-9._-]{1,12}$';

void describe('createCommit Hegel property invariants', () => {
  void test('normalizeGitDiffPath never returns an empty string', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const raw = tc.draw(
          gs.oneOf(
            gs.sampledFrom([
              'a/',
              'b/',
              '',
              '/dev/null',
              'a/b/c.ts',
              'b/a/c.ts',
            ]),
            gs.text({ minSize: 0, maxSize: 32 }),
          ),
        );
        const result = normalizeGitDiffPath(raw);
        if (result !== undefined) {
          assert.ok(
            result.length > 0,
            `normalizeGitDiffPath(${JSON.stringify(raw)}) returned empty string`,
          );
        }
      },
      { testCases: 120 },
    );
  });

  void test('headerless or malformed patch strings never parse as delete or succeed', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const garbage = tc.draw(
          gs.oneOf(
            gs.sampledFrom([
              '0',
              'not a diff',
              '@@ -1,1 +1,1 @@\n-a\n+b\n',
              '--- /dev/null\n+++ /dev/null\n',
              '--- a/\n+++ /dev/null\n',
              '--- /dev/null\n+++ b/\n',
            ]),
            gs
              .text({ minSize: 1, maxSize: 40 })
              .filter((s) => !s.includes('--- ') || !s.includes('+++ ')),
          ),
        );
        assert.throws(
          () => validateAndParseSinglePatch(garbage, '/src/important.ts'),
          AzureDevOpsError,
        );
      },
      { testCases: 120 },
    );
  });

  void test('validateAndParseSinglePatch rejects explicit path mismatch and accepts leading-slash equivalence', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const segA = tc.draw(gs.fromRegex(PATH_SEGMENT_REGEX));
        const segB = tc.draw(gs.fromRegex(PATH_SEGMENT_REGEX));
        const patch = createTwoFilesPatch(
          `a/${segA}.ts`,
          `b/${segA}.ts`,
          'const x = 1;\n',
          'const x = 2;\n',
        );

        const parsedSame = validateAndParseSinglePatch(patch, `/${segA}.ts`);
        assert.strictEqual(parsedSame.kind, 'edit');
        assert.strictEqual(parsedSame.targetPath, `/${segA}.ts`);

        if (segA !== segB) {
          assert.throws(
            () => validateAndParseSinglePatch(patch, `/${segB}.ts`),
            AzureDevOpsError,
          );
        }
      },
      { testCases: 100 },
    );
  });

  void test('multiple sequential search/replace edits to the same file compose cumulatively with single head fetch', async () => {
    const { hegel, gs } = await loadHegel();
    const cases: Array<{
      initialLines: string[];
      replacements: Array<{ index: number; value: string }>;
    }> = [];

    hegel.test(
      (tc) => {
        const lineCount = tc.draw(gs.integers({ minValue: 2, maxValue: 5 }));
        const initialLines = Array.from(
          { length: lineCount },
          (_, i) =>
            `TOKEN_${i} = ${tc.draw(gs.integers({ minValue: 0, maxValue: 99 }))};`,
        );
        const editCount = tc.draw(gs.integers({ minValue: 2, maxValue: 4 }));
        const replacements: Array<{ index: number; value: string }> = [];
        for (let e = 0; e < editCount; e++) {
          replacements.push({
            index: tc.draw(
              gs.integers({ minValue: 0, maxValue: lineCount - 1 }),
            ),
            value: `VAL_${e}_${tc.draw(gs.integers({ minValue: 100, maxValue: 999 }))}`,
          });
        }
        cases.push({ initialLines, replacements });
      },
      { testCases: 30 },
    );

    for (const c of cases) {
      const initialContent = `${c.initialLines.join('\n')}\n`;
      let expected = initialContent;
      const changeSpecs: Array<{
        path: string;
        search: string;
        replace: string;
      }> = [];
      const currentLines = [...c.initialLines];

      for (const rep of c.replacements) {
        const oldLine = currentLines[rep.index];
        assert.ok(oldLine !== undefined);
        const newLine = `TOKEN_${rep.index} = ${rep.value};`;
        changeSpecs.push({
          path: '/src/config.ts',
          search: oldLine,
          replace: newLine,
        });
        expected = applyLiteralSearchReplace(
          expected,
          oldLine,
          newLine,
          '/src/config.ts',
        );
        currentLines[rep.index] = newLine;
      }

      const createPush = mock.fn((..._args: unknown[]) => Promise.resolve({}));
      const getItemContent = mock.fn(() =>
        Promise.resolve(Readable.from([initialContent])),
      );
      const mockConnection = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getBranch: mock.fn(() =>
              Promise.resolve({ commit: { commitId: 'base-sha' } }),
            ),
            getItemContent,
            createPush,
          }),
        ),
      } as unknown as WebApi;

      await createCommit(mockConnection, {
        projectId: 'p',
        repositoryId: 'r',
        branchName: 'main',
        commitMessage: 'multi-edit same file',
        changes: changeSpecs,
      });

      assert.strictEqual(getItemContent.mock.callCount(), 1);
      const pushArg = createPush.mock.calls[0]?.arguments[0] as {
        commits: Array<{
          changes: Array<{
            changeType: number;
            item: { path: string };
            newContent?: { content: string };
          }>;
        }>;
      };
      const firstCommit = pushArg.commits[0];
      assert.ok(firstCommit);
      assert.strictEqual(firstCommit.changes.length, 1);
      const firstChange = firstCommit.changes[0];
      assert.ok(firstChange);
      assert.strictEqual(firstChange.changeType, VersionControlChangeType.Edit);
      assert.strictEqual(firstChange.newContent?.content, expected);
    }
  });
});
