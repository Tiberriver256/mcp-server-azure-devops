export * from './schemas.ts';
export * from './output-schemas.ts';
export * from './types.ts';
export * from './form-layout.ts';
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
  GetWorkItemTypeSchema,
  ListMyWorkItemsSchema,
  ListWorkItemsSchema,
  ManageWorkItemLinkSchema,
  UpdateWorkItemSchema,
} from './schemas.ts';
import {
  AddWorkItemCommentOutputSchema,
  GetWorkItemAttachmentOutputSchema,
  GetWorkItemCommentsOutputSchema,
  GetWorkItemOutputSchema,
  GetWorkItemRevisionsOutputSchema,
  GetWorkItemTypeOutputSchema,
  ListMyWorkItemsOutputSchema,
  ListWorkItemsOutputSchema,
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
        'List work items assigned to, created by, or recently accessed by the authenticated caller',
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
          sessionCache: ctx.sessionCache,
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
          sessionCache: ctx.sessionCache,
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
  ],
};
