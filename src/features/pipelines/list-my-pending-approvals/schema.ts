import { z } from 'zod';

export const ListMyPendingApprovalsSchema = z.object({
  projectId: z
    .string()
    .optional()
    .describe(
      'The ID or name of the project (defaults to AZURE_DEVOPS_DEFAULT_PROJECT)',
    ),
  organizationId: z
    .string()
    .optional()
    .describe(
      'Organization (Azure DevOps Services) or collection (Azure DevOps Server) override (defaults to configured organization or collection)',
    ),
  state: z
    .enum([
      'pending',
      'approved',
      'rejected',
      'skipped',
      'canceled',
      'timedOut',
      'all',
    ])
    .optional()
    .default('pending')
    .describe(
      'Filter approvals by state: "pending" (default), "approved", "rejected", "skipped", "canceled", "timedOut", or "all"',
    ),
  top: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(50)
    .describe('Maximum number of approvals to return (1-100, default: 50)'),
});

export const ApprovalIdentitySummaryOutputSchema = z.object({
  id: z.string().optional(),
  displayName: z.string().optional(),
  uniqueName: z.string().optional(),
});

export const ApprovalStepSummaryOutputSchema = z.object({
  assignedApprover: ApprovalIdentitySummaryOutputSchema.optional(),
  actualApprover: ApprovalIdentitySummaryOutputSchema.optional(),
  status: z.string().optional(),
  comment: z.string().optional(),
  initiatedOn: z.string().optional(),
  lastModifiedOn: z.string().optional(),
  order: z.number().int().optional(),
});

export const ApprovalPipelineSummaryOutputSchema = z.object({
  id: z.number().int().optional(),
  name: z.string().optional(),
  ownerId: z.number().int().optional(),
  ownerName: z.string().optional(),
  ownerUrl: z.string().optional(),
});

export const MyApprovalSummaryOutputSchema = z.object({
  id: z.string(),
  status: z.string(),
  createdOn: z.string().optional(),
  lastModifiedOn: z.string().optional(),
  minRequiredApprovers: z.number().int().optional(),
  executionOrder: z.string().optional(),
  instructions: z.string().optional(),
  pipeline: ApprovalPipelineSummaryOutputSchema.optional(),
  steps: z.array(ApprovalStepSummaryOutputSchema),
  myStepStatus: z.string().optional(),
  url: z.string().optional(),
});

export const ListMyPendingApprovalsOutputSchema = z.object({
  userId: z.string(),
  userDisplayName: z.string().optional(),
  projectId: z.string(),
  state: z.enum([
    'pending',
    'approved',
    'rejected',
    'skipped',
    'canceled',
    'timedOut',
    'all',
  ]),
  count: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  approvals: z.array(MyApprovalSummaryOutputSchema),
});
