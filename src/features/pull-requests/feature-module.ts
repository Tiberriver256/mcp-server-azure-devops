import { createLazyLoader } from '../../shared/lazy-load.ts';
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

const loadCreatePullRequest = createLazyLoader(
  './features/pull-requests/create-pull-request/feature.js',
  () => import('./create-pull-request/feature.ts'),
);
const loadGetPullRequest = createLazyLoader(
  './features/pull-requests/get-pull-request/feature.js',
  () => import('./get-pull-request/feature.ts'),
);
const loadListPullRequests = createLazyLoader(
  './features/pull-requests/list-pull-requests/feature.js',
  () => import('./list-pull-requests/feature.ts'),
);
const loadListMyPullRequests = createLazyLoader(
  './features/pull-requests/list-my-pull-requests/feature.js',
  () => import('./list-my-pull-requests/feature.ts'),
);
const loadGetPullRequestComments = createLazyLoader(
  './features/pull-requests/get-pull-request-comments/feature.js',
  () => import('./get-pull-request-comments/feature.ts'),
);
const loadAddPullRequestComment = createLazyLoader(
  './features/pull-requests/add-pull-request-comment/feature.js',
  () => import('./add-pull-request-comment/feature.ts'),
);
const loadUpdatePullRequest = createLazyLoader(
  './features/pull-requests/update-pull-request/feature.js',
  () => import('./update-pull-request/feature.ts'),
);
const loadGetPullRequestChanges = createLazyLoader(
  './features/pull-requests/get-pull-request-changes/feature.js',
  () => import('./get-pull-request-changes/feature.ts'),
);
const loadGetPullRequestChecks = createLazyLoader(
  './features/pull-requests/get-pull-request-checks/feature.js',
  () => import('./get-pull-request-checks/feature.ts'),
);
const loadUpdatePullRequestThreadStatus = createLazyLoader(
  './features/pull-requests/update-pull-request-thread-status/feature.js',
  () => import('./update-pull-request-thread-status/feature.ts'),
);
const loadMergePullRequest = createLazyLoader(
  './features/pull-requests/merge-pull-request/feature.js',
  () => import('./merge-pull-request/feature.ts'),
);
const loadVotePullRequest = createLazyLoader(
  './features/pull-requests/vote-pull-request/feature.js',
  () => import('./vote-pull-request/feature.ts'),
);
const loadManagePullRequestReviewers = createLazyLoader(
  './features/pull-requests/manage-pull-request-reviewers/feature.js',
  () => import('./manage-pull-request-reviewers/feature.ts'),
);
const loadListPrsByCommits = createLazyLoader(
  './features/pull-requests/list-prs-by-commits/feature.js',
  () => import('./list-prs-by-commits/feature.ts'),
);
const loadUpdatePullRequestComment = createLazyLoader(
  './features/pull-requests/update-pull-request-comment/feature.js',
  () => import('./update-pull-request-comment/feature.ts'),
);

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
        const [{ createPullRequest }, connection] = await Promise.all([
          loadCreatePullRequest(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const [{ getPullRequest }, connection] = await Promise.all([
          loadGetPullRequest(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const [{ listPullRequests }, connection] = await Promise.all([
          loadListPullRequests(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const { listMyPullRequests } = await loadListMyPullRequests();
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
        const [{ getPullRequestComments }, connection] = await Promise.all([
          loadGetPullRequestComments(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const [{ addPullRequestComment }, connection] = await Promise.all([
          loadAddPullRequestComment(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const [{ updatePullRequest }, connection] = await Promise.all([
          loadUpdatePullRequest(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const [{ getPullRequestChanges }, connection] = await Promise.all([
          loadGetPullRequestChanges(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await getPullRequestChanges(
          connection,
          {
            projectId: ctx.resolveProjectId(args.projectId),
            repositoryId: args.repositoryId,
            pullRequestId: args.pullRequestId,
          },
          { signal: ctx.signal },
        );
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
        const [{ getPullRequestChecks }, connection] = await Promise.all([
          loadGetPullRequestChecks(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const [{ updatePullRequestThreadStatus }, connection] =
          await Promise.all([
            loadUpdatePullRequestThreadStatus(),
            ctx.getWebApi(args.organizationId),
          ]);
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
        const [{ mergePullRequest }, connection] = await Promise.all([
          loadMergePullRequest(),
          ctx.getWebApi(),
        ]);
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
        const { votePullRequest } = await loadVotePullRequest();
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
        const { managePullRequestReviewers } =
          await loadManagePullRequestReviewers();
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
        const [{ listPrsByCommits }, connection] = await Promise.all([
          loadListPrsByCommits(),
          ctx.getWebApi(args.organizationId),
        ]);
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
        const [{ updatePullRequestComment }, connection] = await Promise.all([
          loadUpdatePullRequestComment(),
          ctx.getWebApi(args.organizationId),
        ]);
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
