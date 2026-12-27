import { createLazyLoader } from '../../shared/lazy-load.ts';
import {
  defineTool,
  jsonToolResult,
} from '../../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../../shared/registry/tool-registry.ts';
import {
  AddTestCasesToSuiteSchema,
  CreateTestCaseSchema,
  CreateTestPlanSchema,
  CreateTestSuiteSchema,
  GetTestPlanSchema,
  GetTestSuiteSchema,
  ListSuiteTestCasesSchema,
  ListTestPlansSchema,
  ListTestSuitesSchema,
  RemoveTestCasesFromSuiteSchema,
  UpdateTestCaseStepsOutputSchema,
  UpdateTestCaseStepsSchema,
} from './schemas.ts';
import {
  AddTestCasesToSuiteOutputSchema,
  CreateTestCaseOutputSchema,
  ListSuiteTestCasesOutputSchema,
  ListTestPlansOutputSchema,
  ListTestSuitesOutputSchema,
  RemoveTestCasesFromSuiteOutputSchema,
  TestPlanOutputSchema,
  TestSuiteOutputSchema,
} from './output-schemas.ts';

const loadPlansFeature = createLazyLoader(
  './features/test-plans/plans/feature.js',
  () => import('./plans/feature.ts'),
);
const loadSuitesFeature = createLazyLoader(
  './features/test-plans/suites/feature.js',
  () => import('./suites/feature.ts'),
);
const loadTestCasesFeature = createLazyLoader(
  './features/test-plans/test-cases/feature.js',
  () => import('./test-cases/feature.ts'),
);

export const testPlansFeature: FeatureModule = {
  toolset: 'test-plans',
  tools: [
    defineTool({
      name: 'list_test_plans',
      description:
        'List test plans in a project with optional owner/active filters and continuation token pagination',
      schema: ListTestPlansSchema,
      outputSchema: ListTestPlansOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listTestPlans }, connection] = await Promise.all([
          loadPlansFeature(),
          ctx.getWebApi(),
        ]);
        return await listTestPlans(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'get_test_plan',
      description:
        'Get details of a specific test plan by ID (including its rootSuite ID)',
      schema: GetTestPlanSchema,
      outputSchema: TestPlanOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getTestPlan }, connection] = await Promise.all([
          loadPlansFeature(),
          ctx.getWebApi(),
        ]);
        return await getTestPlan(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'create_test_plan',
      description:
        'Create a new test plan in a project (requires Basic + Test Plans license and Test Management write permission)',
      schema: CreateTestPlanSchema,
      outputSchema: TestPlanOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ createTestPlan }, connection] = await Promise.all([
          loadPlansFeature(),
          ctx.getWebApi(),
        ]);
        return await createTestPlan(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'list_test_suites',
      description:
        'List test suites in a test plan as a flat list or tree hierarchy with pagination',
      schema: ListTestSuitesSchema,
      outputSchema: ListTestSuitesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listTestSuites }, connection] = await Promise.all([
          loadSuitesFeature(),
          ctx.getWebApi(),
        ]);
        return await listTestSuites(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'get_test_suite',
      description:
        'Get details of a specific test suite by plan ID and suite ID',
      schema: GetTestSuiteSchema,
      outputSchema: TestSuiteOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ getTestSuite }, connection] = await Promise.all([
          loadSuitesFeature(),
          ctx.getWebApi(),
        ]);
        return await getTestSuite(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'create_test_suite',
      description:
        'Create a static, requirement-based, or query-based test suite under a test plan',
      schema: CreateTestSuiteSchema,
      outputSchema: TestSuiteOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ createTestSuite }, connection] = await Promise.all([
          loadSuitesFeature(),
          ctx.getWebApi(),
        ]);
        return await createTestSuite(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'list_suite_test_cases',
      description:
        'List test cases linked to a specific test suite with optional work item fields and pagination',
      schema: ListSuiteTestCasesSchema,
      outputSchema: ListSuiteTestCasesOutputSchema,
      readOnly: true,
      handler: async (ctx, args) => {
        const [{ listSuiteTestCases }, connection] = await Promise.all([
          loadTestCasesFeature(),
          ctx.getWebApi(),
        ]);
        return await listSuiteTestCases(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'add_test_cases_to_suite',
      description:
        'Attach one or more existing Test Case work items to a static or requirement-based test suite',
      schema: AddTestCasesToSuiteSchema,
      outputSchema: AddTestCasesToSuiteOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      handler: async (ctx, args) => {
        const [{ addTestCasesToSuite }, connection] = await Promise.all([
          loadTestCasesFeature(),
          ctx.getWebApi(),
        ]);
        const result = await addTestCasesToSuite(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
        return jsonToolResult({ items: result, count: result.length }, result);
      },
    }),
    defineTool({
      name: 'remove_test_cases_from_suite',
      description:
        'Remove test cases from a static test suite (detaches from suite without deleting the Test Case work items)',
      schema: RemoveTestCasesFromSuiteSchema,
      outputSchema: RemoveTestCasesFromSuiteOutputSchema,
      readOnly: false,
      destructive: true,
      idempotent: true,
      handler: async (ctx, args) => {
        const [{ removeTestCasesFromSuite }, connection] = await Promise.all([
          loadTestCasesFeature(),
          ctx.getWebApi(),
        ]);
        return await removeTestCasesFromSuite(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'create_test_case',
      description:
        'Create a Test Case work item with structured steps XML, optional TestedBy requirement link, and optional immediate attachment to a test suite',
      schema: CreateTestCaseSchema,
      outputSchema: CreateTestCaseOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: false,
      handler: async (ctx, args) => {
        const [{ createTestCase }, connection] = await Promise.all([
          loadTestCasesFeature(),
          ctx.getWebApi(),
        ]);
        return await createTestCase(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
      },
    }),
    defineTool({
      name: 'update_test_case_steps',
      description:
        'Update Microsoft.VSTS.TCM.Steps XML (replace or append with /rev concurrency check) and optional title, priority, or state on an existing Test Case work item',
      schema: UpdateTestCaseStepsSchema,
      outputSchema: UpdateTestCaseStepsOutputSchema,
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: false,
      handler: async (ctx, args) => {
        const [{ updateTestCaseSteps }, connection] = await Promise.all([
          loadTestCasesFeature(),
          ctx.getWebApi(),
        ]);
        const result = await updateTestCaseSteps(connection, {
          ...args,
          projectId: ctx.resolveProjectId(args.projectId),
        });
        return jsonToolResult({ ...result });
      },
    }),
  ],
};
