import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `pull-requests` toolset.
 */

export const PullRequestOutputSchema = z.looseObject({
  pullRequestId: z.number().int().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  status: z.union([z.string(), z.number()]).optional(),
  sourceRefName: z.string().optional(),
  targetRefName: z.string().optional(),
  createdBy: z.record(z.string(), z.unknown()).optional(),
  reviewers: z.array(z.record(z.string(), z.unknown())).optional(),
  repository: z.record(z.string(), z.unknown()).optional(),
  url: z.string().optional(),
});

export const ListPullRequestsOutputSchema = z.looseObject({
  count: z.number().int().nonnegative(),
  value: z.array(PullRequestOutputSchema),
  hasMoreResults: z.boolean(),
  warning: z.string().optional(),
});

export const GetPullRequestCommentsOutputSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().nonnegative(),
});

export const AddPullRequestCommentOutputSchema = z.looseObject({
  comment: z.record(z.string(), z.unknown()).optional(),
  thread: z.record(z.string(), z.unknown()).optional(),
});

export const GetPullRequestChangesOutputSchema = z.looseObject({
  changes: z.record(z.string(), z.unknown()).optional(),
  evaluations: z.array(z.record(z.string(), z.unknown())).optional(),
  files: z.array(z.record(z.string(), z.unknown())).optional(),
  sourceRefName: z.string().optional(),
  targetRefName: z.string().optional(),
});

export const GetPullRequestChecksOutputSchema = z.looseObject({
  pullRequestId: z.number().int().optional(),
  summary: z.record(z.string(), z.unknown()).optional(),
  checks: z.array(z.record(z.string(), z.unknown())).optional(),
  policies: z.array(z.record(z.string(), z.unknown())).optional(),
  statuses: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const UpdatePullRequestThreadStatusOutputSchema = z.looseObject({
  id: z.number().int().optional(),
  status: z.union([z.string(), z.number()]).optional(),
  thread: z.record(z.string(), z.unknown()).optional(),
});

export const VotePullRequestOutputSchema = z.looseObject({
  pullRequestId: z.number().int().optional(),
  repositoryId: z.string().optional(),
  reviewerId: z.string().optional(),
  vote: z.number().optional(),
  voteLabel: z.string().optional(),
  isRequired: z.boolean().optional(),
});

export const ManagePullRequestReviewersOutputSchema = z.looseObject({
  action: z.string().optional(),
  pullRequestId: z.number().int().optional(),
  repositoryId: z.string().optional(),
  reviewers: z.array(z.record(z.string(), z.unknown())).optional(),
  results: z.array(z.record(z.string(), z.unknown())).optional(),
});
