import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, it, mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { WebApi } from 'azure-devops-node-api';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import type { GitChange } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { GitObjectType } from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { getBuildChanges } from '../../../features/pipelines/get-build-changes/feature.ts';
import { listMyPipelineRuns } from '../../../features/pipelines/list-my-pipeline-runs/feature.ts';
import { listPipelineRevisions } from '../../../features/pipelines/list-pipeline-revisions/feature.ts';
import { listPipelinesPage } from '../../../features/pipelines/list-pipelines/feature.ts';
import { getPullRequestChanges } from '../../../features/pull-requests/get-pull-request-changes/feature.ts';
import { getPullRequestChecks } from '../../../features/pull-requests/get-pull-request-checks/feature.ts';
import { getPullRequestComments } from '../../../features/pull-requests/get-pull-request-comments/feature.ts';
import { listMyPullRequests } from '../../../features/pull-requests/list-my-pull-requests/feature.ts';
import { listPullRequests } from '../../../features/pull-requests/list-pull-requests/feature.ts';
import { getAllRepositoriesTree } from '../../../features/repositories/get-all-repositories-tree/feature.ts';
import { getRepositoryTree } from '../../../features/repositories/get-repository-tree/feature.ts';
import { buildRepositoryTree } from '../../../features/repositories/get-repository-tree/tree-builder.ts';
import { listBranches } from '../../../features/repositories/list-branches/feature.ts';
import { listCommits } from '../../../features/repositories/list-commits/feature.ts';
import { listRepositories } from '../../../features/repositories/list-repositories/feature.ts';
import { listTestPlans } from '../../../features/test-plans/plans/feature.ts';
import { listTestSuites } from '../../../features/test-plans/suites/feature.ts';
import { listSuiteTestCases } from '../../../features/test-plans/test-cases/feature.ts';
import { getWikis } from '../../../features/wikis/get-wikis/feature.ts';
import { listBacklogs } from '../../../features/work/list-backlogs/feature.ts';
import { AzureDevOpsResourceNotFoundError } from '../../errors/index.ts';
import type { ToolContext } from '../../session/azure-devops-session.ts';
import {
  buildBatchGitChangesDiffs,
  buildGitChangesDiffs,
} from '../../utils/git-diff.ts';

const REPO_ROOT = process.cwd();
const FEATURES_ROOT = path.join(REPO_ROOT, 'src/features');
const require = createRequire(
  pathToFileURL(path.join(REPO_ROOT, 'package.json')),
);
const oxcParser = require('oxc-parser') as {
  parseSync: (
    filename: string,
    sourceText: string,
  ) => { program: unknown; errors: unknown[] };
};

function makeToolContext(connection: WebApi): ToolContext {
  const userId = '11111111-1111-4111-8111-111111111111';
  const connWithConnect = Object.assign(connection, {
    connect: mock.fn(() =>
      Promise.resolve({
        authenticatedUser: {
          id: userId,
          providerDisplayName: 'Alice Developer',
        },
      }),
    ),
  });
  return {
    config: {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: 'pat',
      apiVersion: '7.1',
      defaultProject: 'DemoProject',
      readOnly: false,
      spotlighting: false,
    },
    baseUrls: {
      type: 'services',
      organization: 'contoso',
      coreBaseUrl: 'https://dev.azure.com/contoso',
      identityBaseUrl: 'https://vssps.dev.azure.com/contoso',
      searchBaseUrl: 'https://almsearch.dev.azure.com/contoso',
      analyticsBaseUrl: 'https://analytics.dev.azure.com/contoso',
    },
    getWebApi: mock.fn(() => Promise.resolve(connWithConnect)),
    resolveProjectId: (explicit?: string) => explicit ?? 'DemoProject',
    resolveOptionalProjectId: (explicit?: string) => explicit ?? 'DemoProject',
  } as unknown as ToolContext;
}

function makeFakeBlobStream(text: string): NodeJS.ReadableStream {
  return Readable.from([Buffer.from(text, 'utf8')]);
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTsFiles(fullPath));
    } else if (entry.name.endsWith('.ts') && !entry.name.includes('.spec.')) {
      out.push(fullPath);
    }
  }
  return out;
}

void describe('Category 5: SDK wire fidelity (HTTP 404 null handling & Git non-blob wire shapes)', () => {
  void describe('Guard 1: Resource-scoped SDK handlers distinguish HTTP 404 (null) from HTTP 200 empty ([])', () => {
    void it('listCommits throws AzureDevOpsResourceNotFoundError when getCommits returns null and succeeds on []', async () => {
      const conn404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getCommits: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          listCommits(conn404, {
            projectId: 'DemoProject',
            repositoryId: 'no-such-repo',
            branchName: 'main',
          }),
        AzureDevOpsResourceNotFoundError,
      );

      const connEmpty = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getCommits: mock.fn(() => Promise.resolve([])),
          }),
        ),
      } as unknown as WebApi;

      const empty = await listCommits(connEmpty, {
        projectId: 'DemoProject',
        repositoryId: 'DemoRepo',
        branchName: 'main',
      });
      assert.deepEqual(empty, { commits: [] });
    });

    void it('listPullRequests throws AzureDevOpsResourceNotFoundError when getPullRequests returns null and succeeds on []', async () => {
      const conn404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getPullRequests: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          listPullRequests(conn404, 'DemoProject', 'no-such-repo', {
            projectId: 'DemoProject',
            repositoryId: 'no-such-repo',
            status: 'active',
          }),
        AzureDevOpsResourceNotFoundError,
      );

      const connEmpty = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getPullRequests: mock.fn(() => Promise.resolve([])),
          }),
        ),
      } as unknown as WebApi;

      const empty = await listPullRequests(
        connEmpty,
        'DemoProject',
        'DemoRepo',
        {
          projectId: 'DemoProject',
          repositoryId: 'DemoRepo',
          status: 'active',
        },
      );
      assert.equal(empty.count, 0);
      assert.deepEqual(empty.value, []);
    });

    void it('listMyPullRequests throws AzureDevOpsResourceNotFoundError when getPullRequests or getPullRequestsByProject returns null', async () => {
      const connRepo404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getPullRequests: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          listMyPullRequests(makeToolContext(connRepo404), {
            projectId: 'DemoProject',
            repositoryId: 'no-such-repo',
            role: 'author',
          }),
        AzureDevOpsResourceNotFoundError,
      );

      const connProj404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getPullRequestsByProject: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          listMyPullRequests(makeToolContext(connProj404), {
            projectId: 'no-such-project',
            role: 'reviewer',
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });

    void it('getPullRequestComments throws AzureDevOpsResourceNotFoundError when getThreads or getPullRequestThread returns null', async () => {
      const connThreads404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getThreads: mock.fn(() => Promise.resolve(null)),
            getPullRequestThread: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          getPullRequestComments(
            connThreads404,
            'DemoProject',
            'no-such-repo',
            42,
            {
              projectId: 'DemoProject',
              repositoryId: 'no-such-repo',
              pullRequestId: 42,
            },
          ),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () =>
          getPullRequestComments(
            connThreads404,
            'DemoProject',
            'DemoRepo',
            42,
            {
              projectId: 'DemoProject',
              repositoryId: 'DemoRepo',
              pullRequestId: 42,
              threadId: 999,
            },
          ),
        AzureDevOpsResourceNotFoundError,
      );

      const connEmpty = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getThreads: mock.fn(() => Promise.resolve([])),
          }),
        ),
      } as unknown as WebApi;

      const empty = await getPullRequestComments(
        connEmpty,
        'DemoProject',
        'DemoRepo',
        42,
        {
          projectId: 'DemoProject',
          repositoryId: 'DemoRepo',
          pullRequestId: 42,
        },
      );
      assert.deepEqual(empty, []);
    });

    void it('getPullRequestChecks throws AzureDevOpsResourceNotFoundError when getPullRequestStatuses returns null', async () => {
      const conn404 = {
        getCoreApi: mock.fn(() =>
          Promise.resolve({
            getProject: mock.fn(() =>
              Promise.resolve({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }),
            ),
          }),
        ),
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getPullRequestStatuses: mock.fn(() => Promise.resolve(null)),
          }),
        ),
        getPolicyApi: mock.fn(() =>
          Promise.resolve({
            getPolicyEvaluations: mock.fn(() => Promise.resolve([])),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          getPullRequestChecks(conn404, {
            projectId: 'DemoProject',
            repositoryId: 'no-such-repo',
            pullRequestId: 42,
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });

    void it('getPullRequestChanges throws AzureDevOpsResourceNotFoundError when getPullRequest or getPullRequestIterations returns null', async () => {
      const conn404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getPullRequest: mock.fn(() => Promise.resolve(null)),
            getPullRequestIterations: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          getPullRequestChanges(conn404, {
            projectId: 'DemoProject',
            repositoryId: 'no-such-repo',
            pullRequestId: 42,
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });

    void it('listRepositories and getAllRepositoriesTree throw AzureDevOpsResourceNotFoundError when getRepositories returns null', async () => {
      const conn404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepositories: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () => listRepositories(conn404, { projectId: 'no-such-project' }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () =>
          getAllRepositoriesTree(conn404, {
            organizationId: 'contoso',
            projectId: 'no-such-project',
          }),
        AzureDevOpsResourceNotFoundError,
      );

      const connEmpty = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepositories: mock.fn(() => Promise.resolve([])),
          }),
        ),
      } as unknown as WebApi;

      assert.deepEqual(
        await listRepositories(connEmpty, { projectId: 'DemoProject' }),
        [],
      );
    });

    void it('getRepositoryTree throws AzureDevOpsResourceNotFoundError when getRepository or getItems returns null', async () => {
      const connRepo404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepository: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          getRepositoryTree(connRepo404, {
            projectId: 'DemoProject',
            repositoryId: 'no-such-repo',
          }),
        AzureDevOpsResourceNotFoundError,
      );

      const connPath404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRepository: mock.fn(() =>
              Promise.resolve({
                id: 'repo-1',
                name: 'DemoRepo',
                defaultBranch: 'refs/heads/main',
              }),
            ),
            getItems: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          getRepositoryTree(connPath404, {
            projectId: 'DemoProject',
            repositoryId: 'DemoRepo',
            path: '/no-such-dir',
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });

    void it('listBranches fallback throws AzureDevOpsResourceNotFoundError when getRefs returns null', async () => {
      const conn404 = {
        getGitApi: mock.fn(() =>
          Promise.resolve({
            getRefs: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () =>
          listBranches(conn404, {
            projectId: 'DemoProject',
            repositoryId: 'no-such-repo',
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });

    void it('listPipelinesPage fallback, getBuildChanges, listPipelineRevisions, and listMyPipelineRuns throw AzureDevOpsResourceNotFoundError on null', async () => {
      const connPipe404 = {
        getPipelinesApi: mock.fn(() =>
          Promise.resolve({
            listPipelines: mock.fn(() => Promise.resolve(null)),
          }),
        ),
        getBuildApi: mock.fn(() =>
          Promise.resolve({
            getBuildChanges: mock.fn(() => Promise.resolve(null)),
            getDefinitionRevisions: mock.fn(() => Promise.resolve(null)),
            getBuilds: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () => listPipelinesPage(connPipe404, { projectId: 'no-such-project' }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () =>
          getBuildChanges(connPipe404, {
            projectId: 'DemoProject',
            buildId: 99999,
          }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () =>
          listPipelineRevisions(connPipe404, {
            projectId: 'DemoProject',
            pipelineId: 99999,
          }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () =>
          listMyPipelineRuns(makeToolContext(connPipe404), {
            projectId: 'no-such-project',
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });

    void it('listBacklogs, getWikis (project-scoped), and test-plan list fallbacks throw AzureDevOpsResourceNotFoundError on null', async () => {
      const conn404 = {
        getWorkApi: mock.fn(() =>
          Promise.resolve({
            getBacklogs: mock.fn(() => Promise.resolve(null)),
          }),
        ),
        getWikiApi: mock.fn(() =>
          Promise.resolve({
            getAllWikis: mock.fn(() => Promise.resolve(null)),
          }),
        ),
        getTestPlanApi: mock.fn(() =>
          Promise.resolve({
            getTestPlans: mock.fn(() => Promise.resolve(null)),
            getTestSuitesForPlan: mock.fn(() => Promise.resolve(null)),
            getTestCaseList: mock.fn(() => Promise.resolve(null)),
          }),
        ),
      } as unknown as WebApi;

      await assert.rejects(
        () => listBacklogs(conn404, { projectId: 'no-such-project' }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () => getWikis(conn404, { projectId: 'no-such-project' }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () => listTestPlans(conn404, { projectId: 'no-such-project' }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () =>
          listTestSuites(conn404, { projectId: 'DemoProject', planId: 999 }),
        AzureDevOpsResourceNotFoundError,
      );

      await assert.rejects(
        () =>
          listSuiteTestCases(conn404, {
            projectId: 'DemoProject',
            planId: 999,
            suiteId: 888,
          }),
        AzureDevOpsResourceNotFoundError,
      );
    });
  });

  void describe('Guard 2: Real-wire Git non-blob entries (tree, folder, submodule commit, tag) never call getBlobContent', () => {
    const NON_BLOB_SHAS = new Map<string, string>([
      ['tree-sha-str-folder', 'Tree'],
      ['tree-sha-str-only', 'Tree'],
      ['tree-sha-num', 'Tree'],
      ['submodule-sha-str', 'Commit'],
      ['submodule-sha-num', 'Commit'],
      ['tag-sha-str', 'Tag'],
    ]);

    function makeStrictGitApi(
      changes: GitChange[],
    ): Pick<
      IGitApi,
      | 'getBlobContent'
      | 'getCommits'
      | 'getChanges'
      | 'getPullRequest'
      | 'getPullRequestIterations'
      | 'getPullRequestIterationChanges'
    > {
      const getBlobContent = mock.fn((_repo: string, objectId: string) => {
        const nonBlobKind = NON_BLOB_SHAS.get(objectId);
        if (nonBlobKind) {
          return Promise.reject(
            new Error(
              `Expected a Blob, but objectId ${objectId} resolved to a ${nonBlobKind}`,
            ),
          );
        }
        if (objectId === 'blob-old') {
          return Promise.resolve(makeFakeBlobStream('const x = 1;\n'));
        }
        if (objectId === 'blob-new') {
          return Promise.resolve(makeFakeBlobStream('const x = 2;\n'));
        }
        return Promise.reject(new Error(`Unexpected blob ${objectId}`));
      });

      const api = {
        getBlobContent,
        getCommits: mock.fn(() =>
          Promise.resolve([
            { commitId: 'c1', comment: 'Nested edit + submodule' },
          ]),
        ),
        getChanges: mock.fn(() => Promise.resolve({ changes })),
        getPullRequest: mock.fn(() =>
          Promise.resolve({
            pullRequestId: 42,
            repository: { project: { id: 'proj-guid' } },
          }),
        ),
        getPullRequestIterations: mock.fn(() => Promise.resolve([{ id: 1 }])),
        getPullRequestIterationChanges: mock.fn(() =>
          Promise.resolve({ changeEntries: changes }),
        ),
      };
      return api;
    }

    const REAL_WIRE_CHANGES: GitChange[] = [
      // Real Azure DevOps wire shape: string gitObjectType "tree" + isFolder: true
      {
        item: {
          path: '/src',
          objectId: 'tree-sha-str-folder',
          gitObjectType: 'tree' as unknown as GitObjectType,
          isFolder: true,
        },
      },
      // Folder without isFolder set (only string gitObjectType)
      {
        item: {
          path: '/src/nested',
          objectId: 'tree-sha-str-only',
          gitObjectType: 'tree' as unknown as GitObjectType,
        },
      },
      // Numeric enum tree
      {
        item: {
          path: '/lib',
          objectId: 'tree-sha-num',
          gitObjectType: GitObjectType.Tree,
        },
      },
      // Submodule entry: string gitObjectType "commit", isFolder omitted/false!
      {
        item: {
          path: '/vendor/submod',
          objectId: 'submodule-sha-str',
          gitObjectType: 'commit' as unknown as GitObjectType,
          isFolder: false,
        },
      },
      // Submodule entry: numeric GitObjectType.Commit
      {
        item: {
          path: '/vendor/submod2',
          objectId: 'submodule-sha-num',
          gitObjectType: GitObjectType.Commit,
        },
      },
      // Tag object entry
      {
        item: {
          path: '/tag-ref',
          objectId: 'tag-sha-str',
          gitObjectType: 'tag' as unknown as GitObjectType,
        },
      },
      // Real changed file blob with string gitObjectType "blob"
      {
        item: {
          path: '/src/nested/app.ts',
          originalObjectId: 'blob-old',
          objectId: 'blob-new',
          gitObjectType: 'blob' as unknown as GitObjectType,
        },
      },
    ];

    void it('buildGitChangesDiffs and buildBatchGitChangesDiffs skip all tree, folder, submodule, and tag entries without fetching blobs', async () => {
      const gitApi = makeStrictGitApi(REAL_WIRE_CHANGES);

      const single = await buildGitChangesDiffs(
        gitApi,
        'DemoRepo',
        'DemoProject',
        REAL_WIRE_CHANGES,
      );
      assert.equal(single.length, 1);
      const singleFirst = single[0];
      assert.ok(singleFirst !== undefined);
      assert.equal(singleFirst.path, '/src/nested/app.ts');
      assert.match(singleFirst.patch, /-const x = 1;/);
      assert.match(singleFirst.patch, /\+const x = 2;/);

      const batch = await buildBatchGitChangesDiffs(
        gitApi,
        'DemoRepo',
        'DemoProject',
        [REAL_WIRE_CHANGES],
      );
      assert.equal(batch.length, 1);
      assert.equal(batch[0]?.length, 1);
      assert.equal(batch[0]?.[0]?.path, '/src/nested/app.ts');
    });

    void it('listCommits and getPullRequestChanges succeed on commits/PRs with folder and submodule entries', async () => {
      const gitApi = makeStrictGitApi(REAL_WIRE_CHANGES);
      const connection = {
        getGitApi: mock.fn(() => Promise.resolve(gitApi)),
        getPolicyApi: mock.fn(() =>
          Promise.resolve({
            getPolicyEvaluations: mock.fn(() => Promise.resolve([])),
          }),
        ),
      } as unknown as WebApi;

      const commitsRes = await listCommits(connection, {
        projectId: 'DemoProject',
        repositoryId: 'DemoRepo',
        branchName: 'main',
      });
      assert.equal(commitsRes.commits.length, 1);
      const firstCommit = commitsRes.commits[0];
      assert.ok(firstCommit?.files !== undefined);
      assert.equal(firstCommit.files.length, 1);
      assert.equal(firstCommit.files[0]?.path, '/src/nested/app.ts');

      const prRes = await getPullRequestChanges(connection, {
        projectId: 'DemoProject',
        repositoryId: 'DemoRepo',
        pullRequestId: 42,
      });
      assert.equal(prRes.files.length, 1);
      assert.equal(prRes.files[0]?.path, '/src/nested/app.ts');
    });

    void it('buildRepositoryTree filters string gitObjectType "bad" just like numeric GitObjectType.Bad', () => {
      const tree = buildRepositoryTree({
        repositoryName: 'DemoRepo',
        rootPath: '/',
        items: [
          {
            path: '/bad-entry',
            gitObjectType: 'bad' as unknown as GitObjectType,
          },
          {
            path: '/src/app.ts',
            gitObjectType: 'blob' as unknown as GitObjectType,
            isFolder: false,
          },
        ],
      });
      assert.equal(
        tree.tree.some((e) => e.path === '/bad-entry'),
        false,
        'Expected string gitObjectType "bad" entry to be filtered out',
      );
      assert.equal(
        tree.tree.some((e) => e.path === '/src/app.ts'),
        true,
      );
    });
  });

  void describe('Guard 3: Repo-wide AST guard blocks unguarded SDK null-on-404 array coercion in src/features/', () => {
    /**
     * Explicit, audited allowlist of SDK calls that are genuinely best-effort
     * enrichments, org-level enumerations, or already guarded by an upstream
     * existence check on the same primary resource.
     */
    const ALLOWED_NULL_COALESCING_CALLS = new Set<string>([
      // Best-effort enrichment inside get_pipeline_run (run existence verified first)
      'src/features/pipelines/artifacts.ts:getArtifacts',
      // Best-effort test result fetch after getTestRuns already verified runs exist
      'src/features/pipelines/get-build-test-results/feature.ts:getTestResults',
      // Best-effort sub-fetches inside get_project_details (project verified first)
      'src/features/projects/get-project-details/feature.ts:getTeams',
      'src/features/projects/get-project-details/feature.ts:getWorkItemTypeFieldsWithReferences',
      // Org-level project enumeration (no parent resource scope)
      'src/features/projects/list-projects/feature.ts:getProjects',
      // Optional policy evaluations (may return 404/null when policies not configured)
      'src/features/pull-requests/get-pull-request-changes/feature.ts:getPolicyEvaluations',
      'src/features/pull-requests/get-pull-request-checks/feature.ts:getPolicyEvaluations',
      // Optional PR labels fetch during update_pull_request
      'src/features/pull-requests/update-pull-request/feature.ts:getPullRequestLabels',
      // Batch work item lookup where missing IDs are handled via errorPolicy: Omit
      'src/features/pull-requests/update-pull-request/feature.ts:getWorkItemsBatch',
      // Per-repo items probe inside get_all_repositories_tree (repos already enumerated; empty repos may 404)
      'src/features/repositories/get-all-repositories-tree/feature.ts:getItems',
      // Optional stats/refs enrichments inside get_repository_details (repo already verified)
      'src/features/repositories/get-repository-details/feature.ts:getBranches',
      'src/features/repositories/get-repository-details/feature.ts:getRefs',
      // Optional stats enrichment inside list_branches (repo already verified)
      'src/features/repositories/list-branches/feature.ts:getBranches',
      // User-scoped recent activity feed (no project/repo scope)
      'src/features/work-items/list-my-work-items/feature.ts:getRecentActivityData',
      // Commit changes per commit inside list_commits (commits already fetched)
      'src/features/repositories/list-commits/feature.ts:getChanges',
      // PR iteration changes (PR and iteration already verified)
      'src/features/pull-requests/get-pull-request-changes/feature.ts:getPullRequestIterationChanges',
      // Delete work item attachment validates work item existence in helper/branch
      'src/features/work-items/delete-work-item-attachment/feature.ts:getWorkItem',
    ]);

    void it('no un-allowlisted feature handler coalesces an SDK *Api.get*/list* call directly or via local variable to [] without a 404 null guard', () => {
      const violations: string[] = [];
      const files = walkTsFiles(FEATURES_ROOT);

      const unwrapSdkGetCall = (
        expr: unknown,
      ): { apiName: string; methodName: string } | null => {
        if (!expr || typeof expr !== 'object') {
          return null;
        }
        let cur = expr as Record<string, unknown>;
        while (
          cur['type'] === 'ParenthesizedExpression' ||
          cur['type'] === 'TSAsExpression' ||
          cur['type'] === 'TSNonNullExpression'
        ) {
          cur = cur['expression'] as Record<string, unknown>;
        }
        if (cur['type'] !== 'AwaitExpression') {
          return null;
        }
        const call = cur['argument'] as Record<string, unknown> | undefined;
        const callee = call?.['callee'] as Record<string, unknown> | undefined;
        const obj = callee?.['object'] as Record<string, unknown> | undefined;
        const prop = callee?.['property'] as
          | Record<string, unknown>
          | undefined;
        if (
          call?.['type'] === 'CallExpression' &&
          callee?.['type'] === 'MemberExpression' &&
          obj?.['type'] === 'Identifier' &&
          typeof obj['name'] === 'string' &&
          obj['name'].endsWith('Api') &&
          prop?.['type'] === 'Identifier' &&
          typeof prop['name'] === 'string' &&
          /^(?:get|list)[A-Z]/.test(prop['name'])
        ) {
          return { apiName: obj['name'], methodName: prop['name'] };
        }
        return null;
      };

      const isEmptyArrayExpr = (node: unknown): boolean => {
        const rec = node as Record<string, unknown> | undefined;
        return (
          rec?.['type'] === 'ArrayExpression' &&
          Array.isArray(rec['elements']) &&
          rec['elements'].length === 0
        );
      };

      for (const file of files) {
        const rel = path.relative(REPO_ROOT, file).replaceAll(path.sep, '/');
        const source = readFileSync(file, 'utf8');
        const parsed = oxcParser.parseSync(file, source);
        assert.equal(
          parsed.errors.length,
          0,
          `oxc-parser failed on ${rel}: ${JSON.stringify(parsed.errors)}`,
        );

        // Track local variables bound to `await *Api.get*/list*(...)`
        const sdkVars = new Map<
          string,
          { apiName: string; methodName: string }
        >();
        const nullGuardedVars = new Set<string>();
        const flagged = new Set<string>();

        const collectBindings = (node: unknown): void => {
          if (!node || typeof node !== 'object') {
            return;
          }
          if (Array.isArray(node)) {
            for (const item of node) {
              collectBindings(item);
            }
            return;
          }
          const rec = node as Record<string, unknown>;
          if (
            rec['type'] === 'VariableDeclarator' &&
            (rec['id'] as Record<string, unknown> | undefined)?.['type'] ===
              'Identifier'
          ) {
            const varName = (rec['id'] as { name: string }).name;
            const call = unwrapSdkGetCall(rec['init']);
            if (call) {
              sdkVars.set(varName, call);
            }
          }
          // Record variables guarded by `if (!x) throw ...` or `if (x == null) throw ...`
          if (rec['type'] === 'IfStatement') {
            const test = rec['test'] as Record<string, unknown> | undefined;
            const consequentText = source.slice(
              Number(rec['start'] ?? 0),
              Number(rec['end'] ?? 0),
            );
            if (/AzureDevOpsResourceNotFoundError/.test(consequentText)) {
              const markNegatedIdent = (expr: unknown): void => {
                const exprRec = expr as Record<string, unknown> | undefined;
                if (
                  exprRec?.['type'] === 'UnaryExpression' &&
                  exprRec['operator'] === '!' &&
                  (
                    exprRec['argument'] as Record<string, unknown> | undefined
                  )?.['type'] === 'Identifier'
                ) {
                  nullGuardedVars.add(
                    (exprRec['argument'] as { name: string }).name,
                  );
                }
              };
              markNegatedIdent(test);
              if (
                test?.['type'] === 'LogicalExpression' &&
                test['operator'] === '||'
              ) {
                markNegatedIdent(test['left']);
                markNegatedIdent(test['right']);
              }
              if (
                test?.['type'] === 'BinaryExpression' &&
                (test['operator'] === '==' || test['operator'] === '===')
              ) {
                const left = test['left'] as
                  | Record<string, unknown>
                  | undefined;
                const right = test['right'] as
                  | Record<string, unknown>
                  | undefined;
                if (
                  left?.['type'] === 'Identifier' &&
                  ((right?.['type'] === 'Literal' && right['value'] === null) ||
                    (right?.['type'] === 'Identifier' &&
                      right['name'] === 'undefined'))
                ) {
                  nullGuardedVars.add(left['name'] as string);
                }
              }
            }
          }
          for (const val of Object.values(rec)) {
            if (val && typeof val === 'object') {
              collectBindings(val);
            }
          }
        };

        const checkCoalescing = (node: unknown): void => {
          if (!node || typeof node !== 'object') {
            return;
          }
          if (Array.isArray(node)) {
            for (const item of node) {
              checkCoalescing(item);
            }
            return;
          }
          const rec = node as Record<string, unknown>;
          if (
            rec['type'] === 'LogicalExpression' &&
            (rec['operator'] === '??' || rec['operator'] === '||') &&
            isEmptyArrayExpr(rec['right'])
          ) {
            const directCall = unwrapSdkGetCall(rec['left']);
            if (directCall) {
              const key = `${rel}:${directCall.methodName}`;
              if (
                !ALLOWED_NULL_COALESCING_CALLS.has(key) &&
                !flagged.has(key)
              ) {
                flagged.add(key);
                violations.push(
                  `${key} directly coalesces (await ${directCall.apiName}.${directCall.methodName}(...)) ${String(rec['operator'])} [] without handling HTTP 404 null`,
                );
              }
            } else if (
              (rec['left'] as Record<string, unknown> | undefined)?.['type'] ===
              'Identifier'
            ) {
              const varName = (rec['left'] as { name: string }).name;
              const bound = sdkVars.get(varName);
              if (bound && !nullGuardedVars.has(varName)) {
                const key = `${rel}:${bound.methodName}`;
                if (
                  !ALLOWED_NULL_COALESCING_CALLS.has(key) &&
                  !flagged.has(key)
                ) {
                  flagged.add(key);
                  violations.push(
                    `${key} coalesces ${varName} (from ${bound.apiName}.${bound.methodName}) with ${String(rec['operator'])} [] without a prior NotFound null check`,
                  );
                }
              }
            }
          }
          // Also flag `if (!sdkVar || sdkVar.length === 0)` without a prior NotFound null guard
          if (
            rec['type'] === 'LogicalExpression' &&
            rec['operator'] === '||' &&
            (rec['left'] as Record<string, unknown> | undefined)?.['type'] ===
              'UnaryExpression' &&
            (rec['left'] as { operator?: string }).operator === '!'
          ) {
            const arg = (rec['left'] as { argument?: Record<string, unknown> })
              .argument;
            if (
              arg?.['type'] === 'Identifier' &&
              typeof arg['name'] === 'string'
            ) {
              const bound = sdkVars.get(arg['name']);
              if (bound && !nullGuardedVars.has(arg['name'])) {
                const key = `${rel}:${bound.methodName}`;
                if (
                  !ALLOWED_NULL_COALESCING_CALLS.has(key) &&
                  !flagged.has(key)
                ) {
                  flagged.add(key);
                  violations.push(
                    `${key} conflates null and empty array in !${arg['name']} || ... without a prior NotFound null check`,
                  );
                }
              }
            }
          }
          for (const val of Object.values(rec)) {
            if (val && typeof val === 'object') {
              checkCoalescing(val);
            }
          }
        };

        collectBindings(parsed.program);
        checkCoalescing(parsed.program);
      }

      assert.deepEqual(
        violations,
        [],
        `Unguarded SDK 404-null coalescing calls found:\n${violations.join('\n')}`,
      );
    });
  });
});
