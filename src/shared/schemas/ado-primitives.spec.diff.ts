import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { getRegisteredToolRegistry } from '../../server.ts';
import type { RegisteredTool } from '../registry/tool-registry.ts';
import { toJsonSchema } from '../utils/to-json-schema.ts';

const TRACKED_PARAM_NAMES = new Set([
  'path',
  'filePath',
  'pagePath',
  'branch',
  'branchName',
  'sourceBranch',
  'newBranch',
  'sourceRefName',
  'targetRefName',
]);

type NormalizationKind =
  | 'git-repo-path'
  | 'git-repo-path-dir-hint'
  | 'git-branch-name'
  | 'git-full-ref'
  | 'wiki-page-path'
  | 'non-git-path';

interface ParamContract {
  readonly kind: NormalizationKind;
  readonly baseArgs: Record<string, unknown>;
  readonly reason?: string;
}

/**
 * Exhaustive registry-wide normalization contract for every top-level
 * path, branch, and Git ref parameter across all 106 registered tools.
 *
 * Adding a new tool with a tracked parameter name fails this test until the
 * parameter is explicitly wired to `ado-primitives.ts` and registered here.
 */
const PATH_BRANCH_REF_CONTRACT: Readonly<Record<string, ParamContract>> = {
  'get_repository_details.branchName': {
    kind: 'git-branch-name',
    baseArgs: { repositoryId: 'repo-1', includeStatistics: true },
  },
  'get_file_content.path': {
    kind: 'git-repo-path-dir-hint',
    baseArgs: { repositoryId: 'repo-1' },
  },
  'get_repository_tree.path': {
    kind: 'git-repo-path',
    baseArgs: { repositoryId: 'repo-1' },
  },
  'create_branch.sourceBranch': {
    kind: 'git-branch-name',
    baseArgs: {
      repositoryId: 'repo-1',
      sourceBranch: 'main',
      newBranch: 'feature/new',
    },
  },
  'create_branch.newBranch': {
    kind: 'git-branch-name',
    baseArgs: {
      repositoryId: 'repo-1',
      sourceBranch: 'main',
      newBranch: 'feature/new',
    },
  },
  'create_commit.branchName': {
    kind: 'git-branch-name',
    baseArgs: {
      repositoryId: 'repo-1',
      branchName: 'main',
      commitMessage: 'chore: update',
      changes: [{ path: '/README.md', search: 'a', replace: 'b' }],
    },
  },
  'list_commits.branchName': {
    kind: 'git-branch-name',
    baseArgs: { repositoryId: 'repo-1', branchName: 'main' },
  },
  'create_pull_request.sourceRefName': {
    kind: 'git-full-ref',
    baseArgs: {
      repositoryId: 'repo-1',
      title: 'PR title',
      sourceRefName: 'feature/x',
      targetRefName: 'main',
    },
  },
  'create_pull_request.targetRefName': {
    kind: 'git-full-ref',
    baseArgs: {
      repositoryId: 'repo-1',
      title: 'PR title',
      sourceRefName: 'feature/x',
      targetRefName: 'main',
    },
  },
  'list_pull_requests.sourceRefName': {
    kind: 'git-full-ref',
    baseArgs: { repositoryId: 'repo-1' },
  },
  'list_pull_requests.targetRefName': {
    kind: 'git-full-ref',
    baseArgs: { repositoryId: 'repo-1' },
  },
  'add_pull_request_comment.filePath': {
    kind: 'git-repo-path',
    baseArgs: {
      repositoryId: 'repo-1',
      pullRequestId: 1,
      content: 'Looks good',
      status: 'active',
    },
  },
  'list_pipeline_runs.branch': {
    kind: 'git-full-ref',
    baseArgs: { pipelineId: 1 },
  },
  'list_my_pipeline_runs.branch': {
    kind: 'git-full-ref',
    baseArgs: {},
  },
  'trigger_pipeline.branch': {
    kind: 'git-full-ref',
    baseArgs: { pipelineId: 1 },
  },
  'get_wiki_page.pagePath': {
    kind: 'wiki-page-path',
    baseArgs: { wikiId: 'wiki-1', pagePath: '/Home' },
  },
  'update_wiki_page.pagePath': {
    kind: 'wiki-page-path',
    baseArgs: { wikiId: 'wiki-1', pagePath: '/Home', content: '# Updated' },
  },
  'create_wiki_page.pagePath': {
    kind: 'wiki-page-path',
    baseArgs: { wikiId: 'wiki-1', content: '# Created' },
  },
  'get_analytics_metrics.branchName': {
    kind: 'git-full-ref',
    baseArgs: { metric: 'pipeline_pass_rate' },
  },
  'create_work_item_attachment.filePath': {
    kind: 'non-git-path',
    baseArgs: { filePath: '/tmp/attachment.txt' },
    reason: 'Local filesystem path on the MCP server host, not an ADO Git path',
  },
  'list_iterations.path': {
    kind: 'non-git-path',
    baseArgs: {},
    reason:
      'Relative Azure Boards classification node path normalized in listIterations',
  },
};

const DIRTY_INPUT_CASES: Readonly<
  Record<
    Exclude<NormalizationKind, 'non-git-path'>,
    ReadonlyArray<readonly [string, string]>
  >
> = {
  'git-repo-path': [
    ['//src//file.ts', '/src/file.ts'],
    ['src\\file.ts', '/src/file.ts'],
    ['  /src/dir/  ', '/src/dir'],
  ],
  'git-repo-path-dir-hint': [
    ['//src//file.ts', '/src/file.ts'],
    ['src\\file.ts', '/src/file.ts'],
    ['/src/', '/src/'],
    ['src\\', '/src/'],
    ['  ///  ', '/'],
  ],
  'git-branch-name': [
    ['  refs/heads/main  ', 'main'],
    ['main', 'main'],
    ['heads/feature/x', 'feature/x'],
  ],
  'git-full-ref': [
    ['  refs/heads/main  ', 'refs/heads/main'],
    ['main', 'refs/heads/main'],
    ['heads/feature/x', 'refs/heads/feature/x'],
    ['refs/tags/v1.0', 'refs/tags/v1.0'],
  ],
  'wiki-page-path': [
    [' /Page/ ', '/Page'],
    ['Parent\\Child\\', '/Parent/Child'],
    ['//Guide//Intro//', '/Guide/Intro'],
  ],
};

void describe('Registry-wide path, branch, and Git ref normalization contract', () => {
  const registry = getRegisteredToolRegistry();
  const allTools: RegisteredTool[] = Object.values(registry).flat();
  const toolsByName = new Map(allTools.map((tool) => [tool.name, tool]));

  void it('accounts for every tracked path/branch/ref parameter across all registered tools and normalizes dirty inputs to canonical wire form', () => {
    const discoveredKeys = new Set<string>();

    for (const tool of allTools) {
      const jsonSchema = toJsonSchema(tool.schema) as {
        properties?: Record<
          string,
          {
            type?: string | string[];
            anyOf?: ReadonlyArray<{ type?: string }>;
          }
        >;
      };
      const props = jsonSchema.properties ?? {};

      for (const [paramName, propSchema] of Object.entries(props)) {
        if (!TRACKED_PARAM_NAMES.has(paramName)) {
          continue;
        }
        const key = `${tool.name}.${paramName}`;
        discoveredKeys.add(key);

        const contract = PATH_BRANCH_REF_CONTRACT[key];
        assert.ok(
          contract,
          `Uncontracted path/branch/ref parameter '${key}'. Wire canonical normalization from src/shared/schemas/ado-primitives.ts and register it in PATH_BRANCH_REF_CONTRACT.`,
        );

        if (contract.kind === 'non-git-path') {
          assert.ok(
            contract.reason && contract.reason.length > 0,
            `${key}: non-git-path exemption must declare a reason`,
          );
          continue;
        }

        const directTypes = Array.isArray(propSchema.type)
          ? propSchema.type
          : propSchema.type
            ? [propSchema.type]
            : [];
        const unionTypes = (propSchema.anyOf ?? [])
          .map((branch) => branch.type)
          .filter((t): t is string => typeof t === 'string');
        const allTypes = [...directTypes, ...unionTypes];
        assert.ok(
          allTypes.includes('string'),
          `${key}: toJsonSchema(io: 'input') must emit type 'string' (got ${JSON.stringify(propSchema)})`,
        );

        const cases = DIRTY_INPUT_CASES[contract.kind];
        for (const [dirty, expected] of cases) {
          const parsed = tool.schema.parse({
            ...contract.baseArgs,
            [paramName]: dirty,
          }) as Record<string, unknown>;
          assert.strictEqual(
            parsed[paramName],
            expected,
            `${key}: parsing ${JSON.stringify(dirty)} produced ${JSON.stringify(parsed[paramName])}, expected ${JSON.stringify(expected)}`,
          );
        }
      }
    }

    for (const key of Object.keys(PATH_BRANCH_REF_CONTRACT)) {
      assert.ok(
        discoveredKeys.has(key),
        `Stale contract entry '${key}' not found in live tool registry`,
      );
    }
  });

  void it('normalizes nested gitArtifacts[].branchName in list_work_items_for_artifact', () => {
    const tool = toolsByName.get('list_work_items_for_artifact');
    assert.ok(tool, 'list_work_items_for_artifact must be registered');
    const parsed = tool.schema.parse({
      gitArtifacts: [
        {
          kind: 'branch',
          repositoryId: 'repo-1',
          branchName: '  refs/heads/feature/abc  ',
        },
      ],
    }) as {
      gitArtifacts: Array<{ kind: string; branchName: string }>;
    };
    assert.strictEqual(parsed.gitArtifacts[0]?.branchName, 'feature/abc');
  });

  void it('compiles every registered tool inputSchema cleanly under toJsonSchema (io: input) and AjvJsonSchemaValidator', () => {
    const ajv = new AjvJsonSchemaValidator();
    assert.strictEqual(allTools.length, 106);

    for (const tool of allTools) {
      const schema = toJsonSchema(tool.schema);
      assert.strictEqual(
        schema['type'],
        'object',
        `${tool.name}: inputSchema root must be type "object"`,
      );
      const validator = ajv.getValidator(schema);
      assert.strictEqual(
        typeof validator,
        'function',
        `${tool.name}: AjvJsonSchemaValidator failed to compile inputSchema`,
      );
    }
  });
});
