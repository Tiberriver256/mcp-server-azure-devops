export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './types.ts';
export { createPullRequest } from './create-pull-request/feature.ts';
export { getPullRequest } from './get-pull-request/feature.ts';
export { listPullRequests } from './list-pull-requests/feature.ts';
export { listMyPullRequests } from './list-my-pull-requests/feature.ts';
export { getPullRequestComments } from './get-pull-request-comments/feature.ts';
export { addPullRequestComment } from './add-pull-request-comment/feature.ts';
export { updatePullRequest } from './update-pull-request/feature.ts';
export { getPullRequestChanges } from './get-pull-request-changes/feature.ts';
export {
  getPullRequestChecks,
  parseNumeric,
} from './get-pull-request-checks/feature.ts';
export { updatePullRequestThreadStatus } from './update-pull-request-thread-status/feature.ts';
export { mergePullRequest } from './merge-pull-request/feature.ts';
export {
  votePullRequest,
  normalizePullRequestVote,
  getPullRequestVoteLabel,
} from './vote-pull-request/feature.ts';
export { managePullRequestReviewers } from './manage-pull-request-reviewers/feature.ts';
export { listPrsByCommits } from './list-prs-by-commits/feature.ts';
export { updatePullRequestComment } from './update-pull-request-comment/feature.ts';

import {
  defineTool,
  jsonToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import {
  AddPullRequestCommentSchema,
  CreatePullRequestSchema,
  GetPullRequestChangesSchema,
  GetPullRequestChecksSchema,
  GetPullRequestCommentsSchema,
  GetPullRequestSchema,
  ListMyPullRequestsOutputSchema,
  ListMyPullRequestsSchema,
  ListPrsByCommitsOutputSchema,
  ListPrsByCommitsSchema,
  ListPullRequestsSchema,
  ManagePullRequestReviewersSchema,
  MergePullRequestSchema,
  UpdatePullRequestCommentOutputSchema,
  UpdatePullRequestCommentSchema,
  UpdatePullRequestSchema,
  UpdatePullRequestThreadStatusSchema,
  VotePullRequestSchema,
} from './schemas.ts';
import {
  AddPullRequestCommentOutputSchema,
  GetPullRequestChangesOutputSchema,
  GetPullRequestChecksOutputSchema,
  GetPullRequestCommentsOutputSchema,
  ListPullRequestsOutputSchema,
  ManagePullRequestReviewersOutputSchema,
  PullRequestOutputSchema,
  UpdatePullRequestThreadStatusOutputSchema,
  VotePullRequestOutputSchema,
} from './output-schemas.ts';
import { createPullRequest } from './create-pull-request/feature.ts';
import { getPullRequest } from './get-pull-request/feature.ts';
import { listPullRequests } from './list-pull-requests/feature.ts';
import { listMyPullRequests } from './list-my-pull-requests/feature.ts';
import { getPullRequestComments } from './get-pull-request-comments/feature.ts';
import { addPullRequestComment } from './add-pull-request-comment/feature.ts';
import { updatePullRequest } from './update-pull-request/feature.ts';
import { getPullRequestChanges } from './get-pull-request-changes/feature.ts';
import { getPullRequestChecks } from './get-pull-request-checks/feature.ts';
import { updatePullRequestThreadStatus } from './update-pull-request-thread-status/feature.ts';
import { mergePullRequest } from './merge-pull-request/feature.ts';
import { votePullRequest } from './vote-pull-request/feature.ts';
import { managePullRequestReviewers } from './manage-pull-request-reviewers/feature.ts';
import { listPrsByCommits } from './list-prs-by-commits/feature.ts';
import { updatePullRequestComment } from './update-pull-request-comment/feature.ts';

export const pullRequestsFeature: FeatureModule = {
  toolset: 'pull-requests',
  tools: [
    defineTool({
      name: 'create_pull_request',
      description:
        'Create a new pull request, including reviewers, linked work items, and optional tags',
      schema: CreatePullRequestSchema,
      outputSchema: PullRequestOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await createPullRequest(
          connection,
          ctx.resolveProjectId(args.projectId),
          args.repositoryId,
          args,
          ctx,
        );
      },
    }),
    defineTool({
      name: 'get_pull_request',
      description:
        'Get a pull request by ID without requiring repositoryId (recommended on Azure DevOps Server where PR IDs are project-scoped)',
      schema: GetPullRequestSchema,
      outputSchema: PullRequestOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await getPullRequest(connection, {
          projectId: args.projectId,
          pullRequestId: args.pullRequestId,
        });
      },
    }),
    defineTool({
      name: 'list_pull_requests',
      description: 'List pull requests in a repository',
      schema: ListPullRequestsSchema,
      outputSchema: ListPullRequestsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        const projectId = ctx.resolveProjectId(args.projectId);
        return await listPullRequests(
          connection,
          projectId,
          args.repositoryId,
          {
            projectId,
            repositoryId: args.repositoryId,
            status: args.status,
            creatorId: args.creatorId,
            reviewerId: args.reviewerId,
            sourceRefName: args.sourceRefName,
            targetRefName: args.targetRefName,
            top: args.top,
            skip: args.skip,
          },
        );
      },
    }),
    defineTool({
      name: 'list_my_pull_requests',
      description:
        'List pull requests authored by or assigned for review to the authenticated caller across a repository or entire project',
      schema: ListMyPullRequestsSchema,
      outputSchema: ListMyPullRequestsOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const result = await listMyPullRequests(ctx, args);
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'get_pull_request_comments',
      description: 'Get comments from a specific pull request',
      schema: GetPullRequestCommentsSchema,
      outputSchema: GetPullRequestCommentsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        const projectId = ctx.resolveProjectId(args.projectId);
        const result = await getPullRequestComments(
          connection,
          projectId,
          args.repositoryId,
          args.pullRequestId,
          {
            projectId,
            repositoryId: args.repositoryId,
            pullRequestId: args.pullRequestId,
            threadId: args.threadId,
            includeDeleted: args.includeDeleted,
            top: args.top,
          },
        );
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
    defineTool({
      name: 'add_pull_request_comment',
      description:
        'Add a comment to a pull request (repositoryId is optional and derived from pullRequestId when omitted)',
      schema: AddPullRequestCommentSchema,
      outputSchema: AddPullRequestCommentOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        const projectId = ctx.resolveProjectId(args.projectId);
        return await addPullRequestComment(
          connection,
          projectId,
          args.repositoryId,
          args.pullRequestId,
          {
            projectId,
            repositoryId: args.repositoryId,
            pullRequestId: args.pullRequestId,
            content: args.content,
            threadId: args.threadId,
            parentCommentId: args.parentCommentId,
            filePath: args.filePath,
            lineNumber: args.lineNumber,
            endLineNumber: args.endLineNumber,
            status: args.status,
          },
        );
      },
    }),
    defineTool({
      name: 'update_pull_request',
      description:
        'Update an existing pull request with new properties, manage reviewers and work items, and add or remove tags',
      schema: UpdatePullRequestSchema,
      outputSchema: PullRequestOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await updatePullRequest(
          {
            ...args,
            projectId: ctx.resolveProjectId(args.projectId),
          },
          connection,
          ctx,
        );
      },
    }),
    defineTool({
      name: 'get_pull_request_changes',
      description:
        'Get the files changed in a pull request, their unified diffs, source/target branch names, and the status of policy evaluations',
      schema: GetPullRequestChangesSchema,
      outputSchema: GetPullRequestChangesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await getPullRequestChanges(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          repositoryId: args.repositoryId,
          pullRequestId: args.pullRequestId,
        });
      },
    }),
    defineTool({
      name: 'get_pull_request_checks',
      description: [
        'Summarize the latest status checks and policy evaluations for a pull request.',
        '- Surfaces pipeline and run identifiers so you can jump straight to the blocking validation.',
        '- Pair with pipeline tools (such as get_pipeline_run and pipeline_timeline) to inspect failures in depth.',
      ].join('\n'),
      schema: GetPullRequestChecksSchema,
      outputSchema: GetPullRequestChecksOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await getPullRequestChecks(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          repositoryId: args.repositoryId,
          pullRequestId: args.pullRequestId,
        });
      },
    }),
    defineTool({
      name: 'update_pull_request_thread_status',
      description:
        'Update the status of a comment thread in a pull request (repositoryId is optional and derived from pullRequestId when omitted)',
      schema: UpdatePullRequestThreadStatusSchema,
      outputSchema: UpdatePullRequestThreadStatusOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        return await updatePullRequestThreadStatus(
          connection,
          ctx.resolveProjectId(args.projectId),
          args.repositoryId,
          args.pullRequestId,
          args.threadId,
          args,
        );
      },
    }),
    defineTool({
      name: 'merge_pull_request',
      description:
        'Complete (merge) an active pull request immediately or enable/cancel auto-complete with merge strategy, source branch deletion, work item transitions, and policy bypass options. Derives repositoryId from pullRequestId when omitted and supports Azure DevOps Services and Azure DevOps Server.',
      schema: MergePullRequestSchema,
      outputSchema: PullRequestOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: false,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi();
        return await mergePullRequest(
          connection,
          {
            ...args,
            projectId: ctx.resolveOptionalProjectId(args.projectId),
          },
          ctx,
        );
      },
    }),
    defineTool({
      name: 'vote_pull_request',
      description:
        'Cast or reset a reviewer vote on a pull request (10/approved, 5/approvedWithSuggestions, 0/noVote, -5/waitingForAuthor, -10/rejected). Auto-derives repositoryId and authenticated caller when omitted, and preserves existing isRequired status unless explicitly overridden.',
      schema: VotePullRequestSchema,
      outputSchema: VotePullRequestOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      handler: async (ctx, args) => {
        return await votePullRequest(ctx, args);
      },
    }),
    defineTool({
      name: 'manage_pull_request_reviewers',
      description:
        'List, add, update (required/optional), or remove reviewers on a pull request. Resolves reviewer emails/names to Azure DevOps GUIDs across Azure DevOps Services and Azure DevOps Server and reports explicit per-reviewer results.',
      schema: ManagePullRequestReviewersSchema,
      outputSchema: ManagePullRequestReviewersOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        return await managePullRequestReviewers(ctx, args);
      },
    }),
    defineTool({
      name: 'list_prs_by_commits',
      description:
        'Find pull requests associated with one or more commit SHAs in a repository (supports lastMergeCommit and commit query modes)',
      schema: ListPrsByCommitsSchema,
      outputSchema: ListPrsByCommitsOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        const result = await listPrsByCommits(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          repositoryId: args.repositoryId,
          commits: args.commits,
          queryType: args.queryType,
        });
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'update_pull_request_comment',
      description:
        'Edit the markdown content of an existing pull request thread comment (repositoryId is optional and derived from pullRequestId when omitted)',
      schema: UpdatePullRequestCommentSchema,
      outputSchema: UpdatePullRequestCommentOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const connection = await ctx.getWebApi(args.organizationId);
        const result = await updatePullRequestComment(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          repositoryId: args.repositoryId,
          pullRequestId: args.pullRequestId,
          threadId: args.threadId,
          commentId: args.commentId,
          content: args.content,
        });
        return jsonToolResult({ ...result });
      },
    }),
  ],
};
