import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { BuildQueryOrder } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import {
  CommentThreadStatus,
  CommentType,
  GitPullRequestMergeStrategy,
  GitVersionType,
  PullRequestStatus,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  SuiteExpand,
  TestSuiteType,
} from 'azure-devops-node-api/interfaces/TestPlanInterfaces.js';
import { z } from 'zod';
import { createAzureDevOpsServerFromModules } from '../server-core.ts';
import {
  commentThreadStatusMapper,
  commentTypeMapper,
  gitVersionTypeMapper,
  pullRequestMergeStrategyMapper,
  pullRequestStatusMapper,
} from '../shared/enums/index.ts';
import { createLazyLoader } from '../shared/lazy-load.ts';
import { defineTool } from '../shared/registry/tool-registry.ts';
import type { FeatureModule } from '../shared/registry/tool-registry.ts';
import { eventsFeature } from './events/feature-module.ts';
import { BUILD_QUERY_ORDER_QUEUE_TIME_DESCENDING } from './pipelines/run-reference.ts';
import { SUITE_EXPAND, TEST_SUITE_TYPE } from './test-plans/helpers.ts';
import { hasEnabledEventTools } from './toolset-loader.ts';

const REPO_ROOT = process.cwd();
const DIST_TOOLSET_LOADER = path.join(
  REPO_ROOT,
  'dist',
  'features',
  'toolset-loader.js',
);

interface ColdProbeOutput {
  readonly listCount: number;
  readonly featureHandlersBeforeCall: readonly string[];
  readonly interfacesBeforeCall: readonly string[];
  readonly eventEnginesBeforeCall: readonly string[];
  readonly featureHandlersAfterCall: readonly string[];
  readonly callSucceeded: boolean;
  readonly secondCallSucceeded: boolean;
}

interface DisabledEventsProbeOutput {
  readonly eventEnginesLoaded: readonly string[];
  readonly eventsListError: string;
}

function runChildProbe<T>(script: string): T {
  const stdout = execFileSync(process.execPath, ['-e', script], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const parsed: unknown = JSON.parse(stdout);
  return parsed as T;
}

void describe('lazy startup and deferred handler/EventEngine loading', () => {
  void it('keeps local enum mirrors in src/shared/enums in exact parity with GitInterfaces.js', () => {
    assert.strictEqual(
      commentThreadStatusMapper.toEnum('unknown'),
      CommentThreadStatus.Unknown,
    );
    assert.strictEqual(
      commentThreadStatusMapper.toEnum('active'),
      CommentThreadStatus.Active,
    );
    assert.strictEqual(
      commentThreadStatusMapper.toEnum('fixed'),
      CommentThreadStatus.Fixed,
    );
    assert.strictEqual(
      commentThreadStatusMapper.toEnum('wontfix'),
      CommentThreadStatus.WontFix,
    );
    assert.strictEqual(
      commentThreadStatusMapper.toEnum('closed'),
      CommentThreadStatus.Closed,
    );
    assert.strictEqual(
      commentThreadStatusMapper.toEnum('bydesign'),
      CommentThreadStatus.ByDesign,
    );
    assert.strictEqual(
      commentThreadStatusMapper.toEnum('pending'),
      CommentThreadStatus.Pending,
    );

    assert.strictEqual(
      commentTypeMapper.toEnum('unknown'),
      CommentType.Unknown,
    );
    assert.strictEqual(commentTypeMapper.toEnum('text'), CommentType.Text);
    assert.strictEqual(
      commentTypeMapper.toEnum('codechange'),
      CommentType.CodeChange,
    );
    assert.strictEqual(commentTypeMapper.toEnum('system'), CommentType.System);

    assert.strictEqual(
      pullRequestStatusMapper.toEnum('active'),
      PullRequestStatus.Active,
    );
    assert.strictEqual(
      pullRequestStatusMapper.toEnum('abandoned'),
      PullRequestStatus.Abandoned,
    );
    assert.strictEqual(
      pullRequestStatusMapper.toEnum('completed'),
      PullRequestStatus.Completed,
    );

    assert.strictEqual(
      pullRequestMergeStrategyMapper.toEnum('noFastForward'),
      GitPullRequestMergeStrategy.NoFastForward,
    );
    assert.strictEqual(
      pullRequestMergeStrategyMapper.toEnum('squash'),
      GitPullRequestMergeStrategy.Squash,
    );
    assert.strictEqual(
      pullRequestMergeStrategyMapper.toEnum('rebase'),
      GitPullRequestMergeStrategy.Rebase,
    );
    assert.strictEqual(
      pullRequestMergeStrategyMapper.toEnum('rebaseMerge'),
      GitPullRequestMergeStrategy.RebaseMerge,
    );

    assert.strictEqual(
      gitVersionTypeMapper.toEnum('branch'),
      GitVersionType.Branch,
    );
    assert.strictEqual(
      gitVersionTypeMapper.toEnum('commit'),
      GitVersionType.Commit,
    );
    assert.strictEqual(gitVersionTypeMapper.toEnum('tag'), GitVersionType.Tag);
  });

  void it('keeps BuildInterfaces and TestPlanInterfaces enum mirrors in exact parity with SDK enums', () => {
    assert.strictEqual(
      BUILD_QUERY_ORDER_QUEUE_TIME_DESCENDING,
      BuildQueryOrder.QueueTimeDescending,
    );

    assert.strictEqual(SUITE_EXPAND.None, SuiteExpand.None);
    assert.strictEqual(SUITE_EXPAND.Children, SuiteExpand.Children);
    assert.strictEqual(SUITE_EXPAND.DefaultTesters, SuiteExpand.DefaultTesters);

    assert.strictEqual(
      TEST_SUITE_TYPE.DynamicTestSuite,
      TestSuiteType.DynamicTestSuite,
    );
    assert.strictEqual(
      TEST_SUITE_TYPE.StaticTestSuite,
      TestSuiteType.StaticTestSuite,
    );
    assert.strictEqual(
      TEST_SUITE_TYPE.RequirementTestSuite,
      TestSuiteType.RequirementTestSuite,
    );
  });

  void it('returns undefined from getOrCreateEventEngine() after server.onclose()', async () => {
    let capturedGetEventEngine: (() => Promise<unknown>) | undefined;
    const probeFeature: FeatureModule = {
      toolset: 'events',
      tools: [
        ...eventsFeature.tools,
        defineTool({
          name: 'probe_event_engine',
          description: 'Capture getEventEngine without invoking it',
          schema: z.object({}),
          readOnly: true,
          handler: (ctx) => {
            capturedGetEventEngine = ctx.getEventEngine;
            return Promise.resolve({ content: [{ type: 'text', text: 'ok' }] });
          },
        }),
      ],
    };

    const server = createAzureDevOpsServerFromModules(
      {
        organizationUrl: 'https://dev.azure.com/test-org',
        authMethod: 'pat',
        personalAccessToken: 'test-pat',
        defaultProject: 'TestProject',
        dynamicWorkItemSchemas: false,
        toolsets: ['events'],
      },
      [probeFeature],
    );

    const handlers = (
      server as unknown as {
        _requestHandlers: Map<
          string,
          (req: unknown, extra: unknown) => Promise<unknown>
        >;
      }
    )._requestHandlers;
    const callHandler = handlers.get('tools/call');
    const eventsListHandler = handlers.get('events/list');
    assert.ok(callHandler, 'tools/call handler must be registered');
    assert.ok(eventsListHandler, 'events/list handler must be registered');

    await callHandler(
      {
        method: 'tools/call',
        params: { name: 'probe_event_engine', arguments: {} },
      },
      {},
    );
    assert.ok(
      capturedGetEventEngine,
      'getEventEngine must be provided on ToolContext when events are enabled',
    );

    server.onclose?.();

    const engineAfterClose = await capturedGetEventEngine();
    assert.strictEqual(engineAfterClose, undefined);
    await assert.rejects(
      () => eventsListHandler({ method: 'events/list', params: {} }, {}),
      /Events functionality is disabled/i,
    );
  });

  void it('hasEnabledEventTools accurately gates EventEngine across toolsets, enabledTools, and disabledTools', () => {
    assert.strictEqual(hasEnabledEventTools({}), true);
    assert.strictEqual(hasEnabledEventTools({ toolsets: ['events'] }), true);
    assert.strictEqual(
      hasEnabledEventTools({ toolsets: ['pr-review'] }),
      false,
    );
    assert.strictEqual(
      hasEnabledEventTools({
        disabledTools: ['list_event_types', 'poll_events'],
      }),
      false,
    );
    assert.strictEqual(
      hasEnabledEventTools({ disabledTools: ['poll_events'] }),
      true,
    );
    assert.strictEqual(
      hasEnabledEventTools({ enabledTools: ['get_work_item'] }),
      false,
    );
    assert.strictEqual(
      hasEnabledEventTools({ enabledTools: ['list_event_types'] }),
      true,
    );
    assert.strictEqual(
      hasEnabledEventTools({ toolsets: ['nonexistent-toolset'] }),
      false,
    );
  });

  void it('createLazyLoader caches resolved modules, deduplicates concurrent loads, and recovers from errors', async () => {
    let calls = 0;
    let shouldFail = true;

    const loader = createLazyLoader(
      'nonexistent-unused-in-esm-mode',
      async () => {
        calls += 1;
        if (shouldFail) {
          throw new Error('transient load failure');
        }
        return { value: 42 };
      },
    );

    await assert.rejects(() => loader(), /transient load failure/);
    assert.strictEqual(calls, 1);

    shouldFail = false;
    const [first, second] = await Promise.all([loader(), loader()]);
    assert.strictEqual(first, second);
    assert.strictEqual(first.value, 42);
    assert.strictEqual(calls, 2);

    const third = await loader();
    assert.strictEqual(third, first);
    assert.strictEqual(calls, 2);
  });

  void it('loads zero feature.js handlers, zero SDK interface bundles, and zero EventEngine before tools/call in compiled dist/', (t) => {
    if (!fs.existsSync(DIST_TOOLSET_LOADER)) {
      t.skip(
        'dist/ has not been built; run npm run build to execute CJS probe',
      );
      return;
    }

    const script = `
      const Module = require('node:module');
      const loaded = new Set();
      const origLoad = Module._load;
      Module._load = function(request, parent, isMain) {
        const res = origLoad.apply(this, arguments);
        loaded.add(Module._resolveFilename(request, parent, isMain));
        return res;
      };
      (async () => {
        const { loadFeatureModules, resolveNeededToolsets } = require('./dist/features/toolset-loader.js');
        const { createAzureDevOpsServerFromModules } = require('./dist/server-core.js');
        const needed = resolveNeededToolsets({});
        const modules = await loadFeatureModules(needed);
        const mockWebApi = {
          serverUrl: 'https://dev.azure.com/test-org',
          async getWorkItemTrackingApi() {
            return {
              async getWorkItem(id) {
                return { id, rev: 1, fields: { 'System.Title': 'Lazy item' } };
              },
            };
          },
        };
        const server = createAzureDevOpsServerFromModules(
          {
            organizationUrl: 'https://dev.azure.com/test-org',
            authMethod: 'pat',
            personalAccessToken: 'test-pat',
            defaultProject: 'TestProject',
            spotlighting: false,
            dynamicWorkItemSchemas: false,
            transport: 'stdio',
          },
          modules,
          { webApiFactory: async () => mockWebApi },
        );
        const listHandler = server._requestHandlers.get('tools/list');
        const listRes = await listHandler({ method: 'tools/list', params: {} }, {});
        const snapshotBefore = [...loaded];
        const featureHandlersBeforeCall = snapshotBefore.filter(
          (f) => f.includes('/dist/features/') && f.endsWith('/feature.js'),
        );
        const interfacesBeforeCall = snapshotBefore.filter(
          (f) => f.includes('azure-devops-node-api/interfaces'),
        );
        const eventEnginesBeforeCall = snapshotBefore.filter(
          (f) => f.endsWith('/event-engine.js'),
        );

        const callHandler = server._requestHandlers.get('tools/call');
        const firstCall = await callHandler(
          { method: 'tools/call', params: { name: 'get_work_item', arguments: { workItemId: 42 } } },
          {},
        );
        const secondCall = await callHandler(
          { method: 'tools/call', params: { name: 'get_work_item', arguments: { workItemId: 42 } } },
          {},
        );
        const snapshotAfter = [...loaded];
        const featureHandlersAfterCall = snapshotAfter.filter(
          (f) => f.includes('/dist/features/') && f.endsWith('/feature.js'),
        );

        await server.close();
        process.stdout.write(JSON.stringify({
          listCount: listRes.tools.length,
          featureHandlersBeforeCall,
          interfacesBeforeCall,
          eventEnginesBeforeCall,
          featureHandlersAfterCall,
          callSucceeded: !firstCall.isError && firstCall.content[0].text.includes('Lazy item'),
          secondCallSucceeded: !secondCall.isError && secondCall.content[0].text.includes('Lazy item'),
        }));
      })().catch((err) => {
        process.stderr.write(String(err && err.stack || err));
        process.exit(1);
      });
    `;

    const result = runChildProbe<ColdProbeOutput>(script);
    assert.strictEqual(result.listCount, 106);
    assert.deepStrictEqual(result.featureHandlersBeforeCall, []);
    assert.deepStrictEqual(result.interfacesBeforeCall, []);
    assert.deepStrictEqual(result.eventEnginesBeforeCall, []);
    assert.strictEqual(result.callSucceeded, true);
    assert.strictEqual(result.secondCallSucceeded, true);
    assert.strictEqual(result.featureHandlersAfterCall.length, 1);
    assert.ok(
      result.featureHandlersAfterCall[0]?.endsWith(
        '/dist/features/work-items/get-work-item/feature.js',
      ),
      `Expected only get-work-item/feature.js to load, got: ${result.featureHandlersAfterCall.join(', ')}`,
    );
  });

  void it('never imports EventEngine when events are excluded by toolsets or disabledTools and preserves disabled-events error', (t) => {
    if (!fs.existsSync(DIST_TOOLSET_LOADER)) {
      t.skip(
        'dist/ has not been built; run npm run build to execute CJS probe',
      );
      return;
    }

    const scenarios = [
      { label: 'pr-review toolset', config: `{ toolsets: ['pr-review'] }` },
      {
        label: 'disabled event tools',
        config: `{ disabledTools: ['list_event_types', 'poll_events'] }`,
      },
    ];

    for (const scenario of scenarios) {
      const script = `
        const Module = require('node:module');
        const loaded = new Set();
        const origLoad = Module._load;
        Module._load = function(request, parent, isMain) {
          const res = origLoad.apply(this, arguments);
          loaded.add(Module._resolveFilename(request, parent, isMain));
          return res;
        };
        (async () => {
          const { loadFeatureModules, resolveNeededToolsets } = require('./dist/features/toolset-loader.js');
          const { createAzureDevOpsServerFromModules } = require('./dist/server-core.js');
          const extra = ${scenario.config};
          const needed = resolveNeededToolsets(extra);
          const modules = await loadFeatureModules(needed);
          const server = createAzureDevOpsServerFromModules(
            {
              organizationUrl: 'https://dev.azure.com/test-org',
              authMethod: 'pat',
              personalAccessToken: 'test-pat',
              defaultProject: 'TestProject',
              dynamicWorkItemSchemas: false,
              ...extra,
            },
            modules,
          );
          const eventsList = server._requestHandlers.get('events/list');
          let eventsListError = '';
          try {
            await eventsList({ method: 'events/list', params: {} }, {});
          } catch (err) {
            eventsListError = String(err && err.message || err);
          }
          await server.close();
          const eventEnginesLoaded = [...loaded].filter((f) => f.endsWith('/event-engine.js'));
          process.stdout.write(JSON.stringify({ eventEnginesLoaded, eventsListError }));
        })().catch((err) => {
          process.stderr.write(String(err && err.stack || err));
          process.exit(1);
        });
      `;

      const result = runChildProbe<DisabledEventsProbeOutput>(script);
      assert.deepStrictEqual(
        result.eventEnginesLoaded,
        [],
        `Expected zero event-engine.js loads for ${scenario.label}`,
      );
      assert.match(
        result.eventsListError,
        /Events functionality is disabled/i,
        `Expected disabled-events error for ${scenario.label}`,
      );
    }
  });
});
