import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { formatTestStepsXml } from '../test-case-steps-core.ts';
import { updateTestCaseSteps } from './feature.ts';

void describe('updateTestCaseSteps handler unit tests', () => {
  void it('replaces steps directly without fetching existing work item', async () => {
    const getWorkItem = mock.fn(async () => {
      throw new Error('should not fetch in replace mode');
    });
    const updateWorkItem = mock.fn(
      async (_headers: unknown, doc: unknown, id: number) => ({
        id,
        rev: 2,
        url: `https://dev.azure.com/org/_apis/wit/workItems/${id}`,
        fields: {
          'System.Title': 'Updated Title',
          'Microsoft.VSTS.Common.Priority': 1,
          'System.State': 'Ready',
        },
        _patch: doc,
      }),
    );

    const connection = {
      getWorkItemTrackingApi: async () => ({ getWorkItem, updateWorkItem }),
    } as unknown as WebApi;

    const result = await updateTestCaseSteps(connection, {
      projectId: 'MyProj',
      testCaseId: 42,
      stepsText: '1. Open page | Page loads\n2. Click button',
      title: 'Updated Title',
      priority: 1,
      state: 'Ready',
    });

    assert.strictEqual(getWorkItem.mock.callCount(), 0);
    assert.strictEqual(updateWorkItem.mock.callCount(), 1);
    assert.strictEqual(result.mode, 'replace');
    assert.strictEqual(result.stepCount, 2);
    assert.strictEqual(result.steps[0]?.stepNumber, 1);
    assert.strictEqual(result.steps[1]?.stepNumber, 2);
    assert.strictEqual(result.revision, 2);
  });

  void it('fetches existing Test Case, verifies type, appends steps, and includes test /rev guard', async () => {
    const existingXml = formatTestStepsXml([
      { action: 'Existing step', expectedResult: 'Existing result' },
    ]);
    const getWorkItem = mock.fn(async () => ({
      id: 42,
      rev: 5,
      fields: {
        'System.WorkItemType': 'Test Case',
        'Microsoft.VSTS.TCM.Steps': existingXml,
      },
    }));
    const updateWorkItem = mock.fn(async (..._args: unknown[]) => ({
      id: 42,
      rev: 6,
      fields: { 'System.Title': 'My TC' },
    }));

    const connection = {
      getWorkItemTrackingApi: async () => ({ getWorkItem, updateWorkItem }),
    } as unknown as WebApi;

    const result = await updateTestCaseSteps(connection, {
      projectId: 'MyProj',
      testCaseId: 42,
      mode: 'append',
      steps: [{ action: 'Appended step' }],
    });

    assert.strictEqual(getWorkItem.mock.callCount(), 1);
    assert.strictEqual(updateWorkItem.mock.callCount(), 1);
    const firstCall = updateWorkItem.mock.calls[0];
    assert.ok(firstCall);
    const patch = firstCall.arguments[1] as Array<{
      op: string;
      path: string;
      value: unknown;
    }>;
    assert.deepStrictEqual(patch[0], { op: 'test', path: '/rev', value: 5 });
    assert.strictEqual(result.previousStepCount, 1);
    assert.strictEqual(result.addedStepCount, 1);
    assert.strictEqual(result.stepCount, 2);
    assert.deepStrictEqual(result.steps, [
      {
        stepNumber: 1,
        action: 'Existing step',
        expectedResult: 'Existing result',
      },
      { stepNumber: 2, action: 'Appended step' },
    ]);
  });

  void it('preserves <compref> Shared Steps and multi-paragraph HTML verbatim when appending', async () => {
    const existingXml =
      '<steps id="0" last="3">' +
      '<step id="2" type="ActionStep">' +
      '<parameterizedString isformatted="true">&lt;P&gt;Para 1&lt;/P&gt;&lt;P&gt;Para 2&lt;/P&gt;</parameterizedString>' +
      '<parameterizedString isformatted="true"></parameterizedString><description/>' +
      '</step>' +
      '<compref id="3" ref="999"></compref>' +
      '</steps>';
    const getWorkItem = mock.fn(async () => ({
      id: 42,
      rev: 5,
      fields: {
        'System.WorkItemType': 'Test Case',
        'Microsoft.VSTS.TCM.Steps': existingXml,
      },
    }));
    const updateWorkItem = mock.fn(async (..._args: unknown[]) => ({
      id: 42,
      rev: 6,
      fields: { 'System.Title': 'Shared Steps TC' },
    }));
    const connection = {
      getWorkItemTrackingApi: async () => ({ getWorkItem, updateWorkItem }),
    } as unknown as WebApi;

    const result = await updateTestCaseSteps(connection, {
      projectId: 'MyProj',
      testCaseId: 42,
      mode: 'append',
      steps: [{ action: 'New final step', expectedResult: 'Done' }],
    });

    assert.ok(result.stepsXml.includes('<compref id="3" ref="999"></compref>'));
    assert.ok(
      result.stepsXml.includes(
        '&lt;P&gt;Para 1&lt;/P&gt;&lt;P&gt;Para 2&lt;/P&gt;',
      ),
    );
    assert.ok(result.stepsXml.startsWith('<steps id="0" last="4">'));
    assert.ok(result.stepsXml.includes('<step id="4" type="ValidateStep">'));
  });

  void it('rejects non-Test-Case work items in append mode and handles not-found', async () => {
    const connectionWrongType = {
      getWorkItemTrackingApi: async () => ({
        getWorkItem: async () => ({
          id: 77,
          rev: 1,
          fields: { 'System.WorkItemType': 'Bug' },
        }),
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        updateTestCaseSteps(connectionWrongType, {
          projectId: 'MyProj',
          testCaseId: 77,
          mode: 'append',
          steps: [{ action: 'Step' }],
        }),
      AzureDevOpsValidationError,
    );

    const connectionMissing = {
      getWorkItemTrackingApi: async () => ({
        getWorkItem: async () => null,
      }),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        updateTestCaseSteps(connectionMissing, {
          projectId: 'MyProj',
          testCaseId: 77,
          mode: 'append',
          steps: [{ action: 'Step' }],
        }),
      AzureDevOpsResourceNotFoundError,
    );
  });
});
