import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, mock, test } from 'node:test';
import type { Mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type {
  TeamProject,
  WebApiTeam,
} from 'azure-devops-node-api/interfaces/CoreInterfaces.js';
import type {
  WorkItemField,
  WorkItemType,
} from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import { getProjectDetails } from './feature.ts';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';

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

type GetFieldsFn = (projectId: string) => Promise<WorkItemField[]>;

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
  fields?: WorkItemField[];
  getFields?: Mock<GetFieldsFn> | null;
  getWorkItemTypeFieldsWithReferences?: Mock<GetWorkItemTypeFieldsFn>;
}) {
  const getProject = mock.fn((_projectId: string, _includeCaps?: boolean) =>
    Promise.resolve(
      overrides && 'project' in overrides ? overrides.project : mockProject,
    ),
  );
  const getTeams = mock.fn(
    (
      _projectId: string,
      _mine?: boolean,
      _top?: number,
      _skip?: number,
      _expandTeamIdentity?: boolean,
    ) => Promise.resolve(overrides?.teams ?? []),
  );
  const getWorkItemTypes = mock.fn((_projectId: string) =>
    Promise.resolve(overrides?.workItemTypes ?? mockWorkItemTypes),
  );
  const getFields: Mock<GetFieldsFn> | undefined =
    overrides?.getFields === null
      ? undefined
      : (overrides?.getFields ??
        (overrides?.fields !== undefined
          ? mock.fn<GetFieldsFn>(() => Promise.resolve(overrides.fields ?? []))
          : undefined));
  const getWorkItemTypeFieldsWithReferences: Mock<GetWorkItemTypeFieldsFn> =
    overrides?.getWorkItemTypeFieldsWithReferences ??
    mock.fn<GetWorkItemTypeFieldsFn>(() => Promise.resolve([]));

  const connection = {
    getCoreApi: mock.fn(() => Promise.resolve({ getProject, getTeams })),
    getWorkItemTrackingApi: mock.fn(() =>
      Promise.resolve({
        getWorkItemTypes,
        ...(getFields ? { getFields } : {}),
        getWorkItemTypeFieldsWithReferences,
      }),
    ),
  } as unknown as WebApi;

  return {
    connection,
    getProject,
    getTeams,
    getWorkItemTypes,
    getFields,
    getWorkItemTypeFieldsWithReferences,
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

    const storyFields = result.process?.workItemTypes?.[0]?.fields;
    assert.ok(storyFields);
    assert.strictEqual(storyFields.length, 1);
    assert.partialDeepStrictEqual(storyFields[0], {
      name: 'Story Points',
      referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
      type: 'double',
      required: false,
    });

    const bugFields = result.process?.workItemTypes?.[1]?.fields;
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
        result.process?.workItemTypes?.[0]?.fields?.map((f) => f.name),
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

  void test('starts getTeams, getWorkItemTypes, and getFields concurrently after getProject resolves', async () => {
    const projectDeferred = createDeferred<TeamProject>();
    const teamsDeferred = createDeferred<WebApiTeam[]>();
    const witDeferred = createDeferred<WorkItemType[]>();
    const fieldsDeferred = createDeferred<WorkItemField[]>();

    const getProject = mock.fn(() => projectDeferred.promise);
    const getTeams = mock.fn(() => teamsDeferred.promise);
    const getWorkItemTypes = mock.fn(() => witDeferred.promise);
    const getFields = mock.fn(() => fieldsDeferred.promise);
    const getWorkItemTypeFieldsWithReferences = mock.fn(() =>
      Promise.resolve([]),
    );

    const connection = {
      getCoreApi: mock.fn(() => Promise.resolve({ getProject, getTeams })),
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemTypes,
          getFields,
          getWorkItemTypeFieldsWithReferences,
        }),
      ),
    } as unknown as WebApi;

    const pendingResult = getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
    });

    // Wait for microtasks so getProject is invoked
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
    assert.strictEqual(getProject.mock.callCount(), 1);
    assert.strictEqual(getTeams.mock.callCount(), 0);
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 0);
    assert.strictEqual(getFields.mock.callCount(), 0);

    // Resolve getProject; teams, workItemTypes, and fields should all start concurrently
    projectDeferred.resolve(mockProject);
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    assert.strictEqual(getTeams.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);
    assert.strictEqual(getFields.mock.callCount(), 1);

    // Resolve all Wave 2 calls
    teamsDeferred.resolve(mockTeams);
    witDeferred.resolve([
      {
        name: 'User Story',
        referenceName: 'Microsoft.VSTS.WorkItemTypes.UserStory',
        fieldInstances: [
          {
            name: 'Title',
            referenceName: 'System.Title',
            alwaysRequired: true,
          },
        ],
      },
    ]);
    fieldsDeferred.resolve([
      {
        name: 'Title',
        referenceName: 'System.Title',
        type: 0,
        isIdentity: false,
        isPicklist: false,
        description: 'Work item title',
      },
    ]);

    const result = await pendingResult;
    assert.deepStrictEqual(result.teams, mockTeams);
    assert.strictEqual(getWorkItemTypeFieldsWithReferences.mock.callCount(), 0);
    assert.strictEqual(result.process?.workItemTypes?.[0]?.fields?.length, 1);
  });

  void test('joins embedded fieldInstances and fields with bulk getFields without per-type calls', async () => {
    const embeddedTypes: WorkItemType[] = [
      {
        name: 'User Story',
        referenceName: 'Microsoft.VSTS.WorkItemTypes.UserStory',
        fieldInstances: [
          {
            name: 'Title',
            referenceName: 'system.title',
            alwaysRequired: true,
          },
          {
            name: 'Assigned To',
            referenceName: 'System.AssignedTo',
            alwaysRequired: false,
          },
        ],
      },
      {
        name: 'Bug',
        referenceName: 'Microsoft.VSTS.WorkItemTypes.Bug',
        fields: [
          {
            name: 'Story Points',
            referenceName: 'microsoft.vsts.scheduling.storypoints',
            alwaysRequired: false,
          },
          {
            name: 'Category',
            referenceName: 'Custom.Category',
            alwaysRequired: true,
          },
        ],
      },
    ];

    const bulkFields: WorkItemField[] = [
      {
        name: 'Title',
        referenceName: 'System.Title',
        type: 0,
        isIdentity: false,
        isPicklist: false,
        description: 'Summary of the work item',
      },
      {
        name: 'Assigned To',
        referenceName: 'System.AssignedTo',
        type: 10,
        isIdentity: true,
        isPicklist: false,
        description: 'Person responsible for the item',
      },
      {
        name: 'Story Points',
        referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
        type: 7,
        isIdentity: false,
        isPicklist: false,
        description: 'Relative effort estimate',
      },
      {
        name: 'Category',
        referenceName: 'Custom.Category',
        type: 11,
        isIdentity: false,
        isPicklist: true,
        description: 'Picklist category',
      },
    ];

    const { connection, getFields, getWorkItemTypeFieldsWithReferences } =
      createConnection({
        workItemTypes: embeddedTypes,
        fields: bulkFields,
      });

    const result = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
    });

    assert.strictEqual(getFields?.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypeFieldsWithReferences.mock.callCount(), 0);

    assert.deepStrictEqual(result.process?.workItemTypes?.[0]?.fields, [
      {
        name: 'Title',
        referenceName: 'system.title',
        type: 'string',
        required: true,
        isIdentity: false,
        isPicklist: false,
        description: 'Summary of the work item',
      },
      {
        name: 'Assigned To',
        referenceName: 'System.AssignedTo',
        type: 'identity',
        required: false,
        isIdentity: true,
        isPicklist: false,
        description: 'Person responsible for the item',
      },
    ]);

    assert.deepStrictEqual(result.process?.workItemTypes?.[1]?.fields, [
      {
        name: 'Story Points',
        referenceName: 'microsoft.vsts.scheduling.storypoints',
        type: 'double',
        required: false,
        isIdentity: false,
        isPicklist: false,
        description: 'Relative effort estimate',
      },
      {
        name: 'Category',
        referenceName: 'Custom.Category',
        type: 'pickliststring',
        required: true,
        isIdentity: false,
        isPicklist: true,
        description: 'Picklist category',
      },
    ]);
  });

  void test('normalizes both numeric FieldType enum values and string type names to lowercase', async () => {
    const typeCases: {
      refName: string;
      rawType: number | string;
      expected: string;
    }[] = [
      { refName: 'T.String', rawType: 0, expected: 'string' },
      { refName: 'T.Integer', rawType: 1, expected: 'integer' },
      { refName: 'T.DateTime', rawType: 2, expected: 'datetime' },
      { refName: 'T.PlainText', rawType: 3, expected: 'plaintext' },
      { refName: 'T.Html', rawType: 4, expected: 'html' },
      { refName: 'T.TreePath', rawType: 5, expected: 'treepath' },
      { refName: 'T.History', rawType: 6, expected: 'history' },
      { refName: 'T.DoubleNum', rawType: 7, expected: 'double' },
      { refName: 'T.DoubleStr', rawType: 'Double', expected: 'double' },
      { refName: 'T.Guid', rawType: 8, expected: 'guid' },
      { refName: 'T.Boolean', rawType: 9, expected: 'boolean' },
      { refName: 'T.Identity', rawType: 10, expected: 'identity' },
      { refName: 'T.PicklistString', rawType: 11, expected: 'pickliststring' },
      {
        refName: 'T.PicklistInteger',
        rawType: 12,
        expected: 'picklistinteger',
      },
      { refName: 'T.PicklistDouble', rawType: 13, expected: 'picklistdouble' },
      { refName: 'T.HtmlStr', rawType: 'Html', expected: 'html' },
    ];

    const workItemTypes: WorkItemType[] = [
      {
        name: 'User Story',
        referenceName: 'Microsoft.VSTS.WorkItemTypes.UserStory',
        fieldInstances: typeCases.map((tc) => ({
          name: tc.refName,
          referenceName: tc.refName,
          alwaysRequired: false,
        })),
      },
    ];

    const bulkFields = typeCases.map((tc) => ({
      name: tc.refName,
      referenceName: tc.refName,
      type: tc.rawType,
    })) as unknown as WorkItemField[];

    const { connection } = createConnection({
      workItemTypes,
      fields: bulkFields,
    });

    const result = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
    });

    const mappedFields = result.process?.workItemTypes?.[0]?.fields ?? [];
    assert.strictEqual(mappedFields.length, typeCases.length);
    for (let i = 0; i < typeCases.length; i += 1) {
      assert.strictEqual(mappedFields[i]?.type, typeCases[i]?.expected);
    }
  });

  void test('degrades gracefully when getFields fails and falls back only for types missing embedded fields', async () => {
    const stderrSpy = mock.method(process.stderr, 'write', () => true);
    try {
      const mixedTypes: WorkItemType[] = [
        {
          name: 'User Story',
          referenceName: 'Microsoft.VSTS.WorkItemTypes.UserStory',
          fieldInstances: [
            {
              name: 'Title',
              referenceName: 'System.Title',
              alwaysRequired: true,
              helpText: 'Short summary',
            },
          ],
        },
        {
          name: 'Bug',
          referenceName: 'Microsoft.VSTS.WorkItemTypes.Bug',
          fieldInstances: [],
        },
      ];

      const getFields = mock.fn<GetFieldsFn>(() =>
        Promise.reject(new Error('fields endpoint unavailable')),
      );
      const getWorkItemTypeFieldsWithReferences =
        mock.fn<GetWorkItemTypeFieldsFn>(() =>
          Promise.resolve([
            {
              name: 'Repro Steps',
              referenceName: 'Microsoft.VSTS.TCM.ReproSteps',
              type: 4,
              alwaysRequired: true,
            },
          ]),
        );

      const { connection } = createConnection({
        workItemTypes: mixedTypes,
        getFields,
        getWorkItemTypeFieldsWithReferences,
      });

      const result = await getProjectDetails(connection, {
        projectId: 'test-project',
        includeProcess: true,
        includeWorkItemTypes: true,
        includeFields: true,
      });

      assert.strictEqual(getFields.mock.callCount(), 1);
      // Only Bug lacked embedded fields, so only 1 fallback request should be issued
      assert.strictEqual(
        getWorkItemTypeFieldsWithReferences.mock.callCount(),
        1,
      );
      assert.deepStrictEqual(
        getWorkItemTypeFieldsWithReferences.mock.calls[0]?.arguments,
        ['test-project', 'Bug'],
      );

      assert.deepStrictEqual(result.process?.workItemTypes?.[0]?.fields, [
        {
          name: 'Title',
          referenceName: 'System.Title',
          type: 'string',
          required: true,
          isIdentity: false,
          isPicklist: false,
          description: 'Short summary',
        },
      ]);
      assert.deepStrictEqual(result.process?.workItemTypes?.[1]?.fields, [
        {
          name: 'Repro Steps',
          referenceName: 'Microsoft.VSTS.TCM.ReproSteps',
          type: 'html',
          required: true,
          isIdentity: false,
          isPicklist: false,
          description: undefined,
        },
      ]);
      assert.ok(stderrSpy.mock.callCount() >= 1);
    } finally {
      stderrSpy.mock.restore();
    }
  });

  void test('benchmark: completes 30 mocked work item types in 2 waves with 1 getFields call and 0 per-type calls', async () => {
    const delayMs = 50;
    const typeCount = 30;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      });

    const manyTypes: WorkItemType[] = Array.from(
      { length: typeCount },
      (_, idx) => ({
        name: `WorkItemType ${idx + 1}`,
        referenceName: `Custom.WorkItemType${idx + 1}`,
        description: `Description ${idx + 1}`,
        fieldInstances: [
          {
            name: 'Title',
            referenceName: 'System.Title',
            alwaysRequired: true,
          },
          {
            name: 'Story Points',
            referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
            alwaysRequired: false,
          },
        ],
      }),
    );

    const bulkFields: WorkItemField[] = [
      {
        name: 'Title',
        referenceName: 'System.Title',
        type: 0,
        isIdentity: false,
        isPicklist: false,
        description: 'Work item title',
      },
      {
        name: 'Story Points',
        referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
        type: 7,
        isIdentity: false,
        isPicklist: false,
        description: 'Effort estimate',
      },
    ];

    const getProject = mock.fn(async () => {
      await sleep(delayMs);
      return mockProject;
    });
    const getTeams = mock.fn(async () => {
      await sleep(delayMs);
      return mockTeams;
    });
    const getWorkItemTypes = mock.fn(async () => {
      await sleep(delayMs);
      return manyTypes;
    });
    const getFields = mock.fn(async () => {
      await sleep(delayMs);
      return bulkFields;
    });
    const getWorkItemTypeFieldsWithReferences = mock.fn(async () => {
      await sleep(delayMs);
      return [];
    });

    const connection = {
      getCoreApi: mock.fn(() => Promise.resolve({ getProject, getTeams })),
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemTypes,
          getFields,
          getWorkItemTypeFieldsWithReferences,
        }),
      ),
    } as unknown as WebApi;

    const start = performance.now();
    const result = await getProjectDetails(connection, {
      projectId: 'test-project',
      includeTeams: true,
      includeProcess: true,
      includeWorkItemTypes: true,
      includeFields: true,
    });
    const elapsedMs = performance.now() - start;

    assert.strictEqual(getProject.mock.callCount(), 1);
    assert.strictEqual(getTeams.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);
    assert.strictEqual(getFields.mock.callCount(), 1);
    assert.strictEqual(getWorkItemTypeFieldsWithReferences.mock.callCount(), 0);
    assert.strictEqual(result.process?.workItemTypes?.length, typeCount);
    assert.strictEqual(result.process?.workItemTypes?.[0]?.fields?.length, 2);
    assert.strictEqual(
      result.process?.workItemTypes?.[0]?.fields?.[1]?.type,
      'double',
    );
    // 2 waves * 50ms ≈ 100ms, well below the O(N) 8-wave baseline (~400ms)
    assert.ok(
      elapsedMs < 250,
      `Expected constant 2-wave latency (< 250ms), got ${elapsedMs.toFixed(1)}ms`,
    );
  });
});
