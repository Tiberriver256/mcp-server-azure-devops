import { z } from 'zod';

/**
 * Typed MCP `outputSchema` definitions (object-rooted Draft-07 JSON Schema)
 * for the `test-plans` toolset.
 */

export const TestPlanOutputSchema = z.looseObject({
  id: z.number().int().optional(),
  name: z.string().optional(),
  state: z.string().optional(),
  areaPath: z.string().optional(),
  iteration: z.string().optional(),
  rootSuite: z.record(z.string(), z.unknown()).optional(),
  url: z.string().optional(),
});

export const ListTestPlansOutputSchema = z.looseObject({
  plans: z.array(TestPlanOutputSchema).optional(),
  value: z.array(TestPlanOutputSchema).optional(),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});

export const TestSuiteOutputSchema = z.looseObject({
  id: z.number().int().optional(),
  name: z.string().optional(),
  suiteType: z.union([z.string(), z.number()]).optional(),
  plan: z.record(z.string(), z.unknown()).optional(),
  parentSuite: z.record(z.string(), z.unknown()).optional(),
  queryString: z.string().optional(),
  requirementId: z.number().int().optional(),
  url: z.string().optional(),
});

export const ListTestSuitesOutputSchema = z.looseObject({
  suites: z.array(TestSuiteOutputSchema).optional(),
  value: z.array(TestSuiteOutputSchema).optional(),
  count: z.number().int().nonnegative().optional(),
  continuationToken: z.string().nullable().optional(),
});

export const ListSuiteTestCasesOutputSchema = z.looseObject({
  testCases: z.array(z.record(z.string(), z.unknown())).optional(),
  value: z.array(z.record(z.string(), z.unknown())).optional(),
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
  id: z.number().int().optional(),
  workItem: z.record(z.string(), z.unknown()).optional(),
  suiteAttached: z.boolean().optional(),
  url: z.string().optional(),
});
