import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `pull-requests` toolset.
 */

export const PullRequestOutputSchema = z.looseObject({
  pullRequestId: z.number().int().nullable().optional(),
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  status: z.union([z.string(), z.number()]).nullable().optional(),
  sourceRefName: z.string().nullable().optional(),
  targetRefName: z.string().nullable().optional(),
  createdBy: z.record(z.string(), z.unknown()).nullable().optional(),
  reviewers: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  repository: z.record(z.string(), z.unknown()).nullable().optional(),
  url: z.string().nullable().optional(),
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
  comment: z.record(z.string(), z.unknown()).nullable().optional(),
  thread: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const GetPullRequestChangesOutputSchema = z.looseObject({
  changes: z.record(z.string(), z.unknown()).nullable().optional(),
  evaluations: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  files: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  sourceRefName: z.string().nullable().optional(),
  targetRefName: z.string().nullable().optional(),
});

export const GetPullRequestChecksOutputSchema = z.looseObject({
  pullRequestId: z.number().int().nullable().optional(),
  summary: z.record(z.string(), z.unknown()).nullable().optional(),
  checks: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  policies: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  statuses: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
});

export const UpdatePullRequestThreadStatusOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  status: z.union([z.string(), z.number()]).nullable().optional(),
  thread: z.record(z.string(), z.unknown()).nullable().optional(),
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
  reviewers: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  results: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
});
