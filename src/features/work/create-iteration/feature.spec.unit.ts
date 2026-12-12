import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { TreeStructureGroup } from 'azure-devops-node-api/interfaces/WorkItemTrackingInterfaces.js';
import {
  AzureDevOpsError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { makeWorkPlanningCtx } from '../../../shared/test/work-planning-session.ts';
import { createIteration } from './feature.ts';

void describe('createIteration', () => {
  void it('posts a name-only node under the iteration root', async () => {
    const createOrUpdateClassificationNode = mock.fn((..._args: unknown[]) =>
      Promise.resolve({
        id: 7,
        identifier: '10000000-0000-4000-8000-000000000007',
        name: 'Sprint 7',
        path: '\\Demo\\Iteration\\Sprint 7',
      }),
    );
    const { webApi } = makeWorkPlanningCtx({
      witApi: { createOrUpdateClassificationNode },
    });

    const result = await createIteration(webApi, {
      projectId: 'Demo',
      name: ' Sprint 7 ',
    });

    assert.deepStrictEqual(
      createOrUpdateClassificationNode.mock.calls[0]?.arguments,
      [{ name: 'Sprint 7' }, 'Demo', TreeStructureGroup.Iterations, undefined],
    );
    assert.strictEqual(
      result.iteration.identifier,
      '10000000-0000-4000-8000-000000000007',
    );
    assert.strictEqual(result.projectId, 'Demo');
  });

  void it('posts dates and a normalized parent path', async () => {
    const createOrUpdateClassificationNode = mock.fn((..._args: unknown[]) =>
      Promise.resolve({ name: 'Sprint 8' }),
    );
    const { webApi } = makeWorkPlanningCtx({
      witApi: { createOrUpdateClassificationNode },
    });

    await createIteration(webApi, {
      projectId: 'Demo',
      name: 'Sprint 8',
      parentPath: '\\Demo\\Iteration\\Release 1',
      startDate: '2026-12-14',
      finishDate: '2026-12-25',
    });

    const args =
      createOrUpdateClassificationNode.mock.calls[0]?.arguments ?? [];
    assert.deepStrictEqual(args[0], {
      name: 'Sprint 8',
      attributes: {
        startDate: new Date('2026-12-14T00:00:00Z'),
        finishDate: new Date('2026-12-25T00:00:00Z'),
      },
    });
    assert.strictEqual(args[3], 'Release 1');
  });

  void it('rejects invalid names and dates before any network call', async () => {
    const { webApi } = makeWorkPlanningCtx();
    const getWit = webApi.getWorkItemTrackingApi as unknown as ReturnType<
      typeof mock.fn
    >;
    await assert.rejects(
      () => createIteration(webApi, { projectId: 'Demo', name: 'a\\b' }),
      AzureDevOpsValidationError,
    );
    await assert.rejects(
      () =>
        createIteration(webApi, {
          projectId: 'Demo',
          name: 'S',
          startDate: '2026-12-25',
          finishDate: '2026-12-14',
        }),
      AzureDevOpsValidationError,
    );
    assert.strictEqual(getWit.mock.callCount(), 0);
  });

  void it('reports an empty response and maps conflicts and failures', async () => {
    const empty = makeWorkPlanningCtx({
      witApi: {
        createOrUpdateClassificationNode: () => Promise.resolve(undefined),
      },
    });
    await assert.rejects(
      () => createIteration(empty.webApi, { projectId: 'Demo', name: 'S' }),
      AzureDevOpsResourceNotFoundError,
    );

    const conflict = makeWorkPlanningCtx({
      witApi: {
        createOrUpdateClassificationNode: () =>
          Promise.reject(
            Object.assign(new Error('Conflict'), {
              statusCode: 409,
              result: { message: 'VS402371: node exists' },
            }),
          ),
      },
    });
    await assert.rejects(
      () => createIteration(conflict.webApi, { projectId: 'Demo', name: 'S' }),
      (error: unknown) =>
        error instanceof AzureDevOpsError &&
        error.message.includes('VS402371: node exists'),
    );
  });
});
