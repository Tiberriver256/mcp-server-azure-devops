import { gitVersionTypeMapper } from '../../shared/enums/index.ts';
import { createLazyLoader } from '../../shared/lazy-load.ts';
import {
  defineTool,
  jsonToolResult,
  textToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import {
  CreateBranchSchema,
  CreateCommitSchema,
  GetAllRepositoriesTreeSchema,
  GetFileContentSchema,
  GetRepositoryDetailsSchema,
  GetRepositorySchema,
  GetRepositoryTreeSchema,
  ListBranchesSchema,
  ListCommitsSchema,
  ListMyBranchesOutputSchema,
  ListMyBranchesSchema,
  ListRepositoriesSchema,
} from './schemas.ts';
import {
  CreateBranchOutputSchema,
  CreateCommitOutputSchema,
  GetAllRepositoriesTreeOutputSchema,
  GetFileContentOutputSchema,
  GetRepositoryDetailsOutputSchema,
  GetRepositoryOutputSchema,
  GetRepositoryTreeOutputSchema,
  ListBranchesOutputSchema,
  ListCommitsOutputSchema,
  ListRepositoriesOutputSchema,
} from './output-schemas.ts';

const loadGetRepository = createLazyLoader(
  './features/repositories/get-repository/feature.js',
  () => import('./get-repository/feature.ts'),
);
const loadGetRepositoryDetails = createLazyLoader(
  './features/repositories/get-repository-details/feature.js',
  () => import('./get-repository-details/feature.ts'),
);
const loadListRepositories = createLazyLoader(
  './features/repositories/list-repositories/feature.js',
  () => import('./list-repositories/feature.ts'),
);
const loadGetFileContent = createLazyLoader(
  './features/repositories/get-file-content/feature.js',
  () => import('./get-file-content/feature.ts'),
);
const loadGetAllRepositoriesTree = createLazyLoader(
  './features/repositories/get-all-repositories-tree/feature.js',
  () => import('./get-all-repositories-tree/feature.ts'),
);
const loadGetRepositoryTree = createLazyLoader(
  './features/repositories/get-repository-tree/feature.js',
  () => import('./get-repository-tree/feature.ts'),
);
const loadCreateBranch = createLazyLoader(
  './features/repositories/create-branch/feature.js',
  () => import('./create-branch/feature.ts'),
);
const loadCreateCommit = createLazyLoader(
  './features/repositories/create-commit/feature.js',
  () => import('./create-commit/feature.ts'),
);
const loadListCommits = createLazyLoader(
  './features/repositories/list-commits/feature.js',
  () => import('./list-commits/feature.ts'),
);
const loadListBranches = createLazyLoader(
  './features/repositories/list-branches/feature.js',
  () => import('./list-branches/feature.ts'),
);
const loadListMyBranches = createLazyLoader(
  './features/repositories/list-my-branches/feature.js',
  () => import('./list-my-branches/feature.ts'),
);

export const repositoriesFeature: FeatureModule = {
  toolset: 'repositories',
  tools: [
    defineTool({
      name: 'get_repository',
      description:
        'Get core metadata for a specific repository (use get_repository_details for branch statistics and refs)',
      schema: GetRepositorySchema,
      outputSchema: GetRepositoryOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getRepository }, connection] = await Promise.all([
          loadGetRepository(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await getRepository(
          connection,
          ctx.resolveProjectId(args.projectId),
          args.repositoryId,
        );
      },
    }),
    defineTool({
      name: 'get_repository_details',
      description:
        'Get detailed information about a repository including statistics and refs',
      schema: GetRepositoryDetailsSchema,
      outputSchema: GetRepositoryDetailsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getRepositoryDetails }, connection] = await Promise.all([
          loadGetRepositoryDetails(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await getRepositoryDetails(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          repositoryId: args.repositoryId,
          includeStatistics: args.includeStatistics,
          includeRefs: args.includeRefs,
          refFilter: args.refFilter,
          branchName: args.branchName,
        });
      },
    }),
    defineTool({
      name: 'list_repositories',
      description: 'List repositories in a project',
      schema: ListRepositoriesSchema,
      outputSchema: ListRepositoriesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listRepositories }, connection] = await Promise.all([
          loadListRepositories(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await listRepositories(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
    defineTool({
      name: 'get_file_content',
      description: 'Get content of a file or directory from a repository',
      schema: GetFileContentSchema,
      outputSchema: GetFileContentOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getFileContent }, connection] = await Promise.all([
          loadGetFileContent(),
          ctx.getWebApi(args.organizationId),
        ]);
        const versionTypeEnum =
          args.versionType && args.version
            ? gitVersionTypeMapper.toEnum(args.versionType)
            : undefined;

        return await getFileContent(
          connection,
          ctx.resolveProjectId(args.projectId),
          args.repositoryId,
          args.path,
          versionTypeEnum !== undefined && args.version
            ? { versionType: versionTypeEnum, version: args.version }
            : undefined,
        );
      },
    }),
    defineTool({
      name: 'get_all_repositories_tree',
      description:
        'Display a hierarchical tree view of files and directories across multiple Azure DevOps repositories within a project, based on their default branches',
      schema: GetAllRepositoriesTreeSchema,
      outputSchema: GetAllRepositoriesTreeOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getAllRepositoriesTree, formatRepositoryTree }, connection] =
          await Promise.all([
            loadGetAllRepositoriesTree(),
            ctx.getWebApi(args.organizationId),
          ]);
        const result = await getAllRepositoriesTree(
          connection,
          {
            ...args,
            projectId: ctx.resolveProjectId(args.projectId),
            organizationId:
              args.organizationId ??
              ctx.baseUrls.organization ??
              ctx.baseUrls.collection ??
              '',
          },
          ctx.signal || ctx.reportProgress
            ? { signal: ctx.signal, reportProgress: ctx.reportProgress }
            : undefined,
        );

        const sections = result.repositories.map((repo) =>
          formatRepositoryTree(repo.name, repo.tree, repo.stats, repo.error),
        );
        const text = sections.length > 0 ? `${sections.join('\n')}\n` : '';
        return textToolResult(
          { repositories: result.repositories, text },
          text,
        );
      },
    }),
    defineTool({
      name: 'get_repository_tree',
      description:
        'Display a hierarchical tree view of files and directories within a single repository starting from an optional path',
      schema: GetRepositoryTreeSchema,
      outputSchema: GetRepositoryTreeOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getRepositoryTree }, connection] = await Promise.all([
          loadGetRepositoryTree(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await getRepositoryTree(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'create_branch',
      description: 'Create a new branch from an existing one',
      schema: CreateBranchSchema,
      outputSchema: CreateBranchOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ createBranch }, connection] = await Promise.all([
          loadCreateBranch(),
          ctx.getWebApi(args.organizationId),
        ]);
        await createBranch(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
        const message = 'Branch created successfully';
        return textToolResult(
          {
            created: true,
            message,
            branchName: args.newBranch,
            sourceBranch: args.sourceBranch,
          },
          message,
        );
      },
    }),
    defineTool({
      name: 'create_commit',
      description: [
        'Create a commit on an existing branch with one change entry per file path (pass plain branch names without "refs/heads/").',
        'Prefer search/replace (`path`, `search`, `replace`) for targeted edits. Use unified git `patch` with numbered `@@ -old,len +new,len @@` hunks (and `/dev/null` headers) for file additions, deletions, or multi-hunk diffs.',
      ].join(' '),
      schema: CreateCommitSchema,
      outputSchema: CreateCommitOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ createCommit }, connection] = await Promise.all([
          loadCreateCommit(),
          ctx.getWebApi(args.organizationId),
        ]);
        await createCommit(
          connection,
          {
            ...args,
            projectId: ctx.resolveProjectId(args.projectId),
          },
          { signal: ctx.signal },
        );
        const message = 'Commit created successfully';
        return textToolResult(
          {
            created: true,
            message,
            branchName: args.branchName,
          },
          message,
        );
      },
    }),
    defineTool({
      name: 'list_commits',
      description:
        'List recent commits on a branch with optional file-level unified diffs (set includeDiffs to false for fast commit metadata without downloading file patches)',
      schema: ListCommitsSchema,
      outputSchema: ListCommitsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listCommits }, connection] = await Promise.all([
          loadListCommits(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await listCommits(
          connection,
          {
            ...args,
            projectId: ctx.resolveProjectId(args.projectId),
          },
          { signal: ctx.signal },
        );
      },
    }),
    defineTool({
      name: 'list_branches',
      description:
        'List branches in a Git repository with optional prefix/substring filters, includeMyBranches, commit statuses, continuation-token pagination, and ahead/behind branch statistics',
      schema: ListBranchesSchema,
      outputSchema: ListBranchesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listBranches }, connection] = await Promise.all([
          loadListBranches(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await listBranches(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'list_my_branches',
      description:
        'List branches created by the authenticated caller in one repository or across bounded project repositories',
      schema: ListMyBranchesSchema,
      outputSchema: ListMyBranchesOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ listMyBranches }, connection] = await Promise.all([
          loadListMyBranches(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await listMyBranches(
          connection,
          {
            projectId: ctx.resolveProjectId(args.projectId),
            repositoryId: args.repositoryId,
            filter: args.filter,
            filterContains: args.filterContains,
            includeStatuses: args.includeStatuses,
            includeStats: args.includeStats,
            top: args.top,
            maxRepositories: args.maxRepositories,
          },
          ctx.signal || ctx.reportProgress
            ? { signal: ctx.signal, reportProgress: ctx.reportProgress }
            : undefined,
        );
        return jsonToolResult({ ...result });
      },
    }),
  ],
};
