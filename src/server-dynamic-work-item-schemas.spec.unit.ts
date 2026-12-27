import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ListRootsRequestSchema,
  ListToolsResultSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { WebApi } from 'azure-devops-node-api';
import { createAzureDevOpsServer } from './server.ts';
import { AuthenticationMethod } from './shared/auth/index.ts';

const AGILE_STORY_XML = `<FORM>
  <WebLayout>
    <SystemControls>
      <Control FieldName="System.Title" Type="FieldControl" />
      <Control FieldName="System.State" Type="FieldControl" />
      <Control FieldName="System.AssignedTo" Type="FieldControl" />
    </SystemControls>
    <Page Label="Details">
      <Section>
        <Group Label="Planning">
          <Control FieldName="Microsoft.VSTS.Scheduling.StoryPoints" Type="FieldControl" />
          <Control FieldName="Microsoft.VSTS.Common.Priority" Type="FieldControl" />
          <Control FieldName="Custom.ReleaseTrack" Type="FieldControl" />
        </Group>
        <Control FieldName="System.BoardColumn" Type="FieldControl" Visible="false" />
      </Section>
    </Page>
  </WebLayout>
</FORM>`;

const SCRUM_PBI_XML = `<FORM>
  <WebLayout>
    <SystemControls>
      <Control FieldName="System.Title" Type="FieldControl" />
      <Control FieldName="System.State" Type="FieldControl" />
    </SystemControls>
    <Page Label="Details">
      <Section>
        <Group Label="Scrum">
          <Control FieldName="Microsoft.VSTS.Scheduling.Effort" Type="FieldControl" />
          <Control FieldName="Custom.ScrumRisk" Type="FieldControl" />
        </Group>
      </Section>
    </Page>
  </WebLayout>
</FORM>`;

async function connectPair(
  server: ReturnType<typeof createAzureDevOpsServer>,
  options: { withRoots?: boolean } = {},
) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client(
    { name: 'dynamic-schema-test-client', version: '1.0.0' },
    options.withRoots
      ? { capabilities: { roots: { listChanged: true } } }
      : undefined,
  );
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

void describe('Dynamic process-aware work item outputSchema in tools/list', () => {
  const baseConfig = {
    organizationUrl: 'https://dev.azure.com/contoso',
    authMethod: AuthenticationMethod.PersonalAccessToken,
    personalAccessToken: 'test-pat',
    defaultProject: 'AgileProject',
    toolsets: ['work-items', 'projects'] as const,
  };

  void it('synthesizes live dynamic outputSchema, excludes hidden fields, caches per session, and pre-warms get_work_item form-layout cache', async () => {
    const getWorkItemTypes = mock.fn(() =>
      Promise.resolve([
        {
          name: 'User Story',
          xmlForm: AGILE_STORY_XML,
          fieldInstances: [
            {
              referenceName: 'System.State',
              name: 'State',
              allowedValues: ['New', 'Active', 'Resolved', 'Closed'],
            },
            {
              referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
              name: 'Story Points',
            },
            {
              referenceName: 'Custom.ReleaseTrack',
              name: 'Release Track',
              allowedValues: ['Alpha', 'Beta', 'GA'],
            },
            {
              referenceName: 'WEF_123_Kanban.Column',
              name: 'Kanban Column',
            },
          ],
        },
      ]),
    );
    const getFields = mock.fn(() =>
      Promise.resolve([
        { referenceName: 'System.Title', name: 'Title', type: 0 },
        { referenceName: 'System.State', name: 'State', type: 0 },
        { referenceName: 'System.AssignedTo', name: 'Assigned To', type: 10 },
        {
          referenceName: 'Microsoft.VSTS.Scheduling.StoryPoints',
          name: 'Story Points',
          type: 7,
        },
        {
          referenceName: 'Microsoft.VSTS.Common.Priority',
          name: 'Priority',
          type: 1,
        },
        {
          referenceName: 'Custom.ReleaseTrack',
          name: 'Release Track',
          type: 11,
        },
      ]),
    );
    const getWorkItemType = mock.fn(() =>
      Promise.reject(
        new Error('getWorkItemType should not be called when pre-warmed'),
      ),
    );
    const getWorkItem = mock.fn(() =>
      Promise.resolve({
        id: 101,
        rev: 2,
        fields: {
          'System.Id': 101,
          'System.TeamProject': 'AgileProject',
          'System.WorkItemType': 'User Story',
          'System.Title': 'Dynamic schema story',
          'System.State': 'Active',
          'Microsoft.VSTS.Scheduling.StoryPoints': 5,
          'Custom.ReleaseTrack': 'GA',
          'System.BoardColumn': 'Doing',
          'WEF_123_Kanban.Column': 'Active',
          'System.Watermark': 999,
        },
      }),
    );

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItemTypes,
          getFields,
          getWorkItemType,
          getWorkItem,
        }),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(baseConfig, {
      webApiFactory: () => Promise.resolve(mockWebApi),
    });
    const pair = await connectPair(server);
    try {
      assert.deepStrictEqual(pair.client.getServerCapabilities()?.tools, {
        listChanged: true,
      });

      const listed = ListToolsResultSchema.parse(await pair.client.listTools());
      const getWorkItemTool = listed.tools.find(
        (t) => t.name === 'get_work_item',
      );
      assert.ok(getWorkItemTool?.outputSchema);

      const fieldsSchema = (
        getWorkItemTool.outputSchema as unknown as {
          properties: {
            fields: {
              type: string;
              additionalProperties: boolean;
              properties: Record<
                string,
                {
                  title: string;
                  type?: readonly string[];
                  examples?: readonly string[];
                }
              >;
            };
          };
        }
      ).properties.fields;

      assert.deepStrictEqual(fieldsSchema.type, ['object', 'null']);
      assert.strictEqual(fieldsSchema.additionalProperties, true);
      assert.deepStrictEqual(
        fieldsSchema.properties['Microsoft.VSTS.Scheduling.StoryPoints']?.type,
        ['number', 'null'],
      );
      assert.strictEqual(
        fieldsSchema.properties['Custom.ReleaseTrack']?.title,
        'Release Track',
      );
      assert.deepStrictEqual(
        fieldsSchema.properties['Custom.ReleaseTrack']?.examples,
        ['Alpha', 'Beta', 'GA'],
      );
      // Hidden and internal fields must not appear
      assert.strictEqual(
        Object.hasOwn(fieldsSchema.properties, 'System.BoardColumn'),
        false,
      );
      assert.strictEqual(
        Object.hasOwn(fieldsSchema.properties, 'WEF_123_Kanban.Column'),
        false,
      );
      assert.strictEqual(
        Object.hasOwn(fieldsSchema.properties, 'System.Watermark'),
        false,
      );

      // Second tools/list call hits sessionCache (still only 1 getWorkItemTypes call)
      await pair.client.listTools();
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);

      // Calling get_work_item uses the pre-warmed form-layout cache (0 getWorkItemType calls!)
      const wiRes = await pair.client.callTool({
        name: 'get_work_item',
        arguments: { workItemId: 101 },
      });
      assert.strictEqual(getWorkItemType.mock.callCount(), 0);
      const structured = wiRes.structuredContent as {
        fields: Record<string, unknown>;
        hiddenFieldCount: number;
        hiddenFieldNames: string[];
      };
      assert.strictEqual(structured.fields['Custom.ReleaseTrack'], 'GA');
      assert.strictEqual(structured.hiddenFieldCount, 3);
      assert.ok(structured.hiddenFieldNames.includes('System.BoardColumn'));
      assert.ok(structured.hiddenFieldNames.includes('WEF_123_Kanban.Column'));
      assert.ok(structured.hiddenFieldNames.includes('System.Watermark'));
    } finally {
      await pair.close();
    }
  });

  void it('proceeds cleanly when getFields fails and falls back to static schema on getWorkItemTypes error without re-stalling', async () => {
    // 1. getFields fails, getWorkItemTypes succeeds
    const partialWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({
          getWorkItemTypes: () =>
            Promise.resolve([{ name: 'User Story', xmlForm: AGILE_STORY_XML }]),
          getFields: () => Promise.reject(new Error('403 Forbidden')),
        }),
    } as unknown as WebApi;

    const partialServer = createAzureDevOpsServer(baseConfig, {
      webApiFactory: () => Promise.resolve(partialWebApi),
    });
    const partialPair = await connectPair(partialServer);
    try {
      const listed = ListToolsResultSchema.parse(
        await partialPair.client.listTools(),
      );
      const gwi = listed.tools.find((t) => t.name === 'get_work_item');
      assert.ok(gwi?.outputSchema);
      const props = (
        gwi.outputSchema as unknown as {
          properties: { fields: { properties?: Record<string, unknown> } };
        }
      ).properties.fields.properties;
      assert.ok(props && Object.hasOwn(props, 'Custom.ReleaseTrack'));
    } finally {
      await partialPair.close();
    }

    // 2. getWorkItemTypes fails -> falls back to static schema and caches fallback
    const failingGetTypes = mock.fn(() =>
      Promise.reject(new Error('403 Forbidden')),
    );
    const failingWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({ getWorkItemTypes: failingGetTypes }),
    } as unknown as WebApi;

    const failingServer = createAzureDevOpsServer(baseConfig, {
      webApiFactory: () => Promise.resolve(failingWebApi),
    });
    const failingPair = await connectPair(failingServer);
    try {
      const first = ListToolsResultSchema.parse(
        await failingPair.client.listTools(),
      );
      const second = ListToolsResultSchema.parse(
        await failingPair.client.listTools(),
      );
      assert.strictEqual(failingGetTypes.mock.callCount(), 1);
      const firstGwi = first.tools.find((t) => t.name === 'get_work_item');
      assert.ok(firstGwi?.outputSchema);
      const fieldsSchema = (
        firstGwi.outputSchema as unknown as {
          properties: { fields: Record<string, unknown> };
        }
      ).properties.fields;
      assert.strictEqual(Object.hasOwn(fieldsSchema, 'properties'), false);
      assert.deepStrictEqual(first, second);
    } finally {
      await failingPair.close();
    }
  });

  void it('skips getWorkItemTypes when dynamicWorkItemSchemas is false or when no project is known', async () => {
    const webApiFactory = mock.fn((): Promise<WebApi> =>
      Promise.reject(new Error('Should not connect')),
    );

    const disabledServer = createAzureDevOpsServer(
      { ...baseConfig, dynamicWorkItemSchemas: false },
      { webApiFactory },
    );
    const disabledPair = await connectPair(disabledServer);
    try {
      const listed = ListToolsResultSchema.parse(
        await disabledPair.client.listTools(),
      );
      assert.ok(listed.tools.length > 0);
      assert.strictEqual(webApiFactory.mock.callCount(), 0);
    } finally {
      await disabledPair.close();
    }

    const noProjectServer = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['work-items'],
      },
      { webApiFactory },
    );
    const noProjectPair = await connectPair(noProjectServer);
    try {
      const listed = ListToolsResultSchema.parse(
        await noProjectPair.client.listTools(),
      );
      assert.ok(listed.tools.length > 0);
      assert.strictEqual(webApiFactory.mock.callCount(), 0);
    } finally {
      await noProjectPair.close();
    }
  });

  void it('invalidates dynamic schema cache and emits notifications/tools/list_changed when roots/list_changed switches project', async () => {
    let activeRoot = 'file:///workspace/agile-repo';

    const getWorkItemTypes = mock.fn((project: string) =>
      Promise.resolve(
        project === 'AgileProject'
          ? [{ name: 'User Story', xmlForm: AGILE_STORY_XML }]
          : [{ name: 'Product Backlog Item', xmlForm: SCRUM_PBI_XML }],
      ),
    );
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () => Promise.resolve({ getWorkItemTypes }),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['work-items'],
      },
      {
        webApiFactory: () => Promise.resolve(mockWebApi),
        detectGitRemote: (cwd: string) =>
          cwd.includes('agile-repo')
            ? {
                orgUrl: 'https://dev.azure.com/contoso',
                project: 'AgileProject',
                repository: 'agile-repo',
                isCloud: true,
              }
            : {
                orgUrl: 'https://dev.azure.com/contoso',
                project: 'ScrumProject',
                repository: 'scrum-repo',
                isCloud: true,
              },
      },
    );

    const pair = await connectPair(server, { withRoots: true });
    let listChangedCount = 0;
    pair.client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: activeRoot }],
    }));
    pair.client.setNotificationHandler(
      ToolListChangedNotificationSchema,
      () => {
        listChangedCount += 1;
      },
    );

    try {
      const agileList = ListToolsResultSchema.parse(
        await pair.client.listTools(),
      );
      const agileGwi = agileList.tools.find((t) => t.name === 'get_work_item');
      assert.ok(agileGwi?.outputSchema);
      const agileProps = (
        agileGwi.outputSchema as unknown as {
          properties: { fields: { properties: Record<string, unknown> } };
        }
      ).properties.fields.properties;
      assert.ok(Object.hasOwn(agileProps, 'Custom.ReleaseTrack'));
      assert.strictEqual(Object.hasOwn(agileProps, 'Custom.ScrumRisk'), false);

      // Switch workspace root and send notifications/roots/list_changed
      activeRoot = 'file:///workspace/scrum-repo';
      await pair.client.sendRootsListChanged();
      await delay(30);
      assert.strictEqual(listChangedCount, 1);

      const scrumList = ListToolsResultSchema.parse(
        await pair.client.listTools(),
      );
      const scrumGwi = scrumList.tools.find((t) => t.name === 'get_work_item');
      assert.ok(scrumGwi?.outputSchema);
      const scrumProps = (
        scrumGwi.outputSchema as unknown as {
          properties: { fields: { properties: Record<string, unknown> } };
        }
      ).properties.fields.properties;
      assert.ok(Object.hasOwn(scrumProps, 'Custom.ScrumRisk'));
      assert.strictEqual(
        Object.hasOwn(scrumProps, 'Custom.ReleaseTrack'),
        false,
      );
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);
    } finally {
      await pair.close();
    }
  });

  void it('does not poison workspace hint or dynamic tools cache when roots/list_changed fires while listRoots or getWorkItemTypes is in flight', async () => {
    let activeRoot = 'file:///workspace/agile-repo';
    let firstListRootsStartedResolve!: () => void;
    const firstListRootsStarted = new Promise<void>((resolve) => {
      firstListRootsStartedResolve = resolve;
    });
    let releaseFirstListRoots!: () => void;
    const firstListRootsGate = new Promise<void>((resolve) => {
      releaseFirstListRoots = resolve;
    });
    let listRootsCalls = 0;

    let secondWitStartedResolve!: () => void;
    const secondWitStarted = new Promise<void>((resolve) => {
      secondWitStartedResolve = resolve;
    });
    let releaseSecondWit!: () => void;
    const secondWitGate = new Promise<void>((resolve) => {
      releaseSecondWit = resolve;
    });
    let witCallCount = 0;

    const getWorkItemTypes = mock.fn(async (project: string) => {
      witCallCount += 1;
      if (witCallCount === 2) {
        secondWitStartedResolve();
        await secondWitGate;
      }
      return project === 'AgileProject'
        ? [{ name: 'User Story', xmlForm: AGILE_STORY_XML }]
        : [{ name: 'Product Backlog Item', xmlForm: SCRUM_PBI_XML }];
    });

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () => Promise.resolve({ getWorkItemTypes }),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['work-items'],
      },
      {
        webApiFactory: () => Promise.resolve(mockWebApi),
        detectGitRemote: (cwd: string) =>
          cwd.includes('agile-repo')
            ? {
                orgUrl: 'https://dev.azure.com/contoso',
                project: 'AgileProject',
                repository: 'agile-repo',
                isCloud: true,
              }
            : {
                orgUrl: 'https://dev.azure.com/contoso',
                project: 'ScrumProject',
                repository: 'scrum-repo',
                isCloud: true,
              },
      },
    );

    const pair = await connectPair(server, { withRoots: true });
    pair.client.setRequestHandler(ListRootsRequestSchema, async () => {
      listRootsCalls += 1;
      const snapshotRoot = activeRoot;
      if (listRootsCalls === 1) {
        firstListRootsStartedResolve();
        await firstListRootsGate;
      }
      return { roots: [{ uri: snapshotRoot }] };
    });

    try {
      // Case 1: roots/list_changed fires while server.listRoots() is in flight
      const staleListPromise = pair.client.listTools();
      await firstListRootsStarted;
      activeRoot = 'file:///workspace/scrum-repo';
      await pair.client.sendRootsListChanged();
      await delay(20);
      releaseFirstListRoots();
      await staleListPromise;

      // Next listTools must NOT see stale AgileProject from workspace hint cache
      // Start Case 2: roots/list_changed fires while getWorkItemTypes('ScrumProject') is in flight
      const inFlightScrumPromise = pair.client.listTools();
      await secondWitStarted;
      activeRoot = 'file:///workspace/agile-repo';
      await pair.client.sendRootsListChanged();
      await delay(20);
      releaseSecondWit();
      await inFlightScrumPromise;

      // Subsequent listTools must fetch fresh AgileProject (not cached ScrumProject)
      const freshList = ListToolsResultSchema.parse(
        await pair.client.listTools(),
      );
      const gwi = freshList.tools.find((t) => t.name === 'get_work_item');
      assert.ok(gwi?.outputSchema);
      const props = (
        gwi.outputSchema as unknown as {
          properties: { fields: { properties: Record<string, unknown> } };
        }
      ).properties.fields.properties;
      assert.ok(Object.hasOwn(props, 'Custom.ReleaseTrack'));
      assert.strictEqual(Object.hasOwn(props, 'Custom.ScrumRisk'), false);
      assert.strictEqual(listRootsCalls, 3);
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 3);
    } finally {
      await pair.close();
    }
  });

  void it('coalesces concurrent cold-cache tools/list calls into a single upstream metadata fetch', async () => {
    let releaseFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    let startedResolve!: () => void;
    const fetchStarted = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });

    const getWorkItemTypes = mock.fn(async () => {
      startedResolve();
      await fetchGate;
      return [{ name: 'User Story', xmlForm: AGILE_STORY_XML }];
    });
    const getFields = mock.fn(() =>
      Promise.resolve([
        {
          referenceName: 'Custom.ReleaseTrack',
          name: 'Release Track',
          type: 0,
        },
      ]),
    );

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () =>
        Promise.resolve({ getWorkItemTypes, getFields }),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(baseConfig, {
      webApiFactory: () => Promise.resolve(mockWebApi),
    });
    const pair = await connectPair(server);
    try {
      const req1 = pair.client.listTools();
      await fetchStarted;
      const req2 = pair.client.listTools();
      const req3 = pair.client.listTools();
      await delay(10);
      releaseFetch();

      const [res1, res2, res3] = await Promise.all([req1, req2, req3]);
      for (const raw of [res1, res2, res3]) {
        const listed = ListToolsResultSchema.parse(raw);
        const gwi = listed.tools.find((t) => t.name === 'get_work_item');
        assert.ok(gwi?.outputSchema);
        const props = (
          gwi.outputSchema as unknown as {
            properties: { fields: { properties?: Record<string, unknown> } };
          }
        ).properties.fields.properties;
        assert.ok(props && Object.hasOwn(props, 'Custom.ReleaseTrack'));
      }
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);
      assert.strictEqual(getFields.mock.callCount(), 1);
    } finally {
      await pair.close();
    }
  });

  void it('clears in-flight dynamic schema entries on roots/list_changed without clobbering new generation fetches', async () => {
    let activeRoot = 'file:///workspace/agile-repo';
    let agileStartedResolve!: () => void;
    const agileStarted = new Promise<void>((resolve) => {
      agileStartedResolve = resolve;
    });
    let releaseAgile!: () => void;
    const agileGate = new Promise<void>((resolve) => {
      releaseAgile = resolve;
    });

    let scrumStartedResolve!: () => void;
    const scrumStarted = new Promise<void>((resolve) => {
      scrumStartedResolve = resolve;
    });
    let releaseScrum!: () => void;
    const scrumGate = new Promise<void>((resolve) => {
      releaseScrum = resolve;
    });

    const getWorkItemTypes = mock.fn(async (project: string) => {
      if (project === 'AgileProject') {
        agileStartedResolve();
        await agileGate;
        return [{ name: 'User Story', xmlForm: AGILE_STORY_XML }];
      }
      scrumStartedResolve();
      await scrumGate;
      return [{ name: 'Product Backlog Item', xmlForm: SCRUM_PBI_XML }];
    });

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () => Promise.resolve({ getWorkItemTypes }),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['work-items'],
      },
      {
        webApiFactory: () => Promise.resolve(mockWebApi),
        detectGitRemote: (cwd: string) =>
          cwd.includes('agile-repo')
            ? {
                orgUrl: 'https://dev.azure.com/contoso',
                project: 'AgileProject',
                repository: 'agile-repo',
                isCloud: true,
              }
            : {
                orgUrl: 'https://dev.azure.com/contoso',
                project: 'ScrumProject',
                repository: 'scrum-repo',
                isCloud: true,
              },
      },
    );

    const pair = await connectPair(server, { withRoots: true });
    pair.client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: activeRoot }],
    }));

    try {
      // Generation 0: two concurrent callers share AgileProject fetch
      const gen0Req1 = pair.client.listTools();
      await agileStarted;
      const gen0Req2 = pair.client.listTools();
      await delay(10);

      // Switch roots mid-flight
      activeRoot = 'file:///workspace/scrum-repo';
      await pair.client.sendRootsListChanged();
      await delay(20);

      // Generation 1: starts ScrumProject fetch while AgileProject is still pending
      const gen1Req1 = pair.client.listTools();
      await scrumStarted;

      // Finish stale generation 0 first; its finally() must not clobber generation 1
      releaseAgile();
      await Promise.all([gen0Req1, gen0Req2]);

      // Another generation 1 caller joins the in-flight ScrumProject fetch
      const gen1Req2 = pair.client.listTools();
      await delay(10);
      releaseScrum();

      const [gen1Res1, gen1Res2] = await Promise.all([gen1Req1, gen1Req2]);
      for (const raw of [gen1Res1, gen1Res2]) {
        const listed = ListToolsResultSchema.parse(raw);
        const gwi = listed.tools.find((t) => t.name === 'get_work_item');
        assert.ok(gwi?.outputSchema);
        const props = (
          gwi.outputSchema as unknown as {
            properties: { fields: { properties?: Record<string, unknown> } };
          }
        ).properties.fields.properties;
        assert.ok(props && Object.hasOwn(props, 'Custom.ScrumRisk'));
        assert.strictEqual(Object.hasOwn(props, 'Custom.ReleaseTrack'), false);
      }

      assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);
    } finally {
      await pair.close();
    }
  });

  void it('recovers cleanly after concurrent cold-cache schema fetch rejection once invalidated', async () => {
    let attempt = 0;
    let firstAttemptStartedResolve!: () => void;
    const firstAttemptStarted = new Promise<void>((resolve) => {
      firstAttemptStartedResolve = resolve;
    });
    let releaseFirstAttempt!: () => void;
    const firstAttemptGate = new Promise<void>((resolve) => {
      releaseFirstAttempt = resolve;
    });

    const getWorkItemTypes = mock.fn(async () => {
      attempt += 1;
      if (attempt === 1) {
        firstAttemptStartedResolve();
        await firstAttemptGate;
        throw new Error('transient 503');
      }
      return [{ name: 'User Story', xmlForm: AGILE_STORY_XML }];
    });

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getWorkItemTrackingApi: () => Promise.resolve({ getWorkItemTypes }),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat',
        toolsets: ['work-items'],
      },
      {
        webApiFactory: () => Promise.resolve(mockWebApi),
        detectGitRemote: () => ({
          orgUrl: 'https://dev.azure.com/contoso',
          project: 'AgileProject',
          repository: 'agile-repo',
          isCloud: true,
        }),
      },
    );

    const pair = await connectPair(server, { withRoots: true });
    pair.client.setRequestHandler(ListRootsRequestSchema, () => ({
      roots: [{ uri: 'file:///workspace/agile-repo' }],
    }));

    try {
      const req1 = pair.client.listTools();
      await firstAttemptStarted;
      const req2 = pair.client.listTools();
      await delay(10);
      releaseFirstAttempt();

      const [res1, res2] = await Promise.all([req1, req2]);
      for (const raw of [res1, res2]) {
        const listed = ListToolsResultSchema.parse(raw);
        const gwi = listed.tools.find((t) => t.name === 'get_work_item');
        assert.ok(gwi?.outputSchema);
        const fieldsSchema = (
          gwi.outputSchema as unknown as {
            properties: { fields: Record<string, unknown> };
          }
        ).properties.fields;
        assert.strictEqual(Object.hasOwn(fieldsSchema, 'properties'), false);
      }
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 1);

      // Invalidate session cache via roots/list_changed; retry must succeed cleanly
      await pair.client.sendRootsListChanged();
      await delay(20);

      const retried = ListToolsResultSchema.parse(
        await pair.client.listTools(),
      );
      const retriedGwi = retried.tools.find((t) => t.name === 'get_work_item');
      assert.ok(retriedGwi?.outputSchema);
      const props = (
        retriedGwi.outputSchema as unknown as {
          properties: { fields: { properties?: Record<string, unknown> } };
        }
      ).properties.fields.properties;
      assert.ok(props && Object.hasOwn(props, 'Custom.ReleaseTrack'));
      assert.strictEqual(getWorkItemTypes.mock.callCount(), 2);
    } finally {
      await pair.close();
    }
  });
});
