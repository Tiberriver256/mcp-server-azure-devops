import { z } from 'zod';
import { gitBranchNameSchema } from '../../shared/schemas/ado-primitives.ts';

const projectIdDescription =
  'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)';
const organizationIdDescription =
  'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)';

/**
 * Schema for getting a work item
 */
export const GetWorkItemSchema = z.object({
  workItemId: z.number().describe('The ID of the work item'),
  expand: z
    .enum(['none', 'relations', 'fields', 'links', 'all'])
    .optional()
    .describe(
      'The level of detail to include in the response: "none", "relations", "fields", "links", or "all". Defaults to "all" if not specified.',
    ),
  fields: z
    .array(z.string())
    .optional()
    .describe(
      'Optional list of field reference names to include explicitly, including hidden or internal fields.',
    ),
  includeHiddenFields: z
    .boolean()
    .optional()
    .describe(
      'Include all hidden and internal fields (such as WEF_* and System.Watermark) instead of projecting to form-visible fields. Defaults to false.',
    ),
});

/**
 * Schema for getting work item type metadata and form layout
 */
export const GetWorkItemTypeSchema = z.object({
  workItemType: z
    .string()
    .trim()
    .min(1, 'workItemType must not be empty')
    .describe(
      'The name of the work item type (for example, "Task", "Bug", or "User Story")',
    ),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
});

/**
 * Schema for listing work items
 */
export const ListWorkItemsSchema = z.object({
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  teamId: z.string().optional().describe('The ID of the team'),
  queryId: z.string().optional().describe('GUID of a saved work item query'),
  wiql: z.string().optional().describe('Work Item Query Language (WIQL) query'),
  top: z.number().optional().describe('Maximum number of work items to return'),
  skip: z.number().optional().describe('Number of work items to skip'),
  fields: z
    .array(z.string())
    .optional()
    .describe(
      'List of additional fields to include in the response beyond the defaults ' +
        '(System.Id, System.Title, System.State, System.AssignedTo). ' +
        'Use full field reference names, such as "Microsoft.VSTS.Scheduling.StoryPoints", ' +
        '"System.IterationPath", or "System.AreaPath".',
    ),
});

/**
 * Schema for listing work items assigned to, created by, or recently touched by the authenticated user
 */
export const ListMyWorkItemsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'Optional project ID or name to scope results (defaults to AZURE_DEVOPS_DEFAULT_PROJECT when configured, or queries across projects when unset)',
    ),
  organizationId: z.string().optional().describe(organizationIdDescription),
  mode: z
    .enum(['assigned', 'created', 'recent_activity'])
    .optional()
    .default('assigned')
    .describe(
      'Query mode: "assigned" (assigned to @Me, default), "created" (created by @Me), or "recent_activity" (recent account activity)',
    ),
  states: z
    .array(z.string().trim().min(1))
    .optional()
    .describe(
      'Optional list of work item states to include (for example, ["Active", "New"])',
    ),
  workItemTypes: z
    .array(z.string().trim().min(1))
    .optional()
    .describe(
      'Optional list of work item types to include (for example, ["Bug", "User Story"])',
    ),
  excludeClosed: z
    .boolean()
    .optional()
    .describe(
      'Exclude Closed, Done, and Removed states when states is omitted (defaults to true for assigned and created modes, false for recent_activity)',
    ),
  activityTypes: z
    .array(z.enum(['visited', 'edited', 'deleted', 'restored']))
    .optional()
    .describe(
      'Optional activity types to filter by in "recent_activity" mode: "visited", "edited", "deleted", or "restored"',
    ),
  top: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .default(50)
    .describe('Maximum number of work items to return (1-200, default: 50)'),
  skip: z
    .number()
    .int()
    .min(0)
    .optional()
    .default(0)
    .describe('Number of work items to skip for pagination (default: 0)'),
});

/**
 * Schema for creating a work item
 */
export const CreateWorkItemSchema = z.object({
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  workItemType: z
    .string()
    .describe(
      'The type of work item to create (for example, "Task", "Bug", or "User Story")',
    ),
  title: z.string().describe('The title of the work item'),
  description: z
    .string()
    .optional()
    .describe(
      'Work item description. Defaults to HTML format. Set descriptionFormat to "markdown" to store and render as Markdown. Other multi-line text fields (such as System.History and AcceptanceCriteria) use HTML format by default. Do not use CDATA tags.',
    ),
  descriptionFormat: z
    .enum(['html', 'markdown'])
    .optional()
    .describe(
      'Format for the description field: "html" (default) or "markdown". Setting "markdown" instructs Azure DevOps to store and render System.Description as Markdown (cannot be reverted back to HTML once saved).',
    ),
  assignedTo: z
    .string()
    .optional()
    .describe('The email or name of the user to assign the work item to'),
  areaPath: z.string().optional().describe('The area path for the work item'),
  iterationPath: z
    .string()
    .optional()
    .describe('The iteration path for the work item'),
  priority: z.number().optional().describe('The priority of the work item'),
  parentId: z
    .number()
    .optional()
    .describe('The ID of the parent work item to create a relationship with'),
  tags: z.array(z.string()).optional().describe('Tags to add to the work item'),
  additionalFields: z
    .record(z.string(), z.any())
    .optional()
    .describe(
      'Additional Azure DevOps fields to set by reference name (fields not exposed as named parameters). Example for Bug severity: { "Microsoft.VSTS.Common.Severity": "1 - Critical" } (accepted values: "1 - Critical", "2 - High", "3 - Medium", "4 - Low"). Multi-line text fields (such as System.History and AcceptanceCriteria) must use HTML format. Do not use CDATA tags.',
    ),
});

/**
 * Schema for updating a work item
 */
export const UpdateWorkItemSchema = z.object({
  workItemId: z.number().describe('The ID of the work item to update'),
  title: z.string().optional().describe('The updated title of the work item'),
  description: z
    .string()
    .optional()
    .describe(
      'Updated work item description. When descriptionFormat is omitted or "html", the field preserves its existing format (HTML or Markdown). Set descriptionFormat to "markdown" to store or switch System.Description to Markdown. Other multi-line text fields (such as System.History and AcceptanceCriteria) use HTML format by default. Do not use CDATA tags.',
    ),
  descriptionFormat: z
    .enum(['html', 'markdown'])
    .optional()
    .describe(
      'Format for the description field: omit or pass "html" to preserve the field\'s existing format (cannot revert a Markdown field back to HTML), or pass "markdown" to store/switch System.Description as Markdown (irreversible once saved).',
    ),
  assignedTo: z
    .string()
    .optional()
    .describe('The email or name of the user to assign the work item to'),
  areaPath: z
    .string()
    .optional()
    .describe('The updated area path for the work item'),
  iterationPath: z
    .string()
    .optional()
    .describe('The updated iteration path for the work item'),
  priority: z
    .number()
    .optional()
    .describe('The updated priority of the work item'),
  state: z.string().optional().describe('The updated state of the work item'),
  tags: z
    .array(z.string())
    .optional()
    .describe('Overwrite/set the complete set of tags'),
  tagsToAdd: z
    .array(z.string())
    .optional()
    .describe('List of tags to append to the work item'),
  tagsToRemove: z
    .array(z.string())
    .optional()
    .describe('List of tags to remove from the work item'),
  additionalFields: z
    .record(z.string(), z.any())
    .optional()
    .describe(
      'Additional Azure DevOps fields to update by reference name (fields not exposed as named parameters). Example for Bug severity: { "Microsoft.VSTS.Common.Severity": "1 - Critical" } (accepted values: "1 - Critical", "2 - High", "3 - Medium", "4 - Low"). Multi-line text fields (such as System.History and AcceptanceCriteria) must use HTML format. Do not use CDATA tags.',
    ),
});

/**
 * Schema for managing work item links
 */
export const ManageWorkItemLinkSchema = z.object({
  sourceWorkItemId: z.number().describe('The ID of the source work item'),
  targetWorkItemId: z.number().describe('The ID of the target work item'),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  operation: z
    .enum(['add', 'remove', 'update'])
    .describe(
      'The operation to perform on the link: "add", "remove", or "update"',
    ),
  relationType: z
    .string()
    .describe(
      'The reference name of the relation type (for example, "System.LinkTypes.Hierarchy-Forward")',
    ),
  newRelationType: z
    .string()
    .optional()
    .describe('The new relation type to use when updating a link'),
  comment: z
    .string()
    .optional()
    .describe('Optional comment explaining the link'),
});

/**
 * Schema for getting work item comments
 */
export const GetWorkItemCommentsSchema = z.object({
  workItemId: z.number().describe('The ID of the work item'),
  projectId: z.string().optional().describe('The ID or name of the project'),
  top: z.number().optional().describe('Maximum number of comments to return'),
  continuationToken: z
    .string()
    .optional()
    .describe('Continuation token to retrieve the next page of comments'),
  includeDeleted: z.boolean().optional().describe('Include deleted comments'),
  expand: z
    .enum(['none', 'reactions', 'renderedText', 'all'])
    .optional()
    .default('all')
    .describe(
      'The level of detail to include in the comments response: "none", "reactions", "renderedText", or "all" (Default: "all")',
    ),
  order: z
    .enum(['asc', 'desc'])
    .optional()
    .default('asc')
    .describe(
      'The order in which to sort the comments: "asc" or "desc" (Default: "asc")',
    ),
});

/**
 * Schema for adding a comment to a work item
 */
export const AddWorkItemCommentSchema = z.object({
  workItemId: z
    .number()
    .int()
    .positive()
    .describe('The ID of the work item to add a comment to'),
  text: z
    .string()
    .trim()
    .min(1, 'Comment text must not be empty')
    .describe(
      'The comment text to post (must not be empty or whitespace-only)',
    ),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  format: z
    .enum(['markdown', 'html'])
    .optional()
    .describe(
      'Comment text format: "markdown" or "html". Transmitted as a query parameter when supported by the server (Azure DevOps Services / API version >= 7.1-preview.4) and omitted automatically on older servers that only support HTML comments.',
    ),
});

/**
 * Schema for getting work item revision history or a single revision
 */
export const GetWorkItemRevisionsSchema = z.object({
  workItemId: z
    .number()
    .int()
    .positive()
    .describe('The ID of the work item to retrieve revisions for'),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  revisionNumber: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Specific revision number to fetch. When provided, returns only that single revision.',
    ),
  top: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .default(50)
    .describe(
      'Maximum number of revisions to return (1-200, default: 50). Ignored when revisionNumber is provided.',
    ),
  skip: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Number of revisions to skip (non-negative integer). Ignored when revisionNumber is provided.',
    ),
  expand: z
    .enum(['none', 'relations', 'fields', 'links', 'all'])
    .optional()
    .default('none')
    .describe(
      'The level of detail to include in the revision response: "none", "relations", "fields", "links", or "all" (default: "none")',
    ),
});

/**
 * Schema for fetching up to 200 work items in one request
 */
export const GetWorkItemsBatchSchema = z.object({
  ids: z
    .array(z.number().int().positive())
    .min(1)
    .max(200)
    .describe(
      'Work item IDs to fetch (1-200). Duplicates are removed and results keep the requested order.',
    ),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  fields: z
    .array(z.string().trim().min(1))
    .optional()
    .describe(
      'Field reference names to return (for example "System.Title"). Cannot be combined with expand other than "none".',
    ),
  asOf: z
    .string()
    .optional()
    .describe(
      'ISO 8601 date or date-time (UTC when no offset is given) to read work item state as of a point in time',
    ),
  expand: z
    .enum(['none', 'relations', 'fields', 'links', 'all'])
    .optional()
    .describe(
      'Level of detail: "none", "relations", "fields", "links", or "all". Cannot be combined with fields.',
    ),
  errorPolicy: z
    .enum(['omit', 'fail'])
    .optional()
    .default('omit')
    .describe(
      'Missing or inaccessible work items: "omit" (default) skips them and lists them in missingIds, "fail" rejects the whole request.',
    ),
});

const gitArtifactRepositoryDescription =
  'Repository ID (GUID) or name that owns the artifact';

/**
 * Schema for finding work items linked to Git or other vstfs artifacts
 */
export const ListWorkItemsForArtifactSchema = z.object({
  artifactUris: z
    .array(z.string().trim().min(1))
    .optional()
    .describe(
      'Raw artifact URIs such as "vstfs:///Git/PullRequestId/{projectGuid}%2F{repoGuid}%2F{pullRequestId}"',
    ),
  gitArtifacts: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('pullRequest'),
          repositoryId: z.string().describe(gitArtifactRepositoryDescription),
          pullRequestId: z.number().int().positive(),
        }),
        z.object({
          kind: z.literal('commit'),
          repositoryId: z.string().describe(gitArtifactRepositoryDescription),
          commitId: z
            .string()
            .describe('Full 40-character (SHA-1) commit hash'),
        }),
        z.object({
          kind: z.literal('branch'),
          repositoryId: z.string().describe(gitArtifactRepositoryDescription),
          branchName: gitBranchNameSchema().describe(
            'Branch name, with or without the refs/heads/ prefix',
          ),
        }),
      ]),
    )
    .optional()
    .describe(
      'Structured Git artifacts. Project and repository GUIDs are resolved automatically and converted to canonical vstfs:/// URIs.',
    ),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  includeWorkItemDetails: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'Fetch work item details (in batches of 200) for the linked IDs. Defaults to false.',
    ),
  fields: z
    .array(z.string().trim().min(1))
    .optional()
    .describe(
      'Field reference names to return when includeWorkItemDetails is true (defaults to System.Id, System.Title, System.State, System.AssignedTo)',
    ),
});

/**
 * Schema for reading a saved query, listing root query folders, or running a saved query
 */
export const GetSavedQuerySchema = z.object({
  query: z
    .string()
    .optional()
    .describe(
      'Saved query ID (GUID) or path (for example "Shared Queries/Active Bugs"). Omit to list root query folders.',
    ),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  expand: z
    .enum(['none', 'wiql', 'clauses', 'all', 'minimal'])
    .optional()
    .default('wiql')
    .describe(
      'Detail level: "none", "wiql" (default), "clauses", "all", or "minimal"',
    ),
  depth: z
    .number()
    .int()
    .min(0)
    .max(2)
    .optional()
    .default(1)
    .describe('Levels of child queries to include (0-2, default: 1)'),
  execute: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      'Run the saved query and return matching work items. Requires query. Defaults to false.',
    ),
  top: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .default(50)
    .describe(
      'Maximum work items to return when execute is true (1-200, default: 50)',
    ),
});

/**
 * Schema for updating up to 50 work items in one call
 */
export const UpdateWorkItemsBatchSchema = z.object({
  items: z
    .array(
      UpdateWorkItemSchema.extend({
        workItemId: z
          .number()
          .int()
          .positive()
          .describe('The ID of the work item to update'),
      }),
    )
    .min(1)
    .max(50)
    .describe(
      'Updates to apply (1-50). Each entry needs a unique workItemId and at least one field to change.',
    ),
  organizationId: z.string().optional().describe(organizationIdDescription),
  continueOnError: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      'Keep updating remaining items after a failure (default: true). When false, items not yet started are skipped after the first failure.',
    ),
  concurrency: z
    .number()
    .int()
    .min(1)
    .max(5)
    .optional()
    .default(5)
    .describe('Maximum parallel updates (1-5, default: 5)'),
});

/**
 * Schema for editing an existing work item comment
 */
export const UpdateWorkItemCommentSchema = z.object({
  workItemId: z
    .number()
    .int()
    .positive()
    .describe('The ID of the work item that owns the comment'),
  commentId: z
    .number()
    .int()
    .positive()
    .describe('The ID of the comment to edit'),
  text: z
    .string()
    .trim()
    .min(1, 'Comment text must not be empty')
    .describe('The new comment text (replaces the existing text)'),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  format: z
    .enum(['markdown', 'html'])
    .optional()
    .describe(
      'Comment text format: "markdown" (requires Azure DevOps Services, api-version >= 7.1-preview.4) or "html". Omit to keep the server default.',
    ),
});

/**
 * Schema for adding or removing a pull request link on a work item
 */
export const LinkWorkItemToPullRequestSchema = z.object({
  workItemId: z
    .number()
    .int()
    .positive()
    .describe('The ID of the work item to link or unlink'),
  pullRequestId: z
    .number()
    .int()
    .positive()
    .describe('The ID of the pull request'),
  repositoryId: z
    .string()
    .optional()
    .describe(
      'Repository ID (GUID) or name of the pull request repository. Required unless projectGuid and repositoryGuid are both provided.',
    ),
  projectId: z.string().optional().describe(projectIdDescription),
  organizationId: z.string().optional().describe(organizationIdDescription),
  projectGuid: z
    .string()
    .optional()
    .describe(
      'Pre-resolved project GUID. Provide together with repositoryGuid to skip the repository lookup.',
    ),
  repositoryGuid: z
    .string()
    .optional()
    .describe(
      'Pre-resolved repository GUID. Provide together with projectGuid to skip the repository lookup.',
    ),
  action: z
    .enum(['add', 'remove'])
    .optional()
    .default('add')
    .describe('"add" (default) links the pull request, "remove" unlinks it'),
});

export {
  CreateWorkItemAttachmentSchema,
  GetWorkItemAttachmentSchema,
  DeleteWorkItemAttachmentSchema,
} from './attachment-schemas.ts';
