import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { buildFormLayoutCacheKey } from '../form-layout.ts';
import { getWorkItemType } from './feature.ts';

void describe('getWorkItemType unit tests', () => {
  void it('returns parsed work item type metadata and populates sessionCache', async () => {
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.resolve({
        name: 'Bug',
        referenceName: 'Microsoft.VSTS.WorkItemTypes.Bug',
        description: 'Defect tracking',
        xmlForm:
          '<FORM><Layout><Control FieldName="System.Title" /><Control FieldName="Microsoft.VSTS.Common.Severity" /><Control FieldName="Custom.Secret" Visible="false" /></Layout></FORM>',
        fieldInstances: [
          {
            referenceName: 'System.Title',
            name: 'Title',
            alwaysRequired: true,
          },
          {
            referenceName: 'Microsoft.VSTS.Common.Severity',
            name: 'Severity',
            alwaysRequired: false,
            helpText: 'Impact level',
          },
          {
            referenceName: 'Custom.Secret',
            name: 'Secret',
            alwaysRequired: false,
          },
          {
            referenceName: 'System.Watermark',
            name: 'Watermark',
            alwaysRequired: false,
          },
        ],
      }),
    );

    const connection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ getWorkItemType: getWorkItemTypeMock }),
      ),
    } as unknown as WebApi;

    const sessionCache = new Map<string, unknown>();
    const meta = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
    });

    assert.strictEqual(meta.name, 'Bug');
    assert.strictEqual(meta.referenceName, 'Microsoft.VSTS.WorkItemTypes.Bug');
    assert.strictEqual(meta.description, 'Defect tracking');
    assert.deepStrictEqual(meta.visibleFields, [
      'System.Title',
      'Microsoft.VSTS.Common.Severity',
    ]);
    assert.deepStrictEqual(meta.requiredFields, ['System.Title']);
    assert.deepStrictEqual(meta.hiddenFields, [
      'Custom.Secret',
      'System.Watermark',
    ]);
    assert.strictEqual(meta.fields.length, 4);

    const cacheKey = buildFormLayoutCacheKey('contoso', 'DemoProject', 'Bug');
    assert.ok(sessionCache.has(cacheKey));
  });

  void it('validates required projectId and workItemType arguments', async () => {
    const connection = {} as WebApi;

    await assert.rejects(
      () =>
        getWorkItemType(connection, { projectId: '  ', workItemType: 'Bug' }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        getWorkItemType(connection, {
          projectId: 'DemoProject',
          workItemType: '   ',
        }),
      AzureDevOpsValidationError,
    );
  });

  void it('maps missing or 404 responses to AzureDevOpsResourceNotFoundError and wraps generic failures', async () => {
    const nullConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemType: mock.fn(() => Promise.resolve(undefined)),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getWorkItemType(nullConn, {
          projectId: 'DemoProject',
          workItemType: 'MissingType',
        }),
      AzureDevOpsResourceNotFoundError,
    );

    const notFoundConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemType: mock.fn(() =>
            Promise.reject(
              Object.assign(new Error('Not Found'), { statusCode: 404 }),
            ),
          ),
        }),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getWorkItemType(notFoundConn, {
          projectId: 'DemoProject',
          workItemType: 'MissingType',
        }),
      AzureDevOpsResourceNotFoundError,
    );

    const errConn = {
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.reject(new Error('network down')),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () =>
        getWorkItemType(errConn, {
          projectId: 'DemoProject',
          workItemType: 'Bug',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.match(err.message, /network down/);
        return true;
      },
    );
  });
});
