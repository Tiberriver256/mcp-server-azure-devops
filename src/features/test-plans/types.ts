import type {
  TestCase,
  TestPlan,
  TestSuite,
} from 'azure-devops-node-api/interfaces/TestPlanInterfaces.js';
import type { WorkItem } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';

export type SuiteExpandOption = 'none' | 'children' | 'defaultTesters';

export type TestSuiteTypeOption =
  | 'staticTestSuite'
  | 'requirementTestSuite'
  | 'dynamicTestSuite';

export interface ListTestPlansOptions {
  projectId?: string | undefined;
  owner?: string | undefined;
  filterActivePlans?: boolean | undefined;
  includePlanDetails?: boolean | undefined;
  continuationToken?: string | undefined;
}

export interface ListTestPlansResponse {
  testPlans: TestPlan[];
  continuationToken?: string;
}

export interface GetTestPlanOptions {
  projectId?: string | undefined;
  planId: number;
}

export interface CreateTestPlanOptions {
  projectId?: string | undefined;
  name: string;
  iteration?: string | undefined;
  areaPath?: string | undefined;
  description?: string | undefined;
  startDate?: string | undefined;
  endDate?: string | undefined;
  state?: string | undefined;
  ownerId?: string | undefined;
  buildId?: number | undefined;
}

export interface ListTestSuitesOptions {
  projectId?: string | undefined;
  planId: number;
  expand?: SuiteExpandOption | undefined;
  asTreeView?: boolean | undefined;
  continuationToken?: string | undefined;
}

export interface ListTestSuitesResponse {
  testSuites: TestSuite[];
  continuationToken?: string;
}

export interface GetTestSuiteOptions {
  projectId?: string | undefined;
  planId: number;
  suiteId: number;
  expand?: SuiteExpandOption | undefined;
}

export interface CreateTestSuiteOptions {
  projectId?: string | undefined;
  planId: number;
  name: string;
  suiteType?: TestSuiteTypeOption | undefined;
  parentSuiteId?: number | undefined;
  requirementId?: number | undefined;
  queryString?: string | undefined;
  inheritDefaultConfigurations?: boolean | undefined;
}

export interface ListSuiteTestCasesOptions {
  projectId?: string | undefined;
  planId: number;
  suiteId: number;
  testIds?: number[] | undefined;
  configurationIds?: number[] | undefined;
  witFields?: string[] | undefined;
  expand?: boolean | undefined;
  isRecursive?: boolean | undefined;
  continuationToken?: string | undefined;
}

export interface ListSuiteTestCasesResponse {
  testCases: TestCase[];
  continuationToken?: string;
}

export interface AddTestCasesToSuiteOptions {
  projectId?: string | undefined;
  planId: number;
  suiteId: number;
  testCaseIds: number[];
  configurationIds?: number[] | undefined;
}

export interface RemoveTestCasesFromSuiteOptions {
  projectId?: string | undefined;
  planId: number;
  suiteId: number;
  testCaseIds: number[];
}

export interface RemoveTestCasesFromSuiteResponse {
  planId: number;
  suiteId: number;
  removedTestCaseIds: number[];
}

export interface TestCaseStepInput {
  action: string;
  expectedResult?: string | undefined;
}

export interface CreateTestCaseOptions {
  projectId?: string | undefined;
  title: string;
  description?: string | undefined;
  steps?: TestCaseStepInput[] | undefined;
  priority?: number | undefined;
  areaPath?: string | undefined;
  iterationPath?: string | undefined;
  assignedTo?: string | undefined;
  tags?: string[] | undefined;
  requirementId?: number | undefined;
  planId?: number | undefined;
  suiteId?: number | undefined;
  configurationIds?: number[] | undefined;
}

export interface CreateTestCaseResponse {
  workItem: WorkItem;
  suiteAssignment?: TestCase[];
}

export interface UpdateTestCaseStepsOptions {
  projectId?: string | undefined;
  testCaseId: number;
  steps?: TestCaseStepInput[] | undefined;
  stepsText?: string | undefined;
  mode?: 'replace' | 'append' | undefined;
  title?: string | undefined;
  priority?: number | undefined;
  state?: string | undefined;
}

export type { TestCase, TestPlan, TestSuite };
