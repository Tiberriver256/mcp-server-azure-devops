import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `repositories` toolset.
 */

export const GitRepositoryOutputSchema = z.looseObject({
  id: z.string().optional(),
  name: z.string().optional(),
  url: z.string().optional(),
  project: z.record(z.string(), z.unknown()).optional(),
  defaultBranch: z.string().optional(),
  remoteUrl: z.string().optional(),
  webUrl: z.string().optional(),
  size: z.number().optional(),
  isDisabled: z.boolean().optional(),
});

export const GetRepositoryOutputSchema = GitRepositoryOutputSchema;

export const GetRepositoryDetailsOutputSchema = z.looseObject({
  repository: GitRepositoryOutputSchema.optional(),
  statistics: z.record(z.string(), z.unknown()).optional(),
  refs: z.record(z.string(), z.unknown()).optional(),
});

export const ListRepositoriesOutputSchema = z.object({
  items: z.array(GitRepositoryOutputSchema),
  count: z.number().int().nonnegative(),
});

export const GetFileContentOutputSchema = z.object({
  content: z.string(),
  isDirectory: z.boolean(),
});

export const RepositoryTreeSummaryOutputSchema = z.looseObject({
  name: z.string(),
  tree: z.array(z.record(z.string(), z.unknown())),
  stats: z.record(z.string(), z.unknown()),
  error: z.string().optional(),
});

export const GetAllRepositoriesTreeOutputSchema = z.object({
  repositories: z.array(RepositoryTreeSummaryOutputSchema),
  text: z.string(),
});

export const GetRepositoryTreeOutputSchema = RepositoryTreeSummaryOutputSchema;

export const CreateBranchOutputSchema = z.object({
  created: z.boolean(),
  message: z.string(),
  branchName: z.string(),
  sourceBranch: z.string(),
});

export const CreateCommitOutputSchema = z.object({
  created: z.boolean(),
  message: z.string(),
  branchName: z.string(),
});

export const ListCommitsOutputSchema = z.looseObject({
  commits: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().nonnegative().optional(),
});

export const ListBranchesOutputSchema = z.looseObject({
  branches: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});
