import { z } from 'zod';

/**
 * Typed MCP 2025-06-18 `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for all 19 tools in the `work-items` toolset.
 */

export const WorkItemRelationOutputSchema = z.looseObject({
  rel: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const WorkItemOutputSchema = z.looseObject({
  id: z.number().nullable().optional(),
  rev: z.number().nullable().optional(),
  url: z.string().nullable().optional(),
  fields: z.record(z.string(), z.unknown()).nullable().optional(),
  relations: z.array(WorkItemRelationOutputSchema).nullable().optional(),
  _links: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const GetWorkItemOutputSchema = WorkItemOutputSchema.extend({
  hiddenFieldCount: z.number().int().nonnegative(),
  hiddenFieldNames: z.array(z.string()),
});

export const ListWorkItemsOutputSchema = z.object({
  items: z.array(WorkItemOutputSchema),
  count: z.number().int().nonnegative(),
});

export const MyWorkItemSummaryOutputSchema = z.object({
  id: z.number().int(),
  title: z.string().optional(),
  state: z.string().optional(),
  workItemType: z.string().optional(),
  project: z.string().optional(),
  assignedTo: z.string().optional(),
  createdBy: z.string().optional(),
  changedDate: z.string().optional(),
  activityDate: z.string().optional(),
  activityType: z
    .enum(['visited', 'edited', 'deleted', 'restored', 'unknown'])
    .optional(),
  areaPath: z.string().optional(),
  iterationPath: z.string().optional(),
  priority: z.number().optional(),
  url: z.string().optional(),
});

export const ListMyWorkItemsOutputSchema = z.object({
  mode: z.enum(['assigned', 'created', 'recent_activity']),
  projectId: z.string().optional(),
  count: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative().optional(),
  hasMore: z.boolean(),
  items: z.array(MyWorkItemSummaryOutputSchema),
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
  id: z.string().nullable().optional(),
  displayName: z.string().nullable().optional(),
  uniqueName: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  imageUrl: z.string().nullable().optional(),
});

export const WorkItemCommentOutputSchema = z.looseObject({
  id: z.number().nullable().optional(),
  workItemId: z.number().nullable().optional(),
  version: z.number().nullable().optional(),
  text: z.string().nullable().optional(),
  renderedText: z.string().nullable().optional(),
  format: z.union([z.number(), z.string()]).nullable().optional(),
  createdBy: IdentityRefOutputSchema.nullable().optional(),
  createdDate: z.string().nullable().optional(),
  modifiedBy: IdentityRefOutputSchema.nullable().optional(),
  modifiedDate: z.string().nullable().optional(),
  isDeleted: z.boolean().nullable().optional(),
  url: z.string().nullable().optional(),
});

export const GetWorkItemCommentsOutputSchema = z.looseObject({
  totalCount: z.number().nullable().optional(),
  count: z.number().nullable().optional(),
  comments: z.array(WorkItemCommentOutputSchema).nullable().optional(),
  continuationToken: z.string().nullable().optional(),
  nextPage: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
});

export const AddWorkItemCommentOutputSchema = z.looseObject({
  id: z.number().nullable().optional(),
  workItemId: z.number().nullable().optional(),
  version: z.number().nullable().optional(),
  text: z.string().nullable().optional(),
  renderedText: z.string().nullable().optional(),
  format: z.union([z.number(), z.string()]).nullable().optional(),
  createdBy: IdentityRefOutputSchema.nullable().optional(),
  createdDate: z.string().nullable().optional(),
  modifiedBy: IdentityRefOutputSchema.nullable().optional(),
  modifiedDate: z.string().nullable().optional(),
  isDeleted: z.boolean().nullable().optional(),
  url: z.string().nullable().optional(),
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

export const GetWorkItemsBatchOutputSchema = z.object({
  items: z.array(WorkItemOutputSchema),
  count: z.number().int().nonnegative(),
  requestedCount: z.number().int().positive(),
  missingIds: z.array(z.number().int().positive()),
});

export const ArtifactWorkItemsOutputSchema = z.object({
  artifactUri: z.string(),
  workItemIds: z.array(z.number().int().positive()),
  count: z.number().int().nonnegative(),
});

export const ListWorkItemsForArtifactOutputSchema = z.object({
  artifacts: z.array(ArtifactWorkItemsOutputSchema),
  workItemIds: z.array(z.number().int().positive()),
  count: z.number().int().nonnegative(),
  items: z.array(WorkItemOutputSchema).optional(),
});

export const SavedQueryItemOutputSchema = z.looseObject({
  id: z.string().optional(),
  name: z.string().optional(),
  path: z.string().optional(),
  isFolder: z.boolean(),
  isPublic: z.boolean().optional(),
  isInvalidSyntax: z.boolean().optional(),
  hasChildren: z.boolean().optional(),
  queryType: z.string().optional(),
  wiql: z.string().optional(),
  columns: z.array(z.string()).optional(),
  sortColumns: z
    .array(z.object({ field: z.string(), descending: z.boolean() }))
    .optional(),
  createdDate: z.string().optional(),
  lastModifiedDate: z.string().optional(),
  children: z.array(z.record(z.string(), z.unknown())).optional(),
});

export const SavedQueryExecutionOutputSchema = z.object({
  source: z.enum(['wiql', 'queryId']),
  top: z.number().int().positive(),
  count: z.number().int().nonnegative(),
  items: z.array(WorkItemOutputSchema),
});

export const GetSavedQueryOutputSchema = z.object({
  mode: z.enum(['query', 'root-folders']),
  count: z.number().int().nonnegative(),
  query: SavedQueryItemOutputSchema.optional(),
  queries: z.array(SavedQueryItemOutputSchema).optional(),
  execution: SavedQueryExecutionOutputSchema.optional(),
});

export const BatchUpdateItemResultOutputSchema = z.object({
  workItemId: z.number().int().positive(),
  status: z.enum(['succeeded', 'failed', 'skipped']),
  workItem: WorkItemOutputSchema.optional(),
  error: z.string().optional(),
  reason: z.string().optional(),
});

export const UpdateWorkItemsBatchOutputSchema = z.object({
  total: z.number().int().nonnegative(),
  succeededCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  results: z.array(BatchUpdateItemResultOutputSchema),
});

export const UpdateWorkItemCommentOutputSchema = WorkItemCommentOutputSchema;

export const LinkWorkItemToPullRequestOutputSchema = z.object({
  workItemId: z.number().int().positive(),
  action: z.enum(['add', 'remove']),
  artifactUri: z.string(),
  changed: z.boolean(),
  outcome: z.enum(['linked', 'already-linked', 'unlinked', 'not-linked']),
  workItem: WorkItemOutputSchema.optional(),
});
