import { createLazyLoader } from '../../shared/lazy-load.ts';
import {
  defineTool,
  jsonToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import {
  AddWorkItemCommentSchema,
  CreateWorkItemAttachmentSchema,
  CreateWorkItemSchema,
  DeleteWorkItemAttachmentSchema,
  GetSavedQuerySchema,
  GetWorkItemAttachmentSchema,
  GetWorkItemCommentsSchema,
  GetWorkItemRevisionsSchema,
  GetWorkItemSchema,
  GetWorkItemTypeSchema,
  GetWorkItemsBatchSchema,
  LinkWorkItemToPullRequestSchema,
  ListMyWorkItemsSchema,
  ListWorkItemsForArtifactSchema,
  ListWorkItemsSchema,
  ManageWorkItemLinkSchema,
  UpdateWorkItemCommentSchema,
  UpdateWorkItemSchema,
  UpdateWorkItemsBatchSchema,
} from './schemas.ts';
import {
  AddWorkItemCommentOutputSchema,
  GetSavedQueryOutputSchema,
  GetWorkItemAttachmentOutputSchema,
  GetWorkItemCommentsOutputSchema,
  GetWorkItemOutputSchema,
  GetWorkItemRevisionsOutputSchema,
  GetWorkItemTypeOutputSchema,
  GetWorkItemsBatchOutputSchema,
  LinkWorkItemToPullRequestOutputSchema,
  ListMyWorkItemsOutputSchema,
  ListWorkItemsForArtifactOutputSchema,
  ListWorkItemsOutputSchema,
  UpdateWorkItemCommentOutputSchema,
  UpdateWorkItemsBatchOutputSchema,
  WorkItemOutputSchema,
} from './output-schemas.ts';

const loadListWorkItems = createLazyLoader(
  './features/work-items/list-work-items/feature.js',
  () => import('./list-work-items/feature.ts'),
);
const loadListMyWorkItems = createLazyLoader(
  './features/work-items/list-my-work-items/feature.js',
  () => import('./list-my-work-items/feature.ts'),
);
const loadGetWorkItem = createLazyLoader(
  './features/work-items/get-work-item/feature.js',
  () => import('./get-work-item/feature.ts'),
);
const loadGetWorkItemType = createLazyLoader(
  './features/work-items/get-work-item-type/feature.js',
  () => import('./get-work-item-type/feature.ts'),
);
const loadCreateWorkItem = createLazyLoader(
  './features/work-items/create-work-item/feature.js',
  () => import('./create-work-item/feature.ts'),
);
const loadUpdateWorkItem = createLazyLoader(
  './features/work-items/update-work-item/feature.js',
  () => import('./update-work-item/feature.ts'),
);
const loadManageWorkItemLink = createLazyLoader(
  './features/work-items/manage-work-item-link/feature.js',
  () => import('./manage-work-item-link/feature.ts'),
);
const loadGetWorkItemComments = createLazyLoader(
  './features/work-items/get-work-item-comments/feature.js',
  () => import('./get-work-item-comments/feature.ts'),
);
const loadAddWorkItemComment = createLazyLoader(
  './features/work-items/add-work-item-comment/feature.js',
  () => import('./add-work-item-comment/feature.ts'),
);
const loadGetWorkItemRevisions = createLazyLoader(
  './features/work-items/get-work-item-revisions/feature.js',
  () => import('./get-work-item-revisions/feature.ts'),
);
const loadCreateWorkItemAttachment = createLazyLoader(
  './features/work-items/create-work-item-attachment/feature.js',
  () => import('./create-work-item-attachment/feature.ts'),
);
const loadGetWorkItemAttachment = createLazyLoader(
  './features/work-items/get-work-item-attachment/feature.js',
  () => import('./get-work-item-attachment/feature.ts'),
);
const loadDeleteWorkItemAttachment = createLazyLoader(
  './features/work-items/delete-work-item-attachment/feature.js',
  () => import('./delete-work-item-attachment/feature.ts'),
);
const loadGetWorkItemsBatch = createLazyLoader(
  './features/work-items/get-work-items-batch/feature.js',
  () => import('./get-work-items-batch/feature.ts'),
);
const loadListWorkItemsForArtifact = createLazyLoader(
  './features/work-items/list-work-items-for-artifact/feature.js',
  () => import('./list-work-items-for-artifact/feature.ts'),
);
const loadGetSavedQuery = createLazyLoader(
  './features/work-items/get-saved-query/feature.js',
  () => import('./get-saved-query/feature.ts'),
);
const loadUpdateWorkItemsBatch = createLazyLoader(
  './features/work-items/update-work-items-batch/feature.js',
  () => import('./update-work-items-batch/feature.ts'),
);
const loadUpdateWorkItemComment = createLazyLoader(
  './features/work-items/update-work-item-comment/feature.js',
  () => import('./update-work-item-comment/feature.ts'),
);
const loadLinkWorkItemToPullRequest = createLazyLoader(
  './features/work-items/link-work-item-to-pr/feature.js',
  () => import('./link-work-item-to-pr/feature.ts'),
);

export const workItemsFeature: FeatureModule = {
  toolset: 'work-items',
  tools: [
    defineTool({
      name: 'list_work_items',
      description:
        'List work items in a project using WIQL or a saved query (use search_work_items for full-text search across projects)',
      schema: ListWorkItemsSchema,
      outputSchema: ListWorkItemsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listWorkItems }, connection] = await Promise.all([
          loadListWorkItems(),
          ctx.getWebApi(args.organizationId),
        ]);
        const items = await listWorkItems(
          connection,
          {
            projectId: ctx.resolveProjectId(args.projectId),
            teamId: args.teamId,
            queryId: args.queryId,
            wiql: args.wiql,
            top: args.top,
            skip: args.skip,
            fields: args.fields,
          },
          ctx.signal || ctx.reportProgress
            ? { signal: ctx.signal, reportProgress: ctx.reportProgress }
            : undefined,
        );
        return jsonToolResult({ items, count: items.length }, items);
      },
    }),
    defineTool({
      name: 'list_my_work_items',
      description:
        'List work items assigned to, created by, or recently accessed by the authenticated caller. Returns totalCount when the full result fits within the query window (and always in recent_activity mode) and omits totalCount when hasMore is true for WIQL modes.',
      schema: ListMyWorkItemsSchema,
      outputSchema: ListMyWorkItemsOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ listMyWorkItems }, connection] = await Promise.all([
          loadListMyWorkItems(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await listMyWorkItems(
          connection,
          {
            mode: args.mode,
            projectId: ctx.resolveOptionalProjectId(args.projectId),
            states: args.states,
            workItemTypes: args.workItemTypes,
            excludeClosed: args.excludeClosed,
            activityTypes: args.activityTypes,
            top: args.top,
            skip: args.skip,
          },
          ctx.signal || ctx.reportProgress
            ? { signal: ctx.signal, reportProgress: ctx.reportProgress }
            : undefined,
        );
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'get_work_item',
      description: 'Get details of a specific work item',
      schema: GetWorkItemSchema,
      outputSchema: GetWorkItemOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getWorkItem }, connection] = await Promise.all([
          loadGetWorkItem(),
          ctx.getWebApi(),
        ]);
        return await getWorkItem(connection, args.workItemId, args.expand, {
          fields: args.fields,
          includeHiddenFields: args.includeHiddenFields,
          sessionCache: ctx.sharedMetadataCache ?? ctx.sessionCache,
          organizationKey:
            ctx.baseUrls.organization ?? ctx.baseUrls.collection ?? 'default',
        });
      },
    }),
    defineTool({
      name: 'get_work_item_type',
      description:
        'Get form layout and field metadata (visible, required, and hidden fields) for a work item type',
      schema: GetWorkItemTypeSchema,
      outputSchema: GetWorkItemTypeOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getWorkItemType }, connection] = await Promise.all([
          loadGetWorkItemType(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await getWorkItemType(connection, {
          projectId: ctx.resolveProjectId(args.projectId),
          workItemType: args.workItemType,
          sessionCache: ctx.sharedMetadataCache ?? ctx.sessionCache,
          organizationKey:
            args.organizationId ??
            ctx.baseUrls.organization ??
            ctx.baseUrls.collection ??
            'default',
        });
      },
    }),
    defineTool({
      name: 'create_work_item',
      description: 'Create a new work item',
      schema: CreateWorkItemSchema,
      outputSchema: WorkItemOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ createWorkItem }, connection] = await Promise.all([
          loadCreateWorkItem(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await createWorkItem(
          connection,
          ctx.resolveProjectId(args.projectId),
          args.workItemType,
          {
            title: args.title,
            description: args.description,
            descriptionFormat: args.descriptionFormat,
            assignedTo: args.assignedTo,
            areaPath: args.areaPath,
            iterationPath: args.iterationPath,
            priority: args.priority,
            parentId: args.parentId,
            tags: args.tags,
            additionalFields: args.additionalFields,
          },
        );
      },
    }),
    defineTool({
      name: 'update_work_item',
      description: 'Update an existing work item',
      schema: UpdateWorkItemSchema,
      outputSchema: WorkItemOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const [{ updateWorkItem }, connection] = await Promise.all([
          loadUpdateWorkItem(),
          ctx.getWebApi(),
        ]);
        return await updateWorkItem(connection, args.workItemId, {
          title: args.title,
          description: args.description,
          descriptionFormat: args.descriptionFormat,
          assignedTo: args.assignedTo,
          areaPath: args.areaPath,
          iterationPath: args.iterationPath,
          priority: args.priority,
          state: args.state,
          tags: args.tags,
          tagsToAdd: args.tagsToAdd,
          tagsToRemove: args.tagsToRemove,
          additionalFields: args.additionalFields,
        });
      },
    }),
    defineTool({
      name: 'manage_work_item_link',
      description:
        'Add, remove, or update relationship links between work items',
      schema: ManageWorkItemLinkSchema,
      outputSchema: WorkItemOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const [{ manageWorkItemLink }, connection] = await Promise.all([
          loadManageWorkItemLink(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await manageWorkItemLink(
          connection,
          ctx.resolveProjectId(args.projectId),
          {
            sourceWorkItemId: args.sourceWorkItemId,
            targetWorkItemId: args.targetWorkItemId,
            operation: args.operation,
            relationType: args.relationType,
            newRelationType: args.newRelationType,
            comment: args.comment,
          },
        );
      },
    }),
    defineTool({
      name: 'get_work_item_comments',
      description:
        'Get comments and discussion history for a specific work item',
      schema: GetWorkItemCommentsSchema,
      outputSchema: GetWorkItemCommentsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getWorkItemComments }, connection] = await Promise.all([
          loadGetWorkItemComments(),
          ctx.getWebApi(),
        ]);
        return await getWorkItemComments(connection, {
          workItemId: args.workItemId,
          projectId: ctx.resolveOptionalProjectId(args.projectId),
          top: args.top,
          continuationToken: args.continuationToken,
          includeDeleted: args.includeDeleted,
          expand: args.expand,
          order: args.order,
        });
      },
    }),
    defineTool({
      name: 'add_work_item_comment',
      description:
        'Add a comment to a specific work item. Supports Markdown or HTML formatting on Azure DevOps Services and gracefully falls back on older Azure DevOps Server instances.',
      schema: AddWorkItemCommentSchema,
      outputSchema: AddWorkItemCommentOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ addWorkItemComment }, connection] = await Promise.all([
          loadAddWorkItemComment(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await addWorkItemComment(connection, {
          workItemId: args.workItemId,
          text: args.text,
          projectId: ctx.resolveOptionalProjectId(args.projectId),
          format: args.format,
        });
      },
    }),
    defineTool({
      name: 'get_work_item_revisions',
      description:
        'Get revision history for a work item, or fetch a single specific revision by revisionNumber',
      schema: GetWorkItemRevisionsSchema,
      outputSchema: GetWorkItemRevisionsOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getWorkItemRevisions }, connection] = await Promise.all([
          loadGetWorkItemRevisions(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await getWorkItemRevisions(connection, {
          workItemId: args.workItemId,
          projectId: ctx.resolveOptionalProjectId(args.projectId),
          revisionNumber: args.revisionNumber,
          top: args.top,
          skip: args.skip,
          expand: args.expand,
        });
        if (Array.isArray(result)) {
          return jsonToolResult(
            { revisions: result, count: result.length },
            result,
          );
        }
        return jsonToolResult(
          { revision: result, revisions: [result], count: 1 },
          result,
        );
      },
    }),
    defineTool({
      name: 'create_work_item_attachment',
      description:
        'Upload a file and attach it to a work item. The file is read from the local filesystem, uploaded to Azure DevOps, and linked to the specified work item.',
      schema: CreateWorkItemAttachmentSchema,
      outputSchema: WorkItemOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ createWorkItemAttachment }, connection] = await Promise.all([
          loadCreateWorkItemAttachment(),
          ctx.getWebApi(),
        ]);
        return await createWorkItemAttachment(connection, args.workItemId, {
          filePath: args.filePath,
          fileName: args.fileName,
          comment: args.comment,
        });
      },
    }),
    defineTool({
      name: 'get_work_item_attachment',
      description:
        'Download an attachment from Azure DevOps and save it to the local filesystem. The attachment ID can be obtained from the work item relations.',
      schema: GetWorkItemAttachmentSchema,
      outputSchema: GetWorkItemAttachmentOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const [{ getWorkItemAttachment }, connection] = await Promise.all([
          loadGetWorkItemAttachment(),
          ctx.getWebApi(),
        ]);
        return await getWorkItemAttachment(connection, {
          attachmentId: args.attachmentId,
          outputPath: args.outputPath,
        });
      },
    }),
    defineTool({
      name: 'delete_work_item_attachment',
      description:
        'Delete an attachment from a work item. The attachment ID can be obtained from the work item relations.',
      schema: DeleteWorkItemAttachmentSchema,
      outputSchema: WorkItemOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const [{ deleteWorkItemAttachment }, connection] = await Promise.all([
          loadDeleteWorkItemAttachment(),
          ctx.getWebApi(),
        ]);
        return await deleteWorkItemAttachment(connection, {
          workItemId: args.workItemId,
          attachmentId: args.attachmentId,
        });
      },
    }),
    defineTool({
      name: 'get_work_items_batch',
      description:
        'Fetch up to 200 work items by ID in one request, preserving the requested order and reporting IDs that were not found (missingIds). Supports fields, expand, asOf, and errorPolicy.',
      schema: GetWorkItemsBatchSchema,
      outputSchema: GetWorkItemsBatchOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ getWorkItemsBatch }, connection] = await Promise.all([
          loadGetWorkItemsBatch(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await getWorkItemsBatch(connection, {
          ids: args.ids,
          projectId: ctx.resolveOptionalProjectId(args.projectId),
          fields: args.fields,
          asOf: args.asOf,
          expand: args.expand,
          errorPolicy: args.errorPolicy,
        });
        return jsonToolResult({ ...result }, result.items);
      },
    }),
    defineTool({
      name: 'list_work_items_for_artifact',
      description:
        'Find work items linked to Git artifacts (pull request, commit, branch) or raw vstfs:/// artifact URIs, optionally returning work item details',
      schema: ListWorkItemsForArtifactSchema,
      outputSchema: ListWorkItemsForArtifactOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ listWorkItemsForArtifact }, connection] = await Promise.all([
          loadListWorkItemsForArtifact(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await listWorkItemsForArtifact(
          connection,
          {
            artifactUris: args.artifactUris,
            gitArtifacts: args.gitArtifacts,
            projectId: ctx.resolveOptionalProjectId(args.projectId),
            includeWorkItemDetails: args.includeWorkItemDetails,
            fields: args.fields,
          },
          { signal: ctx.signal },
        );
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'get_saved_query',
      description:
        'Get a saved work item query or folder by ID or path, list root query folders when query is omitted, and optionally execute the query to return matching work items',
      schema: GetSavedQuerySchema,
      outputSchema: GetSavedQueryOutputSchema,
      readOnly: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ getSavedQuery }, connection] = await Promise.all([
          loadGetSavedQuery(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await getSavedQuery(
          connection,
          {
            projectId: ctx.resolveProjectId(args.projectId),
            query: args.query,
            expand: args.expand,
            depth: args.depth,
            execute: args.execute,
            top: args.top,
          },
          ctx.signal || ctx.reportProgress
            ? { signal: ctx.signal, reportProgress: ctx.reportProgress }
            : undefined,
        );
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'update_work_items_batch',
      description:
        'Update up to 50 work items in one call with bounded concurrency and per-item success or failure results. Supports the same fields and tag operations as update_work_item.',
      schema: UpdateWorkItemsBatchSchema,
      outputSchema: UpdateWorkItemsBatchOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ updateWorkItemsBatch }, connection] = await Promise.all([
          loadUpdateWorkItemsBatch(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await updateWorkItemsBatch(
          connection,
          {
            items: args.items,
            continueOnError: args.continueOnError,
            concurrency: args.concurrency,
          },
          ctx.signal || ctx.reportProgress
            ? { signal: ctx.signal, reportProgress: ctx.reportProgress }
            : undefined,
        );
        return jsonToolResult({ ...result });
      },
    }),
    defineTool({
      name: 'update_work_item_comment',
      description:
        'Edit the text of an existing work item comment. Requires Azure DevOps Server 2020 or later. Markdown format requires Azure DevOps Services.',
      schema: UpdateWorkItemCommentSchema,
      outputSchema: UpdateWorkItemCommentOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ updateWorkItemComment }, connection] = await Promise.all([
          loadUpdateWorkItemComment(),
          ctx.getWebApi(args.organizationId),
        ]);
        return await updateWorkItemComment(connection, {
          workItemId: args.workItemId,
          commentId: args.commentId,
          text: args.text,
          projectId: ctx.resolveOptionalProjectId(args.projectId),
          format: args.format,
        });
      },
    }),
    defineTool({
      name: 'link_work_item_to_pr',
      description:
        'Add or remove a link between a work item and a pull request. Repeating the same action is safe (already linked or not linked is reported without error).',
      schema: LinkWorkItemToPullRequestSchema,
      outputSchema: LinkWorkItemToPullRequestOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ linkWorkItemToPullRequest }, connection] = await Promise.all([
          loadLinkWorkItemToPullRequest(),
          ctx.getWebApi(args.organizationId),
        ]);
        const result = await linkWorkItemToPullRequest(connection, {
          workItemId: args.workItemId,
          pullRequestId: args.pullRequestId,
          repositoryId: args.repositoryId,
          projectId: ctx.resolveOptionalProjectId(args.projectId),
          projectGuid: args.projectGuid,
          repositoryGuid: args.repositoryGuid,
          action: args.action,
        });
        return jsonToolResult({ ...result });
      },
    }),
  ],
};
