import assert from 'node:assert/strict';
import { describe, mock, test } from 'node:test';
import type { Mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type {
  TeamProject,
  WebApiTeam,
} from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type { WorkItemType } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  getProjectDetails,
  PROJECT_DETAILS_METADATA_CACHE_TTL_MS,
} from './feature.ts';
import { projectsFeature } from '../index.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import type {
  SharedMetadataCacheHandle,
  ToolContext,
} from '../../../shared/session/azure-devops-session.ts';
import { BoundedLruMap } from '../../../shared/session/bounded-cache.ts';

const mockProject = {
  id: 'project-id',
  name: 'Test Project',
  description: 'A test project',
  url: 'https://dev.azure.com/org/project',
  state: 1,
  revision: 123,
  visibility: 0,
  capabilities: {
    versioncontrol: { sourceControlType: 'Git' },
    processTemplate: {
      templateName: 'Agile',
      templateTypeId: 'template-guid',
    },
  },
} as unknown as TeamProject;

const mockTeams: WebApiTeam[] = [
  { id: 'team-1', name: 'Team 1', description: 'First team' },
  { id: 'team-2', name: 'Team 2', description: 'Second team' },
];

const mockWorkItemTypes: WorkItemType[] = [
  {
    name: 'User Story',
    description: 'Tracks user requirements',
    referenceName: 'Microsoft.VSTS.WorkItemTypes.UserStory',
  },
  {
    name: 'Bug',
    description: 'Tracks defects',
    referenceName: 'Microsoft.VSTS.WorkItemTypes.Bug',
  },
];

type GetWorkItemTypeFieldsFn = (
  projectId: string,
  witName: string,
) => Promise<unknown[]>;

type GetTeamsFn = (
  projectId: string,
  mine?: boolean,
  top?: number,
  skip?: number,
  expandTeamIdentity?: boolean,
) => Promise<WebApiTeam[]>;

type GetWorkItemTypesFn = (projectId: string) => Promise<WorkItemType[]>;

type BeginGetLocationFn = (
  area: string,
  locationId: string,
) => Promise<{ maxVersion?: string }>;

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createConnection(overrides?: {
  project?: TeamProject | null;
  teams?: WebApiTeam[];
  workItemTypes?: WorkItemType[];
  getTeams?: Mock<GetTeamsFn>;
  getWorkItemTypes?: Mock<GetWorkItemTypesFn>;
  getWorkItemTypeFieldsWithReferences?: Mock<GetWorkItemTypeFieldsFn>;
  beginGetLocation?: Mock<BeginGetLocationFn>;
  serverUrl?: string;
}) {
  const getProject = mock.fn((_projectId: string, _includeCaps?: boolean) =>
    Promise.resolve(
      overrides && 'project' in overrides ? overrides.project : mockProject,
    ),
  );
  const getTeams: Mock<GetTeamsFn> =
    overrides?.getTeams ??
    mock.fn<GetTeamsFn>(() => Promise.resolve(overrides?.teams ?? []));
  const getWorkItemTypes: Mock<GetWorkItemTypesFn> =
    overrides?.getWorkItemTypes ??
    mock.fn<GetWorkItemTypesFn>(() =>
      Promise.resolve(overrides?.workItemTypes ?? mockWorkItemTypes),
    );
  const getWorkItemTypeFieldsWithReferences: Mock<GetWorkItemTypeFieldsFn> =
    overrides?.getWorkItemTypeFieldsWithReferences ??
    mock.fn<GetWorkItemTypeFieldsFn>(() => Promise.resolve([]));
  const beginGetLocation = overrides?.beginGetLocation;

  const coreApi = beginGetLocation
    ? { getProject, getTeams, vsoClient: { beginGetLocation } }
    : { getProject, getTeams };

  const connection = {
    serverUrl: overrides?.serverUrl ?? 'https://dev.azure.com/contoso',
    getCoreApi: mock.fn(() => Promise.resolve(coreApi)),
    getWorkItemTrackingApi: mock.fn(() =>
      Promise.resolve({
        getWorkItemTypes,
        getWorkItemTypeFieldsWithReferences,
      }),
    ),
  } as unknown as WebApi;

  return {
    connection,
    getProject,
    getTeams,
    getWorkItemTypes,
    getWorkItemTypeFieldsWithReferences,
    beginGetLocation,
  };
}

void describe('getProjectDetails unit', () => {
  void test('throws AzureDevOpsResourceNotFoundError when project is null', async () => {
    const { connection } = createConnection({ project: null });

    await assert.rejects(
      () => getProjectDetails(connection, { projectId: 'missing' }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void test('returns basic project details without fetching teams or work item types by default', async () => {
    const { connection, getTeams, getWorkItemTypes } = createConnection();

    const result = await getProjectDetails(connection, {
      projectId: 'test-project',
    });

    assert.strictEqual(result.id, 'project-id');
    assert.strictEqual(result.teams, undefined);
    assert.strictEqual(result.process, undefined);
    assert.strictEqual(getTeams.mock.callCount(), 0);
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 0);
  });

  void test('fetches project with includeCapabilities=true and passes expandTeamIdentity in the 5th argument slot', async () => {
    const { connection, getProject, getTeams } = createConnection({
      teams: mockTeams,
    });

    const result = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      expandTeamIdentity: true,
    });

    assert.deepStrictEqual(getProject.mock.calls[0]?.arguments, [
      'test-project',
      true,
    ]);
    assert.strictEqual(getTeams.mock.callCount(), 1);
    assert.deepStrictEqual(getTeams.mock.calls[0]?.arguments, [
      'test-project',
      undefined,
      undefined,
      undefined,
      true,
    ]);
    assert.deepStrictEqual(result.teams, mockTeams);
  });

  void test('fetches type-specific fields from workItemTrackingApi when includeFields is true', async () => {
    const getWorkItemTypeFieldsWithReferences =
      mock.fn<GetWorkItemTypeFieldsFn>((_projectId, witName) =>
        Promise.resolve(
          witName === 'User Story'
            ? [
                {
                  name: 'Story Points',
                  referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
                  type: 'Double',
                  isRequired: false,
                  isIdentity: false,
                  isPicklist: false,
                },
              ]
            : [
                {
                  name: 'Repro Steps',
                  referenceName: 'Microsoft.VSTS.TCM.ReproSteps',
                  type: 'Html',
                  isRequired: true,
                },
              ],
        ),
      );

    const { connection } = createConnection({
      getWorkItemTypeFieldsWithReferences,
    });

    const result = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
    });

    assert.strictEqual(getWorkItemTypeFieldsWithReferences.mock.callCount(), 2);
    assert.deepStrictEqual(
      getWorkItemTypeFieldsWithReferences.mock.calls.map(
        (call) => call.arguments,
      ),
      [
        ['test-project', 'User Story'],
        ['test-project', 'Bug'],
      ],
    );
    assert.strictEqual(result.process?.name, 'Agile');

    const storyFields = result.process?.workItemTypes?.[0].fields;
    assert.ok(storyFields);
    assert.strictEqual(storyFields.length, 1);
    assert.partialDeepStrictEqual(storyFields[0], {
      name: 'Story Points',
      referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
      type: 'double',
      required: false,
    });

    const bugFields = result.process?.workItemTypes?.[1].fields;
    assert.ok(bugFields);
    assert.strictEqual(bugFields.length, 1);
    assert.partialDeepStrictEqual(bugFields[0], {
      name: 'Repro Steps',
      referenceName: 'Microsoft.VSTS.TCM.ReproSteps',
      type: 'html',
      required: true,
    });

    assert.deepStrictEqual(
      result.process?.hierarchyInfo?.requirementBacklog?.workItemTypes,
      ['User Story', 'Bug'],
    );
  });

  void test('falls back to default Title/Description fields when fetching fields for a type fails', async () => {
    const stderrSpy = mock.method(process.stderr, 'write', () => true);
    try {
      const getWorkItemTypeFieldsWithReferences =
        mock.fn<GetWorkItemTypeFieldsFn>(() =>
          Promise.reject(new Error('permission denied')),
        );
      const { connection } = createConnection({
        getWorkItemTypeFieldsWithReferences,
      });

      const result = await getProjectDetails(connection, {
        projectId: 'test-project',
        includeProcess: true,
        includeWorkItemTypes: true,
        includeFields: true,
      });

      assert.deepStrictEqual(
        result.process?.workItemTypes?.[0].fields?.map((f) => f.name),
        ['Title', 'Description'],
      );
      assert.ok(stderrSpy.mock.callCount() >= 1);
    } finally {
      stderrSpy.mock.restore();
    }
  });

  void test('propagates AzureDevOpsError and wraps unexpected errors', async () => {
    const adoErrConn = {
      getCoreApi: mock.fn(() =>
        Promise.reject(new AzureDevOpsError('Custom error')),
      ),
    } as unknown as WebApi;

    await assert.rejects(
      () => getProjectDetails(adoErrConn, { projectId: 'test-project' }),
      AzureDevOpsError,
    );

    const genericConn = {
      getCoreApi: mock.fn(() => Promise.reject(new Error('Unexpected error'))),
    } as unknown as WebApi;

    await assert.rejects(
      () => getProjectDetails(genericConn, { projectId: 'test-project' }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.strictEqual(
          err.message,
          'Failed to get project details: Unexpected error',
        );
        return true;
      },
    );
  });

  void test('runs coreApi.getTeams and workItemTrackingApi.getWorkItemTypes concurrently after getProject resolves', async () => {
    const teamsDeferred = createDeferred<WebApiTeam[]>();
    const witDeferred = createDeferred<WorkItemType[]>();
    const teamsStarted = createDeferred<void>();
    const witStarted = createDeferred<void>();

    const getTeams = mock.fn<GetTeamsFn>(() => {
      teamsStarted.resolve();
      return teamsDeferred.promise;
    });
    const getWorkItemTypes = mock.fn<GetWorkItemTypesFn>(() => {
      witStarted.resolve();
      return witDeferred.promise;
    });

    const { connection } = createConnection({ getTeams, getWorkItemTypes });

    const pending = getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      includeProcess: true,
      includeWorkItemTypes: true,
    });

    // Both independent branches must start before either resolves
    await Promise.all([teamsStarted.promise, witStarted.promise]);
    assert.strictEqual(getTeams.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);

    teamsDeferred.resolve(mockTeams);
    witDeferred.resolve(mockWorkItemTypes);

    const result = await pending;
    assert.deepStrictEqual(result.teams, mockTeams);
    assert.strictEqual(result.process?.workItemTypes?.length, 2);
  });

  void test('does not start getTeams or getWorkItemTypes when project is not found', async () => {
    const { connection, getTeams, getWorkItemTypes } = createConnection({
      project: null,
    });

    await assert.rejects(
      () =>
        getProjectDetails(connection, {
          projectId: 'missing',
          includeTeams: true,
          includeProcess: true,
          includeWorkItemTypes: true,
          includeFields: true,
        }),
      AzureDevOpsResourceNotFoundError,
    );

    assert.strictEqual(getTeams.mock.callCount(), 0);
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 0);
  });

  void test('caches getWorkItemTypes, getWorkItemTypeFieldsWithReferences, and beginGetLocation within TTL while keeping getProject and getTeams fresh', async () => {
    const sessionCache = new BoundedLruMap<string, unknown>(64, {
      isExpired: (value: unknown) =>
        typeof value === 'object' &&
        value !== null &&
        'expiresAtMs' in value &&
        typeof (value as { readonly expiresAtMs?: unknown }).expiresAtMs ===
          'number' &&
        (value as { readonly expiresAtMs: number }).expiresAtMs <= Date.now(),
    });
    const beginGetLocation = mock.fn<BeginGetLocationFn>(() =>
      Promise.resolve({ maxVersion: '7.1' }),
    );
    const getWorkItemTypeFieldsWithReferences =
      mock.fn<GetWorkItemTypeFieldsFn>((_projectId, witName) =>
        Promise.resolve([
          {
            name: `${witName} Field`,
            referenceName: `Custom.${witName.replace(/\s+/g, '')}`,
            type: 'String',
            isRequired: true,
          },
        ]),
      );

    const { connection, getProject, getTeams, getWorkItemTypes } =
      createConnection({
        teams: mockTeams,
        beginGetLocation,
        getWorkItemTypeFieldsWithReferences,
      });

    const first = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      expandTeamIdentity: true,
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
      sessionCache,
      organizationKey: 'contoso',
    });

    const second = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      expandTeamIdentity: true,
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
      sessionCache,
      organizationKey: 'contoso',
    });

    assert.deepStrictEqual(second, first);
    assert.strictEqual(getProject.mock.callCount(), 2);
    assert.strictEqual(getTeams.mock.callCount(), 2);
    assert.strictEqual(beginGetLocation.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypeFieldsWithReferences.mock.callCount(), 2);
  });

  void test('caches Server 2019 (maxVersion < 6.0) expandIdentity=undefined probe without repeating beginGetLocation', async () => {
    const sessionCache = new Map<string, unknown>();
    const beginGetLocation = mock.fn<BeginGetLocationFn>(() =>
      Promise.resolve({ maxVersion: '5.0' }),
    );
    const { connection, getTeams } = createConnection({
      teams: mockTeams,
      beginGetLocation,
    });

    await getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      expandTeamIdentity: true,
      sessionCache,
      organizationKey: 'onprem-collection',
    });
    await getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      expandTeamIdentity: true,
      sessionCache,
      organizationKey: 'onprem-collection',
    });

    assert.strictEqual(beginGetLocation.mock.callCount(), 1);
    assert.strictEqual(getTeams.mock.callCount(), 2);
    assert.strictEqual(getTeams.mock.calls[0]?.arguments[4], undefined);
    assert.strictEqual(getTeams.mock.calls[1]?.arguments[4], undefined);
  });

  void test('refetches upstream metadata after cache entries expire past expiresAtMs', async () => {
    let nowMs = 1_000_000;
    const nowSpy = mock.method(Date, 'now', () => nowMs);
    try {
      const sessionCache = new Map<string, unknown>();
      const beginGetLocation = mock.fn<BeginGetLocationFn>(() =>
        Promise.resolve({ maxVersion: '7.1' }),
      );
      const getWorkItemTypeFieldsWithReferences =
        mock.fn<GetWorkItemTypeFieldsFn>(() =>
          Promise.resolve([
            {
              name: 'Priority',
              referenceName: 'Microsoft.VSTS.Common.Priority',
              type: 'Integer',
              isRequired: false,
            },
          ]),
        );
      const { connection, getWorkItemTypes } = createConnection({
        teams: mockTeams,
        beginGetLocation,
        getWorkItemTypeFieldsWithReferences,
      });

      const opts = {
        projectId: 'test-project',
        includeTeams: true,
        expandTeamIdentity: true,
        includeProcess: true,
        includeWorkItemTypes: true,
        includeFields: true,
        sessionCache,
        organizationKey: 'contoso',
      };

      await getProjectDetails(connection, opts);
      assert.strictEqual(beginGetLocation.mock.callCount(), 1);
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);
      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        2,
      );

      // Advance time past TTL
      nowMs += PROJECT_DETAILS_METADATA_CACHE_TTL_MS + 1;

      await getProjectDetails(connection, opts);
      assert.strictEqual(beginGetLocation.mock.callCount(), 2);
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);
      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        4,
      );

      // Within the refreshed TTL window, entries are cached again
      nowMs += 1_000;
      await getProjectDetails(connection, opts);
      assert.strictEqual(beginGetLocation.mock.callCount(), 2);
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);
      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        4,
      );
    } finally {
      nowSpy.mock.restore();
    }
  });

  void test('does not cache fallback fields on partial per-type failure and recovers on retry', async () => {
    const stderrSpy = mock.method(process.stderr, 'write', () => true);
    try {
      const sessionCache = new Map<string, unknown>();
      let failBug = true;
      const getWorkItemTypeFieldsWithReferences =
        mock.fn<GetWorkItemTypeFieldsFn>((_projectId, witName) => {
          if (witName === 'Bug' && failBug) {
            return Promise.reject(new Error('transient error'));
          }
          return Promise.resolve([
            {
              name: `${witName} Custom`,
              referenceName: `Custom.${witName.replace(/\s+/g, '')}`,
              type: 'String',
              isRequired: true,
            },
          ]);
        });

      const { connection } = createConnection({
        getWorkItemTypeFieldsWithReferences,
      });

      const opts = {
        projectId: 'test-project',
        includeProcess: true,
        includeWorkItemTypes: true,
        includeFields: true,
        sessionCache,
        organizationKey: 'contoso',
      };

      const first = await getProjectDetails(connection, opts);
      assert.deepStrictEqual(
        first.process?.workItemTypes?.[0].fields?.map((f) => f.name),
        ['User Story Custom'],
      );
      assert.deepStrictEqual(
        first.process?.workItemTypes?.[1].fields?.map((f) => f.name),
        ['Title', 'Description'],
      );
      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        2,
      );

      // Retry after Bug succeeds: User Story comes from cache, Bug is retried and cached
      failBug = false;
      const second = await getProjectDetails(connection, opts);
      assert.deepStrictEqual(
        second.process?.workItemTypes?.[0].fields?.map((f) => f.name),
        ['User Story Custom'],
      );
      assert.deepStrictEqual(
        second.process?.workItemTypes?.[1].fields?.map((f) => f.name),
        ['Bug Custom'],
      );
      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        3,
      );

      // Third call serves both from cache
      const third = await getProjectDetails(connection, opts);
      assert.deepStrictEqual(
        third.process?.workItemTypes?.[1].fields?.map((f) => f.name),
        ['Bug Custom'],
      );
      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        3,
      );
    } finally {
      stderrSpy.mock.restore();
    }
  });

  void test('omitting sessionCache preserves uncached behavior and mutating returned ProjectDetails does not corrupt cached entries', async () => {
    const getWorkItemTypeFieldsWithReferences =
      mock.fn<GetWorkItemTypeFieldsFn>(() =>
        Promise.resolve([
          {
            name: 'Story Points',
            referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
            type: 'Double',
            isRequired: false,
          },
        ]),
      );
    const { connection, getWorkItemTypes } = createConnection({
      getWorkItemTypeFieldsWithReferences,
    });

    // Direct calls without sessionCache remain uncached
    await getProjectDetails(connection, {
      projectId: 'test-project',
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
    });
    await getProjectDetails(connection, {
      projectId: 'test-project',
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
    });
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);
    assert.strictEqual(getWorkItemTypeFieldsWithReferences.mock.callCount(), 4);

    // Cached calls return defensive copies
    const sessionCache = new Map<string, unknown>();
    const first = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
      sessionCache,
      organizationKey: 'contoso',
    });

    // Mutate returned arrays and objects
    first.process?.workItemTypes?.push({
      name: 'Injected',
      referenceName: 'Injected.Ref',
      isDisabled: true,
    });
    const firstWit = first.process?.workItemTypes?.[0];
    assert.ok(firstWit);
    firstWit.name = 'Mutated Name';
    firstWit.states?.push({ name: 'Mutated', stateCategory: 'Proposed' });
    const firstField = firstWit.fields?.[0];
    assert.ok(firstField);
    firstField.name = 'Mutated Field';
    firstWit.fields?.push({
      name: 'Extra',
      referenceName: 'Custom.Extra',
      type: 'string',
    });

    const second = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
      sessionCache,
      organizationKey: 'contoso',
    });

    assert.strictEqual(second.process?.workItemTypes?.length, 2);
    assert.strictEqual(second.process?.workItemTypes?.[0].name, 'User Story');
    assert.strictEqual(second.process?.workItemTypes?.[0].states?.length, 4);
    assert.strictEqual(second.process?.workItemTypes?.[0].fields?.length, 1);
    assert.strictEqual(
      second.process?.workItemTypes?.[0].fields?.[0].name,
      'Story Points',
    );
  });

  void test('partitions cached metadata by normalized organizationKey and projectId', async () => {
    const sessionCache = new Map<string, unknown>();
    const { connection, getWorkItemTypes } = createConnection();

    await getProjectDetails(connection, {
      projectId: 'Project-A',
      includeProcess: true,
      includeWorkItemTypes: true,
      sessionCache,
      organizationKey: ' Org-One ',
    });
    // Same org & project with different casing/whitespace -> cache hit
    await getProjectDetails(connection, {
      projectId: 'project-a',
      includeProcess: true,
      includeWorkItemTypes: true,
      sessionCache,
      organizationKey: 'org-one',
    });
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);

    // Different org -> cache miss
    await getProjectDetails(connection, {
      projectId: 'project-a',
      includeProcess: true,
      includeWorkItemTypes: true,
      sessionCache,
      organizationKey: 'org-two',
    });
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);

    // Different project -> cache miss
    await getProjectDetails(connection, {
      projectId: 'project-b',
      includeProcess: true,
      includeWorkItemTypes: true,
      sessionCache,
      organizationKey: 'org-one',
    });
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 3);
  });

  void test('get_project_details tool handler forwards sharedMetadataCache ?? sessionCache and normalized organizationKey', async () => {
    const tool = projectsFeature.tools.find(
      (t) => t.name === 'get_project_details',
    );
    assert.ok(tool);

    const sharedStore = new Map<string, unknown>();
    const sharedMetadataCache: SharedMetadataCacheHandle = {
      get: (key) => sharedStore.get(key),
      set: (key, value) => {
        sharedStore.set(key, value);
      },
      delete: (key) => sharedStore.delete(key),
    };
    const sessionCache = new Map<string, unknown>();

    const { connection, getWorkItemTypes } = createConnection();

    const ctxWithShared = {
      baseUrls: { organization: 'ContosoOrg' },
      sharedMetadataCache,
      sessionCache,
      getWebApi: mock.fn(() => Promise.resolve(connection)),
      resolveProjectId: mock.fn((explicit?: string) => explicit ?? 'Demo'),
    } as unknown as ToolContext;

    await tool.execute(ctxWithShared, {
      projectId: 'Demo',
      includeProcess: true,
      includeWorkItemTypes: true,
    });
    await tool.execute(ctxWithShared, {
      projectId: 'Demo',
      includeProcess: true,
      includeWorkItemTypes: true,
    });

    // sharedMetadataCache preferred over sessionCache
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);
    assert.strictEqual(sessionCache.size, 0);
    const sharedKeys = [...sharedStore.keys()];
    assert.ok(
      sharedKeys.some((key) => key.includes(':contosoorg\0demo')),
      `Expected normalized org key in sharedMetadataCache, got ${JSON.stringify(sharedKeys)}`,
    );

    // Fallback to sessionCache when sharedMetadataCache is undefined, using trimmed organizationId override
    const ctxWithSessionOnly = {
      baseUrls: { organization: 'ContosoOrg' },
      sessionCache,
      getWebApi: mock.fn(() => Promise.resolve(connection)),
      resolveProjectId: mock.fn((explicit?: string) => explicit ?? 'Demo'),
    } as unknown as ToolContext;

    await tool.execute(ctxWithSessionOnly, {
      projectId: 'Demo',
      organizationId: ' AlternateOrg ',
      includeProcess: true,
      includeWorkItemTypes: true,
    });
    await tool.execute(ctxWithSessionOnly, {
      projectId: 'Demo',
      organizationId: 'alternateorg',
      includeProcess: true,
      includeWorkItemTypes: true,
    });

    assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);
    const sessionKeys = [...sessionCache.keys()];
    assert.ok(
      sessionKeys.some((key) => key.includes(':alternateorg\0demo')),
      `Expected normalized organizationId key in sessionCache, got ${JSON.stringify(sessionKeys)}`,
    );
  });
});
