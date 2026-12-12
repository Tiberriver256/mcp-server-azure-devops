import { z } from 'zod';

/**
 * Typed MCP 2025-06-18 `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for all 12 tools in the `work-items` toolset.
 */

export const WorkItemRelationOutputSchema = z.looseObject({
  rel: z.string().optional(),
  url: z.string().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

export const WorkItemOutputSchema = z.looseObject({
  id: z.number().optional(),
  rev: z.number().optional(),
  url: z.string().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
  relations: z.array(WorkItemRelationOutputSchema).nullable().optional(),
  _links: z.record(z.string(), z.unknown()).optional(),
});

export const GetWorkItemOutputSchema = WorkItemOutputSchema.extend({
  hiddenFieldCount: z.number().int().nonnegative(),
  hiddenFieldNames: z.array(z.string()),
});

export const ListWorkItemsOutputSchema = z.object({
  items: z.array(WorkItemOutputSchema),
  count: z.number().int().nonnegative(),
});

export const WorkItemTypeFieldMetadataOutputSchema = z.object({
  referenceName: z.string(),
  name: z.string(),
  alwaysRequired: z.boolean(),
  visibleOnForm: z.boolean(),
  helpText: z.string().optional(),
  defaultValue: z.unknown().optional(),
  allowedValues: z.array(z.string()).optional(),
});

export const GetWorkItemTypeOutputSchema = z.object({
  name: z.string(),
  referenceName: z.string().optional(),
  description: z.string().optional(),
  visibleFields: z.array(z.string()),
  requiredFields: z.array(z.string()),
  hiddenFields: z.array(z.string()),
  fields: z.array(WorkItemTypeFieldMetadataOutputSchema),
});

export const IdentityRefOutputSchema = z.looseObject({
  id: z.string().optional(),
  displayName: z.string().optional(),
  uniqueName: z.string().optional(),
  url: z.string().optional(),
  imageUrl: z.string().optional(),
});

export const WorkItemCommentOutputSchema = z.looseObject({
  id: z.number().optional(),
  workItemId: z.number().optional(),
  version: z.number().optional(),
  text: z.string().optional(),
  renderedText: z.string().optional(),
  format: z.union([z.number(), z.string()]).optional(),
  createdBy: IdentityRefOutputSchema.optional(),
  createdDate: z.string().optional(),
  modifiedBy: IdentityRefOutputSchema.optional(),
  modifiedDate: z.string().optional(),
  isDeleted: z.boolean().optional(),
  url: z.string().optional(),
});

export const GetWorkItemCommentsOutputSchema = z.looseObject({
  totalCount: z.number().optional(),
  count: z.number().optional(),
  comments: z.array(WorkItemCommentOutputSchema).optional(),
  continuationToken: z.string().nullable().optional(),
  nextPage: z.string().nullable().optional(),
  url: z.string().optional(),
});

export const AddWorkItemCommentOutputSchema = z.looseObject({
  id: z.number().optional(),
  workItemId: z.number().optional(),
  version: z.number().optional(),
  text: z.string().optional(),
  renderedText: z.string().optional(),
  format: z.union([z.number(), z.string()]).optional(),
  createdBy: IdentityRefOutputSchema.optional(),
  createdDate: z.string().optional(),
  modifiedBy: IdentityRefOutputSchema.optional(),
  modifiedDate: z.string().optional(),
  isDeleted: z.boolean().optional(),
  url: z.string().optional(),
  fallback: z.boolean().optional(),
  fallbackMethod: z.literal('System.History').optional(),
});

export const GetWorkItemRevisionsOutputSchema = z.object({
  revisions: z.array(WorkItemOutputSchema),
  count: z.number().int().nonnegative(),
  revision: WorkItemOutputSchema.optional(),
});

export const GetWorkItemAttachmentOutputSchema = z.object({
  filePath: z.string(),
  fileName: z.string(),
  size: z.number().int().nonnegative(),
});
