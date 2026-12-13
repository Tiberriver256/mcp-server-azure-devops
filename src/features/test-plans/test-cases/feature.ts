import type { WebApi } from 'azure-devops-node-api';
import {
  compareApiVersions,
  parseApiVersion,
} from '../../../shared/api-version.ts';
import type {
  SuiteTestCaseCreateUpdateParameters,
  TestCase,
} from 'azure-devops-node-api/interfaces/TestPlanInterfaces.js';
import { TypeInfo } from 'azure-devops-node-api/interfaces/TestPlanInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  deduplicateIds,
  fetchPagedTestPlanCollection,
  formatTestStepsXml,
  mapTestPlanError,
  resolveProjectId,
  SUITE_TEST_CASES_LOCATION_ID,
} from '../helpers.ts';
import {
  appendTestStepsXml,
  assertIsTestCaseWorkItem,
  buildUpdateTestCaseStepsPatch,
  mergeTestCaseSteps,
  normalizeUpdateTestCaseStepsResult,
  parseTestStepsXml,
  resolveIncomingSteps,
} from '../test-case-steps-core.ts';
import type {
  TestCaseStepData,
  TestCaseStepMode,
  UpdateTestCaseStepsResult,
} from '../test-case-steps-core.ts';
import type {
  AddTestCasesToSuiteOptions,
  CreateTestCaseOptions,
  CreateTestCaseResponse,
  ListSuiteTestCasesOptions,
  ListSuiteTestCasesResponse,
  RemoveTestCasesFromSuiteOptions,
  RemoveTestCasesFromSuiteResponse,
  UpdateTestCaseStepsOptions,
} from '../types.ts';

/**
 * List test cases linked to a specific test suite with optional filters and pagination.
 */
export async function listSuiteTestCases(
  connection: WebApi,
  options: ListSuiteTestCasesOptions,
): Promise<ListSuiteTestCasesResponse> {
  try {
    const project = resolveProjectId(options.projectId);
    const testPlanApi = await connection.getTestPlanApi();

    const testIdsParam =
      options.testIds && options.testIds.length > 0
        ? deduplicateIds(options.testIds).join(',')
        : undefined;
    const configIdsParam =
      options.configurationIds && options.configurationIds.length > 0
        ? deduplicateIds(options.configurationIds).join(',')
        : undefined;
    const witFieldsParam =
      options.witFields && options.witFields.length > 0
        ? options.witFields.join(',')
        : undefined;
    // Only send isRecursive when explicitly true for Azure DevOps Server 2020/2022 compatibility
    const isRecursiveParam = options.isRecursive === true ? true : undefined;

    const { items, continuationToken } =
      await fetchPagedTestPlanCollection<TestCase>({
        testPlanApi,
        apiVersion: '7.2-preview.3',
        locationId: SUITE_TEST_CASES_LOCATION_ID,
        routeValues: {
          project,
          planId: options.planId,
          suiteId: options.suiteId,
        },
        queryParams: {
          testIds: testIdsParam,
          configurationIds: configIdsParam,
          witFields: witFieldsParam,
          continuationToken: options.continuationToken,
          expand: options.expand,
          isRecursive: isRecursiveParam,
        },
        typeInfo: TypeInfo.TestCase,
        fallback: () =>
          testPlanApi.getTestCaseList(
            project,
            options.planId,
            options.suiteId,
            testIdsParam,
            configIdsParam,
            witFieldsParam,
            options.continuationToken,
            undefined,
            options.expand,
            undefined,
            isRecursiveParam,
          ),
      });

    return {
      testCases: items,
      ...(continuationToken ? { continuationToken } : {}),
    };
  } catch (error) {
    mapTestPlanError(
      error,
      `Failed to list test cases in plan ${options.planId}, suite ${options.suiteId}`,
    );
  }
}

/**
 * Add one or more existing Test Case work items to a static or requirement-based test suite.
 */
export async function addTestCasesToSuite(
  connection: WebApi,
  options: AddTestCasesToSuiteOptions,
): Promise<TestCase[]> {
  try {
    const project = resolveProjectId(options.projectId);
    const uniqueIds = deduplicateIds(options.testCaseIds);
    if (uniqueIds.length === 0) {
      throw new AzureDevOpsValidationError(
        'At least one testCaseId is required',
      );
    }

    const pointAssignments =
      options.configurationIds && options.configurationIds.length > 0
        ? deduplicateIds(options.configurationIds).map((configurationId) => ({
            configurationId,
          }))
        : undefined;

    const payload: SuiteTestCaseCreateUpdateParameters[] = uniqueIds.map(
      (id) => ({
        workItem: { id },
        ...(pointAssignments ? { pointAssignments } : {}),
      }),
    );

    const testPlanApi = await connection.getTestPlanApi();
    const added = await testPlanApi.addTestCasesToSuite(
      payload,
      project,
      options.planId,
      options.suiteId,
    );

    return Array.isArray(added) ? added : [];
  } catch (error) {
    mapTestPlanError(
      error,
      `Failed to add test cases to plan ${options.planId}, suite ${options.suiteId}`,
      'test-write',
    );
  }
}

/**
 * Remove one or more test cases from a static test suite (does not delete the Test Case work items).
 */
export async function removeTestCasesFromSuite(
  connection: WebApi,
  options: RemoveTestCasesFromSuiteOptions,
): Promise<RemoveTestCasesFromSuiteResponse> {
  try {
    const project = resolveProjectId(options.projectId);
    const uniqueIds = deduplicateIds(options.testCaseIds);
    if (uniqueIds.length === 0) {
      throw new AzureDevOpsValidationError(
        'At least one testCaseId is required',
      );
    }

    const testPlanApi = await connection.getTestPlanApi();
    const idList = uniqueIds.join(',');
    const suiteTestCaseLocationId = 'a9bd61ac-45cf-4d13-9441-43dcd01edf8d';

    if (
      testPlanApi.vsoClient &&
      typeof testPlanApi.vsoClient.getVersioningData === 'function' &&
      testPlanApi.rest &&
      typeof testPlanApi.rest.del === 'function' &&
      typeof testPlanApi.createRequestOptions === 'function'
    ) {
      const probe = await testPlanApi.vsoClient.getVersioningData(
        '7.2-preview.3',
        'testplan',
        suiteTestCaseLocationId,
        { project, planId: options.planId, suiteId: options.suiteId },
        { testIds: idList },
      );
      const parsedVer = probe?.apiVersion
        ? parseApiVersion(probe.apiVersion)
        : null;
      const isLegacyPathStyle =
        parsedVer !== null &&
        compareApiVersions(parsedVer, { major: 7, minor: 0 }) < 0;

      const verData = isLegacyPathStyle
        ? await testPlanApi.vsoClient.getVersioningData(
            '7.2-preview.3',
            'testplan',
            suiteTestCaseLocationId,
            {
              project,
              planId: options.planId,
              suiteId: options.suiteId,
              testCaseIds: idList,
            },
          )
        : probe;

      if (!verData?.requestUrl) {
        throw new AzureDevOpsValidationError(
          'Unable to resolve Test Plan suite test case removal endpoint URL',
        );
      }
      const reqOpts = testPlanApi.createRequestOptions(
        'application/json',
        verData.apiVersion,
      );
      await testPlanApi.rest.del(verData.requestUrl, reqOpts);
    } else if (typeof testPlanApi.removeTestCasesListFromSuite === 'function') {
      await testPlanApi.removeTestCasesListFromSuite(
        project,
        options.planId,
        options.suiteId,
        idList,
      );
    } else {
      await testPlanApi.removeTestCasesFromSuite(
        project,
        options.planId,
        options.suiteId,
        idList,
      );
    }

    return {
      planId: options.planId,
      suiteId: options.suiteId,
      removedTestCaseIds: uniqueIds,
    };
  } catch (error) {
    mapTestPlanError(
      error,
      `Failed to remove test cases from plan ${options.planId}, suite ${options.suiteId}`,
      'test-write',
    );
  }
}

export interface JsonPatchOperation {
  op: string;
  path: string;
  value: unknown;
}

/**
 * Validate `createTestCase` inputs and construct the Azure DevOps JSON Patch document.
 */
export function buildCreateTestCasePatch(
  options: CreateTestCaseOptions,
  serverUrl?: string,
): JsonPatchOperation[] {
  const title = options.title?.trim();
  if (!title) {
    throw new AzureDevOpsValidationError('Test case title is required');
  }

  const hasPlan = options.planId !== undefined;
  const hasSuite = options.suiteId !== undefined;
  if (hasPlan !== hasSuite) {
    throw new AzureDevOpsValidationError(
      'planId and suiteId must both be provided to attach the Test Case to a suite',
    );
  }
  if (options.configurationIds !== undefined && (!hasPlan || !hasSuite)) {
    throw new AzureDevOpsValidationError(
      'configurationIds requires both planId and suiteId',
    );
  }

  const document: JsonPatchOperation[] = [
    {
      op: 'add',
      path: '/fields/System.Title',
      value: title,
    },
  ];

  if (options.description !== undefined) {
    document.push({
      op: 'add',
      path: '/fields/System.Description',
      value: options.description,
    });
  }

  if (options.steps && options.steps.length > 0) {
    document.push({
      op: 'add',
      path: '/fields/Microsoft.VSTS.TCM.Steps',
      value: formatTestStepsXml(options.steps),
    });
  }

  if (options.priority !== undefined) {
    document.push({
      op: 'add',
      path: '/fields/Microsoft.VSTS.Common.Priority',
      value: options.priority,
    });
  }

  if (options.areaPath) {
    document.push({
      op: 'add',
      path: '/fields/System.AreaPath',
      value: options.areaPath,
    });
  }

  if (options.iterationPath) {
    document.push({
      op: 'add',
      path: '/fields/System.IterationPath',
      value: options.iterationPath,
    });
  }

  if (options.assignedTo) {
    document.push({
      op: 'add',
      path: '/fields/System.AssignedTo',
      value: options.assignedTo,
    });
  }

  if (options.tags && options.tags.length > 0) {
    document.push({
      op: 'add',
      path: '/fields/System.Tags',
      value: options.tags.join('; '),
    });
  }

  if (options.requirementId !== undefined) {
    const baseServerUrl = (serverUrl || '').replace(/\/+$/, '');
    document.push({
      op: 'add',
      path: '/relations/-',
      value: {
        rel: 'Microsoft.VSTS.Common.TestedBy-Reverse',
        url: `${baseServerUrl}/_apis/wit/workItems/${options.requirementId}`,
      },
    });
  }

  return document;
}

/**
 * Wrap a suite-attachment failure after a Test Case work item was created,
 * preserving the error subclass and surfacing the created work item ID.
 */
export function wrapSuiteAttachFailure(
  workItemId: number,
  planId: number,
  suiteId: number,
  attachError: unknown,
): AzureDevOpsError {
  const attachMsg =
    attachError instanceof Error ? attachError.message : String(attachError);
  const partialMessage =
    `Test Case work item ${workItemId} was created, but attaching it to plan ${planId}, suite ${suiteId} failed: ${attachMsg}. ` +
    'You can attach it using add_test_cases_to_suite.';

  if (attachError instanceof AzureDevOpsValidationError) {
    return new AzureDevOpsValidationError(partialMessage);
  }
  if (attachError instanceof AzureDevOpsAuthenticationError) {
    return new AzureDevOpsAuthenticationError(partialMessage);
  }
  if (attachError instanceof AzureDevOpsPermissionError) {
    return new AzureDevOpsPermissionError(partialMessage);
  }
  if (attachError instanceof AzureDevOpsResourceNotFoundError) {
    return new AzureDevOpsResourceNotFoundError(partialMessage);
  }
  return new AzureDevOpsError(partialMessage);
}

/**
 * Create a Test Case work item with structured steps XML, optional TestedBy requirement link,
 * and optional immediate attachment to a test suite.
 */
export async function createTestCase(
  connection: WebApi,
  options: CreateTestCaseOptions,
): Promise<CreateTestCaseResponse> {
  try {
    const project = resolveProjectId(options.projectId);
    const document = buildCreateTestCasePatch(options, connection.serverUrl);

    const witApi = await connection.getWorkItemTrackingApi();
    const workItem = await witApi.createWorkItem(
      null,
      document,
      project,
      'Test Case',
    );

    if (!workItem || typeof workItem.id !== 'number') {
      throw new Error('Failed to create Test Case work item');
    }

    if (options.planId !== undefined && options.suiteId !== undefined) {
      try {
        const suiteAssignment = await addTestCasesToSuite(connection, {
          projectId: project,
          planId: options.planId,
          suiteId: options.suiteId,
          testCaseIds: [workItem.id],
          configurationIds: options.configurationIds,
        });
        return { workItem, suiteAssignment };
      } catch (attachError) {
        throw wrapSuiteAttachFailure(
          workItem.id,
          options.planId,
          options.suiteId,
          attachError,
        );
      }
    }

    return { workItem };
  } catch (error) {
    mapTestPlanError(
      error,
      `Failed to create test case '${options.title}'`,
      'work-item-write',
    );
  }
}

/**
 * Update `Microsoft.VSTS.TCM.Steps` XML (and optional title/priority/state) on an existing Test Case work item.
 */
export async function updateTestCaseSteps(
  connection: WebApi,
  options: UpdateTestCaseStepsOptions,
): Promise<UpdateTestCaseStepsResult> {
  try {
    const project = resolveProjectId(options.projectId);
    const mode: TestCaseStepMode = options.mode ?? 'replace';
    const incomingSteps = resolveIncomingSteps({
      steps: options.steps,
      stepsText: options.stepsText,
    });

    const witApi = await connection.getWorkItemTrackingApi();

    let existingSteps: TestCaseStepData[] = [];
    let existingXml: string | undefined;
    let previousStepCount: number | undefined;
    let expectedRevision: number | undefined;

    if (mode === 'append') {
      const existing = await witApi.getWorkItem(
        options.testCaseId,
        ['System.WorkItemType', 'Microsoft.VSTS.TCM.Steps'],
        undefined,
        undefined,
        project,
      );

      if (!existing) {
        throw new AzureDevOpsResourceNotFoundError(
          `Test Case work item ${options.testCaseId} not found in project '${project}'`,
        );
      }

      assertIsTestCaseWorkItem(
        options.testCaseId,
        existing.fields?.['System.WorkItemType'],
      );

      const rawExistingXml: unknown =
        existing.fields?.['Microsoft.VSTS.TCM.Steps'];
      existingXml =
        typeof rawExistingXml === 'string' ? rawExistingXml : undefined;
      existingSteps = parseTestStepsXml(existingXml);
      previousStepCount = existingSteps.length;
      if (typeof existing.rev === 'number') {
        expectedRevision = existing.rev;
      }
    }

    const finalSteps = mergeTestCaseSteps(existingSteps, incomingSteps, mode);
    const stepsXml =
      mode === 'append'
        ? appendTestStepsXml(existingXml, incomingSteps)
        : formatTestStepsXml(finalSteps);
    const patchDocument = buildUpdateTestCaseStepsPatch({
      stepsXml,
      expectedRevision,
      title: options.title,
      priority: options.priority,
      state: options.state,
    });

    const updated = await witApi.updateWorkItem(
      null,
      patchDocument,
      options.testCaseId,
      project,
    );

    if (!updated) {
      throw new AzureDevOpsResourceNotFoundError(
        `Test Case work item ${options.testCaseId} not found`,
      );
    }

    return normalizeUpdateTestCaseStepsResult(updated, {
      projectId: project,
      testCaseId: options.testCaseId,
      mode,
      previousStepCount,
      addedStepCount: incomingSteps.length,
      steps: finalSteps,
      stepsXml,
    });
  } catch (error) {
    mapTestPlanError(
      error,
      `Failed to update steps for test case ${options.testCaseId}`,
      'work-item-write',
    );
  }
}
