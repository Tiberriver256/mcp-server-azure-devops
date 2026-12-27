export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './types.ts';
export * from './form-layout.ts';
export * from './dynamic-output-schema.ts';
export { listWorkItems } from './list-work-items/feature.ts';
export { listMyWorkItems } from './list-my-work-items/feature.ts';
export { getWorkItem } from './get-work-item/feature.ts';
export { getWorkItemType } from './get-work-item-type/feature.ts';
export { createWorkItem } from './create-work-item/feature.ts';
export { updateWorkItem } from './update-work-item/feature.ts';
export { manageWorkItemLink } from './manage-work-item-link/feature.ts';
export { getWorkItemComments } from './get-work-item-comments/feature.ts';
export { addWorkItemComment } from './add-work-item-comment/feature.ts';
export { getWorkItemRevisions } from './get-work-item-revisions/feature.ts';
export { createWorkItemAttachment } from './create-work-item-attachment/feature.ts';
export { getWorkItemAttachment } from './get-work-item-attachment/feature.ts';
export { deleteWorkItemAttachment } from './delete-work-item-attachment/feature.ts';
export { getWorkItemsBatch } from './get-work-items-batch/feature.ts';
export { listWorkItemsForArtifact } from './list-work-items-for-artifact/feature.ts';
export { getSavedQuery } from './get-saved-query/feature.ts';
export { updateWorkItemsBatch } from './update-work-items-batch/feature.ts';
export { updateWorkItemComment } from './update-work-item-comment/feature.ts';
export { linkWorkItemToPullRequest } from './link-work-item-to-pr/feature.ts';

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
  GetWorkItemAttachmentSchema,
  GetWorkItemCommentsSchema,
  GetWorkItemRevisionsSchema,
  GetWorkItemSchema,
  GetSavedQuerySchema,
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
  GetWorkItemAttachmentOutputSchema,
  GetWorkItemCommentsOutputSchema,
  GetWorkItemOutputSchema,
  GetWorkItemRevisionsOutputSchema,
  GetSavedQueryOutputSchema,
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
import { listWorkItems } from './list-work-items/feature.ts';
import { listMyWorkItems } from './list-my-work-items/feature.ts';
import { getWorkItem } from './get-work-item/feature.ts';
import { getWorkItemType } from './get-work-item-type/feature.ts';
import { createWorkItem } from './create-work-item/feature.ts';
import { updateWorkItem } from './update-work-item/feature.ts';
import { manageWorkItemLink } from './manage-work-item-link/feature.ts';
import { getWorkItemComments } from './get-work-item-comments/feature.ts';
import { addWorkItemComment } from './add-work-item-comment/feature.ts';
import { getWorkItemRevisions } from './get-work-item-revisions/feature.ts';
import { createWorkItemAttachment } from './create-work-item-attachment/feature.ts';
import { getWorkItemAttachment } from './get-work-item-attachment/feature.ts';
import { deleteWorkItemAttachment } from './delete-work-item-attachment/feature.ts';
import { getWorkItemsBatch } from './get-work-items-batch/feature.ts';
import { listWorkItemsForArtifact } from './list-work-items-for-artifact/feature.ts';
import { getSavedQuery } from './get-saved-query/feature.ts';
import { updateWorkItemsBatch } from './update-work-items-batch/feature.ts';
import { updateWorkItemComment } from './update-work-item-comment/feature.ts';
import { linkWorkItemToPullRequest } from './link-work-item-to-pr/feature.ts';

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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi();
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi();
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi();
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi();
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
        const connection = await ctx.getWebApi();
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
        const connection = await ctx.getWebApi();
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
        const result = await listWorkItemsForArtifact(connection, {
          artifactUris: args.artifactUris,
          gitArtifacts: args.gitArtifacts,
          projectId: ctx.resolveOptionalProjectId(args.projectId),
          includeWorkItemDetails: args.includeWorkItemDetails,
          fields: args.fields,
        });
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
        const connection = await ctx.getWebApi(args.organizationId);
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
