export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './types.ts';
export { getRepository } from './get-repository/feature.ts';
export { getRepositoryDetails } from './get-repository-details/feature.ts';
export { listRepositories } from './list-repositories/feature.ts';
export { getFileContent } from './get-file-content/feature.ts';
export {
  getAllRepositoriesTree,
  formatRepositoryTree,
} from './get-all-repositories-tree/feature.ts';
export { getRepositoryTree } from './get-repository-tree/feature.ts';
export { createBranch } from './create-branch/feature.ts';
export {
  createCommit,
  applyLiteralSearchReplace,
  normalizeGitDiffPath,
} from './create-commit/feature.ts';
export { listCommits } from './list-commits/feature.ts';
export {
  listBranches,
  normalizeBranchFilter,
  isLegacyRefsApiVersion,
} from './list-branches/feature.ts';
export { listMyBranches } from './list-my-branches/feature.ts';

import {
  defineTool,
  jsonToolResult,
  textToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import { gitVersionTypeMapper } from '../../shared/enums/index.ts';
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
import { getRepository } from './get-repository/feature.ts';
import { getRepositoryDetails } from './get-repository-details/feature.ts';
import { listRepositories } from './list-repositories/feature.ts';
import { getFileContent } from './get-file-content/feature.ts';
import {
  getAllRepositoriesTree,
  formatRepositoryTree,
} from './get-all-repositories-tree/feature.ts';
import { getRepositoryTree } from './get-repository-tree/feature.ts';
import { createBranch } from './create-branch/feature.ts';
import { createCommit } from './create-commit/feature.ts';
import { listCommits } from './list-commits/feature.ts';
import { listBranches } from './list-branches/feature.ts';
import { listMyBranches } from './list-my-branches/feature.ts';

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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
        await createCommit(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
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
        'List recent commits on a branch including file-level diff content for each commit',
      schema: ListCommitsSchema,
      outputSchema: ListCommitsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await listCommits(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
