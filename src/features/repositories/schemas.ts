import { z } from 'zod';
import {
  gitBranchNameSchema,
  optionalGitBranchNameSchema,
  optionalGitRepoPathSchema,
} from '../../shared/schemas/ado-primitives.ts';

const defaultProjectDesc =
  'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)';
const defaultOrgDesc =
  'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)';

/**
 * Schema for getting a repository
 */
export const GetRepositorySchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  repositoryId: z.string().describe('The ID or name of the repository'),
});

/**
 * Schema for getting detailed repository information
 */
export const GetRepositoryDetailsSchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  repositoryId: z.string().describe('The ID or name of the repository'),
  includeStatistics: z
    .boolean()
    .optional()
    .default(false)
    .describe('Whether to include branch statistics'),
  includeRefs: z
    .boolean()
    .optional()
    .default(false)
    .describe('Whether to include repository refs'),
  refFilter: z
    .string()
    .optional()
    .describe('Optional filter for refs (for example, "heads/" or "tags/")'),
  branchName: optionalGitBranchNameSchema().describe(
    'Plain branch name without the "refs/heads/" prefix (such as "main") to get statistics for when includeStatistics is true',
  ),
});

/**
 * Schema for listing repositories
 */
export const ListRepositoriesSchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  includeLinks: z
    .boolean()
    .optional()
    .describe('Whether to include reference links'),
});

/**
 * Schema for getting file content
 */
export const GetFileContentSchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  repositoryId: z.string().describe('The ID or name of the repository'),
  path: optionalGitRepoPathSchema({ preserveTrailingSlash: true })
    .prefault('/')
    .describe('Path to the file or folder'),
  version: z
    .string()
    .optional()
    .describe(
      'The version (branch, tag, or commit) to get content from. Must be provided together with versionType because omitting either reads the default branch.',
    ),
  versionType: z
    .enum(['branch', 'commit', 'tag'])
    .optional()
    .describe(
      'Type of version specified (branch, commit, or tag). Must be provided together with version because omitting either reads the default branch.',
    ),
});

/**
 * Schema for getting all repositories tree structure
 */
export const GetAllRepositoriesTreeSchema = z.object({
  organizationId: z.string().optional().describe(defaultOrgDesc),
  projectId: z.string().optional().describe(defaultProjectDesc),
  repositoryPattern: z
    .string()
    .optional()
    .describe(
      'Repository name pattern (wildcard characters allowed) to filter which repositories are included',
    ),
  depth: z
    .number()
    .int()
    .min(0)
    .max(10)
    .optional()
    .default(0)
    .describe(
      'Maximum depth to traverse within each repository (0 = unlimited)',
    ),
  pattern: z
    .string()
    .optional()
    .describe(
      'File pattern (wildcard characters allowed) to filter files by within each repository',
    ),
});

/**
 * Schema for getting a tree for a single repository
 */
export const GetRepositoryTreeSchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  repositoryId: z.string().describe('The ID or name of the repository'),
  path: optionalGitRepoPathSchema()
    .prefault('/')
    .describe('Path within the repository to start from'),
  depth: z
    .number()
    .int()
    .min(0)
    .max(10)
    .optional()
    .default(0)
    .describe('Maximum depth to traverse (0 = unlimited)'),
});

/**
 * Schema for creating a new branch
 */
export const CreateBranchSchema = z
  .object({
    projectId: z.string().optional().describe(defaultProjectDesc),
    organizationId: z.string().optional().describe(defaultOrgDesc),
    repositoryId: z.string().describe('The ID or name of the repository'),
    sourceBranch: gitBranchNameSchema().describe(
      'Name of the branch to copy from (without "refs/heads/", for example "master")',
    ),
    newBranch: gitBranchNameSchema().describe(
      'Name of the new branch to create (without "refs/heads/", for example "feature/my-branch")',
    ),
  })
  .describe(
    'Create a new branch from an existing branch.\n' +
      '- Pass plain branch names (no "refs/heads/"). Example: sourceBranch="master", newBranch="codex/test1".\n' +
      '- When creating pull requests later, use fully-qualified refs (for example, "refs/heads/codex/test1").',
  );

/**
 * Schema for creating a commit with multiple file changes
 */
export const CreateCommitSchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  repositoryId: z.string().describe('The ID or name of the repository'),
  branchName: gitBranchNameSchema().describe(
    'Branch name to commit to (without "refs/heads/", for example "main")',
  ),
  commitMessage: z.string().describe('Commit message'),
  changes: z
    .array(
      z
        .object({
          path: z
            .string()
            .optional()
            .describe(
              'File path (required for search/replace, optional for patch where the diff header specifies the path)',
            ),
          patch: z
            .string()
            .optional()
            .describe(
              'Unified git diff for a single file with `diff --git`, `---`/`+++` headers (`/dev/null` for add/delete), numbered `@@ -oldStart,oldLines +newStart,newLines @@` hunks, and 3-5 context lines',
            ),
          search: z
            .string()
            .optional()
            .describe(
              'Exact text to find in the file (must be paired with `replace` and `path`)',
            ),
          replace: z
            .string()
            .optional()
            .describe(
              'Exact replacement text for `search` (must be paired with `search` and `path`)',
            ),
        })
        .refine(
          (data) => {
            const hasPatch = !!data.patch;
            const hasSearchReplace =
              !!data.search && data.replace !== undefined;
            return hasPatch || hasSearchReplace;
          },
          {
            error:
              'Either "patch" or both "search" and "replace" must be provided',
          },
        ),
    )
    .describe(
      'File changes as either search/replace entries or unified git diffs (one entry per file path)',
    ),
});

/**
 * Schema for listing commits on a branch
 */
export const ListCommitsSchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  repositoryId: z.string().describe('The ID or name of the repository'),
  branchName: gitBranchNameSchema().describe(
    'Plain branch name without the "refs/heads/" prefix (such as "main") to list commits from',
  ),
  top: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Maximum number of commits to return (1-100, default: 10)'),
  skip: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Number of commits to skip from the newest (>= 0)'),
  includeDiffs: z
    .boolean()
    .default(true)
    .describe(
      'Whether to fetch per-file unified diffs for each commit (default: true). Set to false to return commit metadata only without downloading changes or blobs.',
    ),
});

/**
 * Schema for listing branches in a repository
 */
export const ListBranchesSchema = z
  .object({
    projectId: z.string().optional().describe(defaultProjectDesc),
    organizationId: z.string().optional().describe(defaultOrgDesc),
    repositoryId: z
      .string()
      .trim()
      .min(1)
      .describe('The ID or name of the repository'),
    filter: z
      .string()
      .optional()
      .describe(
        'Optional branch name prefix filter (for example, "feature/" or "heads/feature/"). Automatically scoped to heads/. Cannot be combined with includeMyBranches: true.',
      ),
    filterContains: z
      .string()
      .optional()
      .describe('Optional substring filter for branch names'),
    includeMyBranches: z
      .boolean()
      .optional()
      .describe(
        'Return only branches created by the authenticated caller. Cannot be combined with filter.',
      ),
    includeStatuses: z
      .boolean()
      .optional()
      .describe('Include Git commit statuses on each branch'),
    latestStatusesOnly: z
      .boolean()
      .optional()
      .describe(
        'Return only the latest status per context (requires includeStatuses: true)',
      ),
    includeStats: z
      .boolean()
      .optional()
      .describe(
        'Enrich branches with aheadCount, behindCount, isBaseVersion, and tip commit from stats/branches',
      ),
    top: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .describe(
        'Maximum number of branches to return per page (1 to 1000, supported on Azure DevOps Services and Server 2020+)',
      ),
    continuationToken: z
      .string()
      .optional()
      .describe(
        'Continuation token from a previous list_branches response (supported on Azure DevOps Services and Server 2020+)',
      ),
  })
  .superRefine((data, ctx) => {
    if (
      data.includeMyBranches === true &&
      typeof data.filter === 'string' &&
      data.filter.trim().length > 0
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Cannot combine filter with includeMyBranches: true (mutually exclusive in Azure DevOps Git Refs API)',
        path: ['filter'],
      });
    }
    if (data.latestStatusesOnly === true && data.includeStatuses !== true) {
      ctx.addIssue({
        code: 'custom',
        message: 'latestStatusesOnly requires includeStatuses to be true',
        path: ['latestStatusesOnly'],
      });
    }
  });

/**
 * Schema for listing branches created by the authenticated caller
 */
export const ListMyBranchesSchema = z.object({
  projectId: z.string().optional().describe(defaultProjectDesc),
  organizationId: z.string().optional().describe(defaultOrgDesc),
  repositoryId: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Optional repository ID or name (scans up to maxRepositories repositories in the project when omitted)',
    ),
  filter: z
    .string()
    .optional()
    .describe(
      'Optional branch name prefix filter applied client-side alongside includeMyBranches (for example, "feature/" or "heads/feature/")',
    ),
  filterContains: z
    .string()
    .optional()
    .describe('Optional substring filter for branch names'),
  includeStatuses: z
    .boolean()
    .optional()
    .describe('Include Git commit statuses on each branch'),
  includeStats: z
    .boolean()
    .optional()
    .describe(
      'Enrich branches with aheadCount, behindCount, isBaseVersion, and tip commit from stats/branches',
    ),
  top: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .default(50)
    .describe('Maximum number of branches to return (1-200, default: 50)'),
  maxRepositories: z
    .number()
    .int()
    .min(1)
    .max(50)
    .optional()
    .default(20)
    .describe(
      'Maximum number of project repositories to scan when repositoryId is omitted (1-50, default: 20)',
    ),
});

export const MyBranchEntryOutputSchema = z.looseObject({
  repositoryId: z.string(),
  repositoryName: z.string(),
  name: z.string(),
  refName: z.string(),
  objectId: z.string().optional(),
  isLocked: z.boolean(),
  aheadCount: z.number().int().optional(),
  behindCount: z.number().int().optional(),
  isBaseVersion: z.boolean().optional(),
  statuses: z.array(z.record(z.string(), z.unknown())).optional(),
  creator: z.record(z.string(), z.unknown()).optional(),
  isLockedBy: z.record(z.string(), z.unknown()).optional(),
  commit: z.record(z.string(), z.unknown()).optional(),
});

export const ListMyBranchesOutputSchema = z.object({
  projectId: z.string(),
  repositoryId: z.string().optional(),
  count: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  scannedRepositories: z.number().int().nonnegative(),
  truncatedRepositories: z.number().int().nonnegative(),
  branches: z.array(MyBranchEntryOutputSchema),
});
