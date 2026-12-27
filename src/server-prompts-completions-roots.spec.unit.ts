import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CompleteResultSchema,
  ErrorCode,
  GetPromptResultSchema,
  ListPromptsResultSchema,
  ListRootsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { WebApi } from 'azure-devops-node-api';
import { createAzureDevOpsServer } from './server.ts';
import { AuthenticationMethod } from './shared/auth/index.ts';
import type { SharedMetadataCacheHandle } from './shared/session/azure-devops-session.ts';
import { HttpCredentialCacheStore } from './transport/http-credential-cache.ts';
import { buildEffectiveHttpSessionConfig } from './transport/http-session-config.ts';

async function connectClient(
  server: ReturnType<typeof createAzureDevOpsServer>,
  options: {
    readonly advertiseRoots?: boolean;
    readonly rootsHandler?: () => Promise<{
      roots: Array<{ uri: string; name?: string }>;
    }>;
  } = {},
) {
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    options.advertiseRoots
      ? { capabilities: { roots: { listChanged: true } } }
      : undefined,
  );
  if (options.rootsHandler) {
    client.setRequestHandler(ListRootsRequestSchema, options.rootsHandler);
  }
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

void describe('MCP prompts, argument completions, and stdio roots/list workspace hints', () => {
  const baseConfig = {
    organizationUrl: 'https://dev.azure.com/contoso',
    authMethod: AuthenticationMethod.PersonalAccessToken,
    personalAccessToken: 'test-pat-secret-value-123456',
    defaultProject: 'DemoProject',
  };

  void it('advertises prompts and completions capabilities and serves prompts/list and prompts/get with strict validation', async () => {
    const server = createAzureDevOpsServer({
      ...baseConfig,
      toolsets: ['projects'],
    });
    const pair = await connectClient(server);
    try {
      const caps = pair.client.getServerCapabilities();
      assert.deepStrictEqual(caps?.prompts, { listChanged: false });
      assert.deepStrictEqual(caps?.completions, {});

      const listed = ListPromptsResultSchema.parse(
        await pair.client.listPrompts(),
      );
      assert.deepStrictEqual(
        listed.prompts.map((p) => p.name),
        [
          'pr-review',
          'triage-ci-failure',
          'sprint-standup',
          'draft-bug-report',
          'release-readiness',
        ],
      );

      const rendered = GetPromptResultSchema.parse(
        await pair.client.getPrompt({
          name: 'pr-review',
          arguments: {
            repositoryId: 'web-app',
            pullRequestId: '42',
          },
        }),
      );
      assert.match(rendered.description ?? '', /DemoProject\/web-app/);
      assert.strictEqual(rendered.messages.length, 1);
      assert.strictEqual(rendered.messages[0].content.type, 'text');
      if (rendered.messages[0].content.type === 'text') {
        assert.match(rendered.messages[0].content.text, /pull request #42/i);
      }

      // Redacts secrets in interpolated arguments
      const redactedPrompt = GetPromptResultSchema.parse(
        await pair.client.getPrompt({
          name: 'draft-bug-report',
          arguments: {
            title: 'Auth bug Bearer topSecretValue1234567890',
            symptom: 'https://alice:pw@dev.azure.com/contoso failed',
          },
        }),
      );
      assert.strictEqual(
        JSON.stringify(redactedPrompt).includes('topSecretValue1234567890'),
        false,
      );
      assert.strictEqual(
        JSON.stringify(redactedPrompt).includes('alice:pw'),
        false,
      );
      assert.ok(JSON.stringify(redactedPrompt).includes('[REDACTED]'));

      // Unknown prompt throws InvalidParams
      await assert.rejects(
        () => pair.client.getPrompt({ name: 'nonexistent-prompt' }),
        (err: unknown) => {
          assert.ok(err instanceof McpError);
          assert.strictEqual(err.code, ErrorCode.InvalidParams);
          return true;
        },
      );

      // Missing required argument throws InvalidParams
      await assert.rejects(
        () =>
          pair.client.getPrompt({
            name: 'pr-review',
            arguments: { repositoryId: 'web-app' },
          }),
        (err: unknown) => {
          assert.ok(err instanceof McpError);
          assert.strictEqual(err.code, ErrorCode.InvalidParams);
          assert.match(err.message, /pullRequestId/);
          return true;
        },
      );
    } finally {
      await pair.close();
    }
  });

  void it('completes prompt arguments and ado:// resource template variables with contextual arguments, caching, and graceful fallback', async () => {
    let projectCalls = 0;
    let repoCalls = 0;
    const requestedRepoProjects: string[] = [];

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getCoreApi: mock.fn(() =>
        Promise.resolve({
          getProjects: mock.fn(() => {
            projectCalls += 1;
            return Promise.resolve([
              { id: 'p1', name: 'Core' },
              { id: 'p2', name: 'Commerce' },
              { id: 'p3', name: 'Analytics' },
            ]);
          }),
          getTeams: mock.fn((projectId: string) =>
            Promise.resolve([
              { id: 't1', name: `${projectId} Platform` },
              { id: 't2', name: `${projectId} Security` },
            ]),
          ),
          getAllTeams: mock.fn(() =>
            Promise.resolve([{ id: 't0', name: 'Org Wide Team' }]),
          ),
        }),
      ),
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepositories: mock.fn((projectId: string) => {
            repoCalls += 1;
            requestedRepoProjects.push(projectId);
            if (projectId === 'Commerce') {
              return Promise.resolve([
                { id: 'r1', name: 'checkout-api' },
                { id: 'r2', name: 'checkout-ui' },
              ]);
            }
            return Promise.resolve([{ id: 'r3', name: 'core-service' }]);
          }),
          getRefs: mock.fn(() =>
            Promise.resolve([
              { name: 'refs/heads/main', objectId: '111' },
              { name: 'refs/heads/release/2.0', objectId: '222' },
              { name: 'refs/heads/release/2.1', objectId: '333' },
            ]),
          ),
        }),
      ),
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemTypes: mock.fn(() =>
            Promise.resolve([
              { name: 'Bug' },
              { name: 'User Story' },
              { name: 'Task' },
            ]),
          ),
        }),
      ),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(baseConfig, {
      webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)),
    });
    const pair = await connectClient(server);
    try {
      // 1. Prompt projectId completion + session cache hit on second call
      const projRes1 = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: 'co' },
        }),
      );
      assert.deepStrictEqual(projRes1.completion, {
        values: ['Commerce', 'Core'],
        total: 2,
        hasMore: false,
      });

      const projRes2 = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: 'demo' },
        }),
      );
      assert.deepStrictEqual(projRes2.completion.values, ['DemoProject']);
      assert.strictEqual(projectCalls, 1);

      // 2. Prompt repositoryId using MCP 2025-06-18 context.arguments.projectId
      const repoRes = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'repositoryId', value: 'check' },
          context: { arguments: { projectId: 'Commerce' } },
        }),
      );
      assert.deepStrictEqual(repoRes.completion, {
        values: ['checkout-api', 'checkout-ui'],
        total: 2,
        hasMore: false,
      });
      assert.deepStrictEqual(requestedRepoProjects, ['Commerce']);
      assert.strictEqual(repoCalls, 1);

      // 3. Prompt teamId completion
      const teamRes = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'sprint-standup' },
          argument: { name: 'teamId', value: 'Commerce P' },
          context: { arguments: { projectId: 'Commerce' } },
        }),
      );
      assert.deepStrictEqual(teamRes.completion.values, ['Commerce Platform']);

      // 4. Prompt branch completion using context projectId + repositoryId
      const branchRes = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: { type: 'ref/prompt', name: 'release-readiness' },
          argument: { name: 'branch', value: 'release/' },
          context: {
            arguments: { projectId: 'Commerce', repositoryId: 'checkout-api' },
          },
        }),
      );
      assert.deepStrictEqual(branchRes.completion.values, [
        'release/2.0',
        'release/2.1',
      ]);

      // 5. Resource template completions: {organization}, {repo}, {type}
      const orgRes = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: {
            type: 'ref/resource',
            uri: 'ado://{organization}/{project}/{repo}/contents{/path*}',
          },
          argument: { name: 'organization', value: 'con' },
        }),
      );
      assert.deepStrictEqual(orgRes.completion.values, ['contoso']);

      const resRepo = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: {
            type: 'ref/resource',
            uri: 'ado://{organization}/{project}/{repo}/contents{/path*}',
          },
          argument: { name: 'repo', value: 'checkout-' },
          context: { arguments: { project: 'Commerce' } },
        }),
      );
      assert.deepStrictEqual(resRepo.completion.values, [
        'checkout-api',
        'checkout-ui',
      ]);
      // Reuses cached repositories for Commerce!
      assert.strictEqual(repoCalls, 1);

      const witRes = CompleteResultSchema.parse(
        await pair.client.complete({
          ref: {
            type: 'ref/resource',
            uri: 'ado://{organization}/{project}/work-item-types/{type}',
          },
          argument: { name: 'type', value: 'b' },
          context: { arguments: { project: 'Core' } },
        }),
      );
      assert.deepStrictEqual(witRes.completion.values, ['Bug']);
    } finally {
      await pair.close();
    }

    // Graceful degradation when Azure DevOps is unreachable
    const failingServer = createAzureDevOpsServer(baseConfig, {
      webApiFactory: mock.fn(() =>
        Promise.reject(new Error('ECONNREFUSED offline')),
      ),
    });
    const failingPair = await connectClient(failingServer);
    try {
      // Projects falls back cleanly to configured defaultProject
      const projFallback = CompleteResultSchema.parse(
        await failingPair.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(projFallback.completion, {
        values: ['DemoProject'],
        total: 1,
        hasMore: false,
      });

      // Repositories degrades to empty completions without throwing
      const repoFallback = CompleteResultSchema.parse(
        await failingPair.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'repositoryId', value: '' },
        }),
      );
      assert.deepStrictEqual(repoFallback.completion, {
        values: [],
        total: 0,
        hasMore: false,
      });
    } finally {
      await failingPair.close();
    }
  });

  void it('infers workspace project from stdio roots/list via detectAzureDevOpsFromGitCwd without mutating config or env, and respects roots/list_changed', async (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-roots-test-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const repoA = path.join(tmpDir, 'repo-a');
    const repoB = path.join(tmpDir, 'repo-b');
    fs.mkdirSync(repoA);
    fs.mkdirSync(repoB);
    execFileSync('git', ['init'], { cwd: repoA, stdio: 'ignore' });
    execFileSync(
      'git',
      [
        'remote',
        'add',
        'origin',
        'https://dev.azure.com/contoso/InferredAlpha/_git/alpha-app',
      ],
      { cwd: repoA, stdio: 'ignore' },
    );
    execFileSync('git', ['init'], { cwd: repoB, stdio: 'ignore' });
    execFileSync(
      'git',
      [
        'remote',
        'add',
        'origin',
        'https://dev.azure.com/contoso/InferredBeta/_git/beta-app',
      ],
      { cwd: repoB, stdio: 'ignore' },
    );

    const prevDefaultProjectEnv = process.env.AZURE_DEVOPS_DEFAULT_PROJECT;
    const config = {
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat-secret-value-123456',
      transport: 'stdio' as const,
      toolsets: ['repositories'],
    };

    const seenToolProjects: string[] = [];
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepositories: mock.fn((projectId: string) => {
            seenToolProjects.push(projectId);
            return Promise.resolve([{ id: 'r1', name: `${projectId}-repo` }]);
          }),
        }),
      ),
    } as unknown as WebApi;

    let activeRoots = [{ uri: pathToFileURL(repoA).href, name: 'Repo A' }];
    let listRootsCalls = 0;

    const server = createAzureDevOpsServer(config, {
      webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)),
    });
    const pair = await connectClient(server, {
      advertiseRoots: true,
      rootsHandler: () => {
        listRootsCalls += 1;
        return Promise.resolve({ roots: activeRoots });
      },
    });

    try {
      // Prompt omits projectId -> resolves InferredAlpha from real git remote
      const prompt1 = await pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      assert.match(prompt1.description ?? '', /InferredAlpha/);
      assert.strictEqual(listRootsCalls, 1);

      // Tool call omits projectId -> uses cached workspace hint without calling roots/list again
      await pair.client.callTool({
        name: 'list_repositories',
        arguments: {},
      });
      assert.deepStrictEqual(seenToolProjects, ['InferredAlpha']);
      assert.strictEqual(listRootsCalls, 1);

      // Global env and input config remain completely untouched
      assert.strictEqual(
        process.env.AZURE_DEVOPS_DEFAULT_PROJECT,
        prevDefaultProjectEnv,
      );
      assert.strictEqual('defaultProject' in config, false);

      // Client sends notifications/roots/list_changed -> cache invalidates and picks up Repo B
      activeRoots = [{ uri: pathToFileURL(repoB).href, name: 'Repo B' }];
      await pair.client.sendRootsListChanged();

      const prompt2 = await pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      assert.match(prompt2.description ?? '', /InferredBeta/);
      assert.strictEqual(listRootsCalls, 2);
    } finally {
      await pair.close();
    }
  });

  void it('never calls roots/list on HTTP transport, when defaultProject is set, or when client omits roots capability, and handles roots/list errors gracefully', async () => {
    let httpRootsCalls = 0;
    const httpServer = createAzureDevOpsServer({
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat-secret-value-123456',
      transport: 'http',
    });
    const httpPair = await connectClient(httpServer, {
      advertiseRoots: true,
      rootsHandler: () => {
        httpRootsCalls += 1;
        return Promise.resolve({ roots: [{ uri: 'file:///tmp/repo' }] });
      },
    });
    try {
      const prompt = await httpPair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      assert.match(prompt.description ?? '', /<default project>/);
      assert.strictEqual(httpRootsCalls, 0);
    } finally {
      await httpPair.close();
    }

    // Explicit defaultProject skips roots/list even on stdio with roots capability
    let defaultProjRootsCalls = 0;
    const explicitServer = createAzureDevOpsServer(baseConfig);
    const explicitPair = await connectClient(explicitServer, {
      advertiseRoots: true,
      rootsHandler: () => {
        defaultProjRootsCalls += 1;
        return Promise.resolve({ roots: [{ uri: 'file:///tmp/repo' }] });
      },
    });
    try {
      const prompt = await explicitPair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      assert.match(prompt.description ?? '', /DemoProject/);
      assert.strictEqual(defaultProjRootsCalls, 0);
    } finally {
      await explicitPair.close();
    }

    // Failing roots/list handler degrades gracefully without throwing
    const failingRootsServer = createAzureDevOpsServer({
      organizationUrl: 'https://dev.azure.com/contoso',
      authMethod: AuthenticationMethod.PersonalAccessToken,
      personalAccessToken: 'test-pat-secret-value-123456',
      transport: 'stdio',
    });
    const failingRootsPair = await connectClient(failingRootsServer, {
      advertiseRoots: true,
      rootsHandler: () => Promise.reject(new Error('client roots failed')),
    });
    try {
      const prompt = await failingRootsPair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      assert.match(prompt.description ?? '', /<default project>/);
    } finally {
      await failingRootsPair.close();
    }

    // buildEffectiveHttpSessionConfig always forces transport: 'http' fail-closed
    const httpEffective = buildEffectiveHttpSessionConfig(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'pat',
        transport: 'stdio',
      },
      { disabledTools: [] },
    );
    assert.strictEqual(httpEffective.transport, 'http');

    // Completions without projectId/repositoryId or for non-completable args degrade cleanly to empty
    const noDefaultServer = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat-secret-value-123456',
      },
      {
        webApiFactory: mock.fn(() =>
          Promise.resolve({
            getCoreApi: () =>
              Promise.resolve({
                getAllTeams: () =>
                  Promise.resolve([{ id: 't1', name: 'Global Team' }]),
              }),
          } as unknown as WebApi),
        ),
      },
    );
    const noDefaultPair = await connectClient(noDefaultServer);
    try {
      const noneRes = CompleteResultSchema.parse(
        await noDefaultPair.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'pullRequestId', value: '1' },
        }),
      );
      assert.deepStrictEqual(noneRes.completion.values, []);

      const noProjRepoRes = CompleteResultSchema.parse(
        await noDefaultPair.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'repositoryId', value: '' },
        }),
      );
      assert.deepStrictEqual(noProjRepoRes.completion.values, []);

      const noProjBranchRes = CompleteResultSchema.parse(
        await noDefaultPair.client.complete({
          ref: { type: 'ref/prompt', name: 'release-readiness' },
          argument: { name: 'branch', value: '' },
        }),
      );
      assert.deepStrictEqual(noProjBranchRes.completion.values, []);

      const noProjWitRes = CompleteResultSchema.parse(
        await noDefaultPair.client.complete({
          ref: {
            type: 'ref/resource',
            uri: 'ado://{organization}/{project}/work-item-types/{type}',
          },
          argument: { name: 'type', value: '' },
        }),
      );
      assert.deepStrictEqual(noProjWitRes.completion.values, []);

      const orgTeamsRes = CompleteResultSchema.parse(
        await noDefaultPair.client.complete({
          ref: { type: 'ref/prompt', name: 'sprint-standup' },
          argument: { name: 'teamId', value: 'Glo' },
        }),
      );
      assert.deepStrictEqual(orgTeamsRes.completion.values, ['Global Team']);
    } finally {
      await noDefaultPair.close();
    }
  });

  void it('deduplicates concurrent cold-cache workspace root lookups into a single roots/list and single Git probe pass while preserving root order', async () => {
    let listRootsCalls = 0;
    const probedPaths: string[] = [];

    let releaseFirstProbe!: () => void;
    const firstProbeGate = new Promise<void>((resolve) => {
      releaseFirstProbe = resolve;
    });
    let firstProbeStartedResolve!: () => void;
    const firstProbeStarted = new Promise<void>((resolve) => {
      firstProbeStartedResolve = resolve;
    });

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepositories: mock.fn((projectId: string) =>
            Promise.resolve([{ id: 'r1', name: `${projectId}-repo` }]),
          ),
        }),
      ),
      getWorkItemTrackingApi: mock.fn(() =>
        Promise.resolve({
          getWorkItemTypes: mock.fn(() => Promise.resolve([])),
        }),
      ),
    } as unknown as WebApi;

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat-secret-value-123456',
        transport: 'stdio',
        toolsets: ['repositories', 'work-items'],
      },
      {
        webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)),
        detectGitRemote: async (cwd: string) => {
          probedPaths.push(cwd);
          if (cwd.endsWith('/other-org')) {
            firstProbeStartedResolve();
            await firstProbeGate;
            return {
              orgUrl: 'https://dev.azure.com/other',
              project: 'WrongOrgProject',
              isCloud: true,
            };
          }
          if (cwd.endsWith('/first-match')) {
            return {
              orgUrl: 'https://dev.azure.com/contoso',
              project: 'FirstMatchProject',
              repository: 'first-repo',
              isCloud: true,
            };
          }
          return {
            orgUrl: 'https://dev.azure.com/contoso',
            project: 'SecondMatchProject',
            repository: 'second-repo',
            isCloud: true,
          };
        },
      },
    );

    const pair = await connectClient(server, {
      advertiseRoots: true,
      rootsHandler: () => {
        listRootsCalls += 1;
        return Promise.resolve({
          roots: [
            { uri: 'file:///workspace/other-org', name: 'Other Org' },
            { uri: 'file:///workspace/first-match', name: 'First Match' },
            { uri: 'file:///workspace/second-match', name: 'Second Match' },
          ],
        });
      },
    });

    try {
      const promptReq = pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      const toolReq = pair.client.callTool({
        name: 'list_repositories',
        arguments: {},
      });
      const completeReq = pair.client.complete({
        ref: { type: 'ref/prompt', name: 'pr-review' },
        argument: { name: 'repositoryId', value: '' },
      });
      const listToolsReq = pair.client.listTools();

      await firstProbeStarted;
      releaseFirstProbe();

      const [promptRes, toolRes, completeRes, listToolsRes] = await Promise.all(
        [promptReq, toolReq, completeReq, listToolsReq],
      );

      assert.match(promptRes.description ?? '', /FirstMatchProject/);
      assert.ok(toolRes);
      assert.deepStrictEqual(
        CompleteResultSchema.parse(completeRes).completion.values,
        ['first-repo', 'FirstMatchProject-repo'],
      );
      assert.ok(listToolsRes.tools.length > 0);

      assert.strictEqual(listRootsCalls, 1);
      assert.deepStrictEqual(probedPaths, [
        '/workspace/other-org',
        '/workspace/first-match',
        '/workspace/second-match',
      ]);

      // Subsequent request uses warm cache without re-probing
      const cachedPrompt = await pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      assert.match(cachedPrompt.description ?? '', /FirstMatchProject/);
      assert.strictEqual(listRootsCalls, 1);
      assert.strictEqual(probedPaths.length, 3);
    } finally {
      await pair.close();
    }
  });

  void it('clears in-flight promise on roots/list_changed without clobbering the new generation lookup or poisoning cache', async () => {
    let activeRoot = 'file:///workspace/alpha';
    let listRootsCalls = 0;
    const probedPaths: string[] = [];

    let alphaStartedResolve!: () => void;
    const alphaStarted = new Promise<void>((resolve) => {
      alphaStartedResolve = resolve;
    });
    let releaseAlpha!: () => void;
    const alphaGate = new Promise<void>((resolve) => {
      releaseAlpha = resolve;
    });

    let betaStartedResolve!: () => void;
    const betaStarted = new Promise<void>((resolve) => {
      betaStartedResolve = resolve;
    });
    let releaseBeta!: () => void;
    const betaGate = new Promise<void>((resolve) => {
      releaseBeta = resolve;
    });

    const server = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat-secret-value-123456',
        transport: 'stdio',
        toolsets: ['repositories'],
      },
      {
        detectGitRemote: async (cwd: string) => {
          probedPaths.push(cwd);
          if (cwd.endsWith('/alpha')) {
            alphaStartedResolve();
            await alphaGate;
            return {
              orgUrl: 'https://dev.azure.com/contoso',
              project: 'AlphaProject',
              isCloud: true,
            };
          }
          betaStartedResolve();
          await betaGate;
          return {
            orgUrl: 'https://dev.azure.com/contoso',
            project: 'BetaProject',
            isCloud: true,
          };
        },
      },
    );

    const pair = await connectClient(server, {
      advertiseRoots: true,
      rootsHandler: () => {
        listRootsCalls += 1;
        return Promise.resolve({ roots: [{ uri: activeRoot }] });
      },
    });

    try {
      // Generation 0: two concurrent requests share one in-flight lookup for alpha
      const gen0Req1 = pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      const gen0Req2 = pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      await alphaStarted;

      // Switch roots mid-flight while alpha is still running
      activeRoot = 'file:///workspace/beta';
      await pair.client.sendRootsListChanged();

      // Generation 1: start lookup for beta while alpha is still pending
      const gen1Req1 = pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      await betaStarted;

      // Finish stale generation 0 first; its finally() must not clear generation 1's in-flight promise
      releaseAlpha();
      await Promise.all([gen0Req1, gen0Req2]);

      // Another generation 1 request arriving before beta completes must join beta's in-flight promise
      const gen1Req2 = pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      releaseBeta();

      const [gen1Res1, gen1Res2] = await Promise.all([gen1Req1, gen1Req2]);
      assert.match(gen1Res1.description ?? '', /BetaProject/);
      assert.match(gen1Res2.description ?? '', /BetaProject/);
      assert.strictEqual(listRootsCalls, 2);
      assert.deepStrictEqual(probedPaths, [
        '/workspace/alpha',
        '/workspace/beta',
      ]);

      // Warm cache holds BetaProject (not stale AlphaProject)
      const cachedRes = await pair.client.getPrompt({
        name: 'sprint-standup',
        arguments: {},
      });
      assert.match(cachedRes.description ?? '', /BetaProject/);
      assert.strictEqual(listRootsCalls, 2);
    } finally {
      await pair.close();
    }
  });

  void it('coalesces N = 10 concurrent cold-cache completion/complete requests, keeps shared cache free of per-caller fallbacks, isolates by org, and recovers after rejection', async () => {
    const CONCURRENCY = 10;
    let projectCalls = 0;
    let shouldFail = true;
    let releaseBurst!: () => void;
    const burstGate = new Promise<void>((resolve) => {
      releaseBurst = resolve;
    });
    let burstStartedResolve!: () => void;
    const burstStarted = new Promise<void>((resolve) => {
      burstStartedResolve = resolve;
    });

    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getCoreApi: () =>
        Promise.resolve({
          getProjects: async () => {
            projectCalls += 1;
            if (shouldFail) {
              throw new Error('transient upstream failure');
            }
            if (projectCalls === 2) {
              burstStartedResolve();
              await burstGate;
            }
            return [
              { id: 'p1', name: 'Core' },
              { id: 'p2', name: 'Commerce' },
            ];
          },
        }),
    } as unknown as WebApi;

    const store = new HttpCredentialCacheStore();
    const sharedHandles = store.createScopedHandles({
      personalAccessToken: 'shared-pat',
    });

    const serverA = createAzureDevOpsServer(
      {
        ...baseConfig,
        defaultProject: 'FallbackAlpha',
      },
      {
        sharedMetadataCache: sharedHandles.sharedMetadataCache,
        webApiFactory: () => Promise.resolve(mockWebApi),
      },
    );
    const serverB = createAzureDevOpsServer(
      {
        ...baseConfig,
        defaultProject: 'FallbackBeta',
      },
      {
        sharedMetadataCache: sharedHandles.sharedMetadataCache,
        webApiFactory: () => Promise.resolve(mockWebApi),
      },
    );
    const serverOtherOrg = createAzureDevOpsServer(
      {
        ...baseConfig,
        organizationUrl: 'https://dev.azure.com/fabrikam',
        defaultProject: 'FabrikamDefault',
      },
      {
        sharedMetadataCache: sharedHandles.sharedMetadataCache,
        webApiFactory: () =>
          Promise.resolve({
            serverUrl: 'https://dev.azure.com/fabrikam',
            getCoreApi: () =>
              Promise.resolve({
                getProjects: () =>
                  Promise.resolve([{ id: 'f1', name: 'FabrikamOnly' }]),
              }),
          } as unknown as WebApi),
      },
    );

    const pairA = await connectClient(serverA);
    const pairB = await connectClient(serverB);
    const pairOtherOrg = await connectClient(serverOtherOrg);
    try {
      // 1. First request fails -> falls back without poisoning shared cache, and clears in-flight entry
      const failedRes = CompleteResultSchema.parse(
        await pairA.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(failedRes.completion.values, ['FallbackAlpha']);
      assert.strictEqual(projectCalls, 1);

      // 2. Upstream recovers -> N = 10 concurrent requests across serverA and serverB coalesce into 1 upstream call
      shouldFail = false;
      const concurrentReqs = Array.from({ length: CONCURRENCY }, (_, idx) =>
        (idx % 2 === 0 ? pairA.client : pairB.client).complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      await burstStarted;
      releaseBurst();

      const concurrentResults = (await Promise.all(concurrentReqs)).map((res) =>
        CompleteResultSchema.parse(res),
      );
      assert.strictEqual(projectCalls, 2);

      // Each caller sees live candidates merged with ONLY its own fallback
      for (let i = 0; i < CONCURRENCY; i += 1) {
        const expected =
          i % 2 === 0
            ? ['Commerce', 'Core', 'FallbackAlpha']
            : ['Commerce', 'Core', 'FallbackBeta'];
        assert.deepStrictEqual(
          concurrentResults[i].completion.values,
          expected,
        );
      }

      // 3. Subsequent warm-cache read on serverB still does not see serverA's fallback and makes 0 new calls
      const warmB = CompleteResultSchema.parse(
        await pairB.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(warmB.completion.values, [
        'Commerce',
        'Core',
        'FallbackBeta',
      ]);
      assert.strictEqual(projectCalls, 2);

      // 4. Different organization sharing the same metadata cache stays isolated
      const otherOrgRes = CompleteResultSchema.parse(
        await pairOtherOrg.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(otherOrgRes.completion.values, [
        'FabrikamDefault',
        'FabrikamOnly',
      ]);
    } finally {
      await pairA.close();
      await pairB.close();
      await pairOtherOrg.close();
      store.clear();
    }
  });

  void it('reuses live completion candidates via sharedMetadataCache without leaking per-session fallbacks or workspace hints', async () => {
    const sharedBacking = new Map<string, unknown>();
    const sharedMetadataCache: SharedMetadataCacheHandle = {
      get: (key) => sharedBacking.get(key),
      set: (key, value) => {
        sharedBacking.set(key, value);
      },
      delete: (key) => sharedBacking.delete(key),
    };

    let projectCalls = 0;
    let repoCalls = 0;
    const mockWebApi = {
      serverUrl: 'https://dev.azure.com/contoso',
      getCoreApi: mock.fn(() =>
        Promise.resolve({
          getProjects: mock.fn(() => {
            projectCalls += 1;
            return Promise.resolve([
              { id: 'p1', name: 'Core' },
              { id: 'p2', name: 'Commerce' },
            ]);
          }),
        }),
      ),
      getGitApi: mock.fn(() =>
        Promise.resolve({
          getRepositories: mock.fn(() => {
            repoCalls += 1;
            return Promise.resolve([{ id: 'r1', name: 'shared-api' }]);
          }),
        }),
      ),
    } as unknown as WebApi;

    // Session 1: stdio with roots workspace hint (InferredAlpha / alpha-local-repo)
    const server1 = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat-secret-value-123456',
        transport: 'stdio',
      },
      {
        sharedMetadataCache,
        webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)),
        detectGitRemote: () => ({
          orgUrl: 'https://dev.azure.com/contoso',
          project: 'InferredAlpha',
          repository: 'alpha-local-repo',
          isCloud: true,
        }),
      },
    );
    const pair1 = await connectClient(server1, {
      advertiseRoots: true,
      rootsHandler: () =>
        Promise.resolve({
          roots: [{ uri: 'file:///workspace/alpha', name: 'Alpha' }],
        }),
    });

    try {
      const projRes1 = CompleteResultSchema.parse(
        await pair1.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(projRes1.completion.values, [
        'Commerce',
        'Core',
        'InferredAlpha',
      ]);

      const repoRes1 = CompleteResultSchema.parse(
        await pair1.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'repositoryId', value: '' },
          context: { arguments: { projectId: 'InferredAlpha' } },
        }),
      );
      assert.deepStrictEqual(repoRes1.completion.values, [
        'alpha-local-repo',
        'shared-api',
      ]);
    } finally {
      await pair1.close();
    }

    assert.strictEqual(projectCalls, 1);
    assert.strictEqual(repoCalls, 1);
    // WORKSPACE_HINT_CACHE_KEY must remain in sessionCache, never sharedMetadataCache
    assert.strictEqual(sharedBacking.has('workspace:roots-hint'), false);
    // Stored completion entries must contain only fetched live candidates, not fallbacks
    for (const value of sharedBacking.values()) {
      const serialized = JSON.stringify(value);
      assert.strictEqual(serialized.includes('InferredAlpha'), false);
      assert.strictEqual(serialized.includes('alpha-local-repo'), false);
    }

    // Session 2: separate server sharing sharedMetadataCache with a different defaultProject
    const server2 = createAzureDevOpsServer(
      {
        organizationUrl: 'https://dev.azure.com/contoso',
        authMethod: AuthenticationMethod.PersonalAccessToken,
        personalAccessToken: 'test-pat-secret-value-123456',
        defaultProject: 'SessionTwoDefault',
        transport: 'http',
      },
      {
        sharedMetadataCache,
        webApiFactory: mock.fn(() => Promise.resolve(mockWebApi)),
      },
    );
    const pair2 = await connectClient(server2);
    try {
      const projRes2 = CompleteResultSchema.parse(
        await pair2.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'projectId', value: '' },
        }),
      );
      assert.deepStrictEqual(projRes2.completion.values, [
        'Commerce',
        'Core',
        'SessionTwoDefault',
      ]);

      const repoRes2 = CompleteResultSchema.parse(
        await pair2.client.complete({
          ref: { type: 'ref/prompt', name: 'pr-review' },
          argument: { name: 'repositoryId', value: '' },
          context: { arguments: { projectId: 'InferredAlpha' } },
        }),
      );
      assert.deepStrictEqual(repoRes2.completion.values, ['shared-api']);
    } finally {
      await pair2.close();
    }

    // Both lookups reused sharedMetadataCache without extra Azure DevOps calls
    assert.strictEqual(projectCalls, 1);
    assert.strictEqual(repoCalls, 1);
  });
});
