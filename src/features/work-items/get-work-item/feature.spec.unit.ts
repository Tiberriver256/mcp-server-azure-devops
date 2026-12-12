import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { getWorkItem } from './feature.ts';

void describe('getWorkItem unit tests', () => {
  const sampleXmlForm =
    '<FORM><WebLayout><SystemControls>' +
    '<Control FieldName="System.Title" />' +
    '<Control FieldName="System.State" />' +
    '</SystemControls><Page><Section><Group>' +
    '<Control FieldName="System.Description" />' +
    '<Control FieldName="Custom.Internal" Visible="false" />' +
    '</Group></Section></Page></WebLayout></FORM>';

  void it('projects form-visible fields and caches parsed xmlForm per session', async () => {
    const getWorkItemMock = mock.fn(() =>
      Promise.resolve({
        id: 42,
        rev: 3,
        url: 'https://dev.azure.com/org/proj/_apis/wit/workItems/42',
        fields: {
          'System.TeamProject': 'DemoProject',
          'System.WorkItemType': 'User Story',
          'System.Title': 'Add form projection',
          'System.State': 'Active',
          'System.Description': 'Details',
          'Custom.Internal': 'hidden-on-form',
          'WEF_1234_Kanban.Column': 'Doing',
          'System.Watermark': 99,
        },
      }),
    );
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.resolve({
        name: 'User Story',
        xmlForm: sampleXmlForm,
      }),
    );
    const connection = {
      serverUrl: 'https://dev.azure.com/org',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItem: getWorkItemMock,
          getWorkItemType: getWorkItemTypeMock,
        }),
      ),
    } as unknown as WebApi;

    const sessionCache = new Map<string, unknown>();

    const first = await getWorkItem(connection, 42, 'all', {
      sessionCache,
      organizationKey: 'org',
    });
    assert.strictEqual(first.id, 42);
    assert.deepStrictEqual(first.fields, {
      'System.Title': 'Add form projection',
      'System.State': 'Active',
      'System.Description': 'Details',
      'System.TeamProject': 'DemoProject',
      'System.WorkItemType': 'User Story',
    });
    assert.strictEqual(first.hiddenFieldCount, 3);
    assert.deepStrictEqual(first.hiddenFieldNames, [
      'Custom.Internal',
      'WEF_1234_Kanban.Column',
      'System.Watermark',
    ]);
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 1);

    // Second call uses session cache without hitting getWorkItemType again
    const second = await getWorkItem(connection, 42, 'all', {
      sessionCache,
      organizationKey: 'org',
    });
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 1);
    assert.deepStrictEqual(second.fields, first.fields);
  });

  void it('skips getWorkItemType and returns all fields when includeHiddenFields is true', async () => {
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.reject(new Error('should not be called')),
    );
    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItem: mock.fn(() =>
            Promise.resolve({
              id: 50,
              fields: {
                'System.TeamProject': 'DemoProject',
                'System.WorkItemType': 'Bug',
                'System.Title': 'Bug',
                'WEF_99_Kanban.Column': 'New',
                'System.Watermark': 12,
              },
            }),
          ),
          getWorkItemType: getWorkItemTypeMock,
        }),
      ),
    } as unknown as WebApi;

    const result = await getWorkItem(connection, 50, 'all', {
      includeHiddenFields: true,
    });
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 0);
    assert.strictEqual(result.hiddenFieldCount, 0);
    assert.deepStrictEqual(result.hiddenFieldNames, []);
    assert.strictEqual(result.fields?.['WEF_99_Kanban.Column'], 'New');
    assert.strictEqual(result.fields?.['System.Watermark'], 12);
  });

  void it('returns explicitly requested hidden fields via fields allowlist without fetching xmlForm', async () => {
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.reject(new Error('should not be called')),
    );
    const connection = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItem: mock.fn(() =>
            Promise.resolve({
              id: 51,
              fields: {
                'System.TeamProject': 'DemoProject',
                'System.WorkItemType': 'Bug',
                'System.Title': 'Bug',
                'System.Watermark': 77,
              },
            }),
          ),
          getWorkItemType: getWorkItemTypeMock,
        }),
      ),
    } as unknown as WebApi;

    const result = await getWorkItem(connection, 51, 'all', {
      fields: ['System.Title', 'System.Watermark'],
    });
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 0);
    assert.deepStrictEqual(result.fields, {
      'System.Title': 'Bug',
      'System.Watermark': 77,
    });
    assert.strictEqual(result.hiddenFieldCount, 2);
  });

  void it('degrades gracefully when getWorkItemType is absent on mock or throws an error', async () => {
    const connectionWithoutMethod = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItem: mock.fn(() =>
            Promise.resolve({
              id: 60,
              fields: {
                'System.TeamProject': 'DemoProject',
                'System.WorkItemType': 'Task',
                'System.Title': 'Task title',
                'Custom.Visible': 'yes',
                'WEF_1_Kanban.Column': 'Doing',
              },
            }),
          ),
        }),
      ),
    } as unknown as WebApi;

    const r1 = await getWorkItem(connectionWithoutMethod, 60);
    assert.deepStrictEqual(r1.fields, {
      'System.TeamProject': 'DemoProject',
      'System.WorkItemType': 'Task',
      'System.Title': 'Task title',
      'Custom.Visible': 'yes',
    });
    assert.strictEqual(r1.hiddenFieldCount, 1);
    assert.deepStrictEqual(r1.hiddenFieldNames, ['WEF_1_Kanban.Column']);

    const connectionThrowingType = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItem: mock.fn(() =>
            Promise.resolve({
              id: 61,
              fields: {
                'System.TeamProject': 'DemoProject',
                'System.WorkItemType': 'Task',
                'System.Title': 'Resilient task',
                'System.Watermark': 5,
              },
            }),
          ),
          getWorkItemType: mock.fn(() => Promise.reject(new Error('403'))),
        }),
      ),
    } as unknown as WebApi;

    const r2 = await getWorkItem(connectionThrowingType, 61);
    assert.strictEqual(r2.fields?.['System.Title'], 'Resilient task');
    assert.strictEqual(r2.hiddenFieldCount, 1);
    assert.deepStrictEqual(r2.hiddenFieldNames, ['System.Watermark']);
  });

  void it('throws AzureDevOpsResourceNotFoundError when work item is missing and wraps unexpected errors', async () => {
    const missingConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItem: mock.fn(() => Promise.resolve(undefined)),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () => getWorkItem(missingConn, 999),
      AzureDevOpsResourceNotFoundError,
    );

    const failingConn = {
      getWorkItemTrackingApi: mock.fn(() => Promise.reject(new Error('boom'))),
    } as unknown as WebApi;

    await assert.rejects(
      () => getWorkItem(failingConn, 999),
      /Failed to get work item: boom/,
    );
  });
});
