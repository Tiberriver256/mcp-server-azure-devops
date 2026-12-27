import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import {
  buildFormLayoutCacheKey,
  buildWorkItemTypeMetadataCacheKey,
} from '../form-layout.ts';
import {
  DEFAULT_WORK_ITEM_TYPE_METADATA_CACHE_TTL_MS,
  getWorkItemType,
} from './feature.ts';

function createSampleRawType(overrides?: Record<string, unknown>) {
  return {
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
        allowedValues: ['1 - Critical', '2 - High'],
        defaultValue: { rank: 2, label: '2 - High' },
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
    ...overrides,
  };
}

void describe('getWorkItemType unit tests', () => {
  void it('returns parsed work item type metadata and populates both layout and metadata sessionCache keys', async () => {
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.resolve(createSampleRawType()),
    );
    const getWorkItemTrackingApiMock = mock.fn(() =>
      Promise.resolve({ getWorkItemType: getWorkItemTypeMock }),
    );

    const connection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: getWorkItemTrackingApiMock,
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

    const layoutCacheKey = buildFormLayoutCacheKey(
      'contoso',
      'DemoProject',
      'Bug',
    );
    const metadataCacheKey = buildWorkItemTypeMetadataCacheKey(
      'contoso',
      'DemoProject',
      'Bug',
    );
    assert.ok(sessionCache.has(layoutCacheKey));
    assert.ok(sessionCache.has(metadataCacheKey));

    // Second call should hit sessionCache without calling getWorkItemTrackingApi or getWorkItemType
    const cachedMeta = await getWorkItemType(connection, {
      projectId: '  demoproject ',
      workItemType: ' bug ',
      sessionCache,
      organizationKey: 'CONTOSO',
    });
    assert.deepStrictEqual(cachedMeta, meta);
    assert.strictEqual(getWorkItemTrackingApiMock.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 1);
  });

  void it('evicts expired metadata cache entries after TTL and re-fetches upstream', async () => {
    let fetchCount = 0;
    const getWorkItemTypeMock = mock.fn(() => {
      fetchCount += 1;
      return Promise.resolve(
        createSampleRawType({ description: `Fetch #${fetchCount}` }),
      );
    });
    const getWorkItemTrackingApiMock = mock.fn(() =>
      Promise.resolve({ getWorkItemType: getWorkItemTypeMock }),
    );
    const connection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: getWorkItemTrackingApiMock,
    } as unknown as WebApi;

    let currentTime = 1_000_000;
    const now = () => currentTime;
    const sessionCache = new Map<string, unknown>();

    const first = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
      now,
    });
    assert.strictEqual(first.description, 'Fetch #1');

    // Just before default 5-minute TTL expires -> cache hit
    currentTime += DEFAULT_WORK_ITEM_TYPE_METADATA_CACHE_TTL_MS - 1;
    const stillCached = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
      now,
    });
    assert.strictEqual(stillCached.description, 'Fetch #1');
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 1);

    // At exact TTL boundary -> expired, must re-fetch
    currentTime += 1;
    const refreshed = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
      now,
    });
    assert.strictEqual(refreshed.description, 'Fetch #2');
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 2);
  });

  void it('evicts malformed cache entries on read before falling back to upstream fetch', async () => {
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.resolve(createSampleRawType()),
    );
    const connection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ getWorkItemType: getWorkItemTypeMock }),
      ),
    } as unknown as WebApi;

    const sessionCache = new Map<string, unknown>();
    const deletedKeys: string[] = [];
    const trackedCache = {
      get: (key: string) => sessionCache.get(key),
      set: (key: string, value: unknown) => {
        sessionCache.set(key, value);
      },
      delete: (key: string) => {
        deletedKeys.push(key);
        return sessionCache.delete(key);
      },
    };

    const metadataCacheKey = buildWorkItemTypeMetadataCacheKey(
      'contoso',
      'DemoProject',
      'Bug',
    );
    sessionCache.set(metadataCacheKey, {
      expiresAtMs: Date.now() + 60_000,
      metadata: { name: 123, visibleFields: 'invalid' },
    });

    const result = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache: trackedCache,
      organizationKey: 'contoso',
    });

    assert.deepStrictEqual(deletedKeys, [metadataCacheKey]);
    assert.strictEqual(result.name, 'Bug');
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 1);
  });

  void it('defensively clones metadata on write and read so caller mutations do not corrupt cached state', async () => {
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.resolve(createSampleRawType()),
    );
    const connection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ getWorkItemType: getWorkItemTypeMock }),
      ),
    } as unknown as WebApi;

    const sessionCache = new Map<string, unknown>();

    // Cache miss result mutation
    const first = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
    });
    (first.visibleFields as string[]).push('Injected.Visible');
    (first.requiredFields as string[]).push('Injected.Required');
    (first.hiddenFields as string[]).push('Injected.Hidden');
    const firstSeverity = first.fields.find(
      (f) => f.referenceName === 'Microsoft.VSTS.Common.Severity',
    );
    assert.ok(firstSeverity);
    (firstSeverity.allowedValues as string[]).push('9 - Corrupted');
    (firstSeverity.defaultValue as { rank: number }).rank = 999;

    // Cache hit result should be completely unaffected
    const second = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
    });
    assert.deepStrictEqual(second.visibleFields, [
      'System.Title',
      'Microsoft.VSTS.Common.Severity',
    ]);
    assert.deepStrictEqual(second.requiredFields, ['System.Title']);
    assert.deepStrictEqual(second.hiddenFields, [
      'Custom.Secret',
      'System.Watermark',
    ]);
    const secondSeverity = second.fields.find(
      (f) => f.referenceName === 'Microsoft.VSTS.Common.Severity',
    );
    assert.deepStrictEqual(secondSeverity?.allowedValues, [
      '1 - Critical',
      '2 - High',
    ]);
    assert.deepStrictEqual(secondSeverity?.defaultValue, {
      rank: 2,
      label: '2 - High',
    });

    // Mutate cache hit result and verify third read is still clean
    second.visibleFields.length = 0;
    assert.ok(secondSeverity);
    (secondSeverity.defaultValue as { rank: number }).rank = -1;

    const third = await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
    });
    assert.deepStrictEqual(third.visibleFields, [
      'System.Title',
      'Microsoft.VSTS.Common.Severity',
    ]);
    const thirdSeverity = third.fields.find(
      (f) => f.referenceName === 'Microsoft.VSTS.Common.Severity',
    );
    assert.deepStrictEqual(thirdSeverity?.defaultValue, {
      rank: 2,
      label: '2 - High',
    });
    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 1);
  });

  void it('parses rawType.xmlForm only once per cache miss', async () => {
    let xmlFormAccessCount = 0;
    const rawType = {
      name: 'Bug',
      get xmlForm(): string {
        xmlFormAccessCount += 1;
        return '<FORM><Layout><Control FieldName="System.Title" /></Layout></FORM>';
      },
      fieldInstances: [
        {
          referenceName: 'System.Title',
          name: 'Title',
          alwaysRequired: true,
        },
      ],
    };

    const connection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemType: mock.fn(() => Promise.resolve(rawType)),
        }),
      ),
    } as unknown as WebApi;

    const sessionCache = new Map<string, unknown>();
    await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
      sessionCache,
      organizationKey: 'contoso',
    });
    assert.strictEqual(xmlFormAccessCount, 1);

    // Also verify single-pass parsing when sessionCache is omitted
    await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
    });
    assert.strictEqual(xmlFormAccessCount, 2);
  });

  void it('bypasses caching cleanly when sessionCache is undefined', async () => {
    const getWorkItemTypeMock = mock.fn(() =>
      Promise.resolve(createSampleRawType()),
    );
    const connection = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({ getWorkItemType: getWorkItemTypeMock }),
      ),
    } as unknown as WebApi;

    await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
    });
    await getWorkItemType(connection, {
      projectId: 'DemoProject',
      workItemType: 'Bug',
    });

    assert.strictEqual(getWorkItemTypeMock.mock.callCount(), 2);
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

  void it('maps missing or 404 responses to AzureDevOpsResourceNotFoundError, wraps generic failures, and does not cache errors', async () => {
    const sessionCache = new Map<string, unknown>();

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
          sessionCache,
          organizationKey: 'contoso',
        }),
      AzureDevOpsResourceNotFoundError,
    );
    assert.strictEqual(sessionCache.size, 0);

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
          sessionCache,
          organizationKey: 'contoso',
        }),
      AzureDevOpsResourceNotFoundError,
    );
    assert.strictEqual(sessionCache.size, 0);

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
          sessionCache,
          organizationKey: 'contoso',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.match(err.message, /network down/);
        return true;
      },
    );
    assert.strictEqual(sessionCache.size, 0);
  });
});
