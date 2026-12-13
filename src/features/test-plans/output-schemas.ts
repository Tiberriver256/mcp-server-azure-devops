import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `test-plans` toolset.
 */

export const TestPlanOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  name: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  areaPath: z.string().nullable().optional(),
  iteration: z.string().nullable().optional(),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
  owner: z.record(z.string(), z.unknown()).nullable().optional(),
  rootSuite: z.record(z.string(), z.unknown()).nullable().optional(),
  url: z.string().nullable().optional(),
});

export const ListTestPlansOutputSchema = z.looseObject({
  plans: z.array(TestPlanOutputSchema).nullable().optional(),
  value: z.array(TestPlanOutputSchema).nullable().optional(),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});

export const TestSuiteOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  name: z.string().nullable().optional(),
  suiteType: z.union([z.string(), z.number()]).nullable().optional(),
  plan: z.record(z.string(), z.unknown()).nullable().optional(),
  parentSuite: z.record(z.string(), z.unknown()).nullable().optional(),
  queryString: z.string().nullable().optional(),
  requirementId: z.number().int().nullable().optional(),
  defaultConfigurations: z
    .array(z.record(z.string(), z.unknown()))
    .nullable()
    .optional(),
  url: z.string().nullable().optional(),
});

export const ListTestSuitesOutputSchema = z.looseObject({
  suites: z.array(TestSuiteOutputSchema).nullable().optional(),
  value: z.array(TestSuiteOutputSchema).nullable().optional(),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});

export const ListSuiteTestCasesOutputSchema = z.looseObject({
  testCases: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  value: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});

export const AddTestCasesToSuiteOutputSchema = z.object({
  items: z.array(z.record(z.string(), z.unknown())),
  count: z.number().int().nonnegative(),
});

export const RemoveTestCasesFromSuiteOutputSchema = z.looseObject({
  removed: z.boolean().optional(),
  removedIds: z.array(z.number().int()).optional(),
  count: z.number().int().nonnegative().optional(),
});

export const CreateTestCaseOutputSchema = z.looseObject({
  id: z.number().int().nullable().optional(),
  workItem: z.record(z.string(), z.unknown()).nullable().optional(),
  suiteAttached: z.boolean().optional(),
  url: z.string().nullable().optional(),
});
