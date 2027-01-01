import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import {
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { makeWorkPlanningCtx } from '../../../shared/test/work-planning-session.ts';
import { listBacklogs } from './feature.ts';

void describe('listBacklogs', () => {
  void it('passes the team context and returns normalized backlog levels', async () => {
    const getBacklogs = mock.fn((..._args: unknown[]) =>
      Promise.resolve([
        { id: 'Microsoft.TaskCategory', name: 'Tasks', rank: 0, type: 2 },
        {
          id: 'Microsoft.EpicCategory',
          name: 'Epics',
          rank: 4,
          type: 0,
          workItemTypes: [{ name: 'Epic' }],
        },
      ]),
    );
    const { webApi } = makeWorkPlanningCtx({ workApi: { getBacklogs } });

    const result = await listBacklogs(webApi, {
      projectId: 'Demo',
      teamId: 'Demo Team',
    });

    assert.deepStrictEqual(getBacklogs.mock.calls[0]?.arguments, [
      { project: 'Demo', team: 'Demo Team' },
    ]);
    assert.strictEqual(result.count, 2);
    assert.deepStrictEqual(
      result.backlogs.map((b) => b.id),
      ['Microsoft.EpicCategory', 'Microsoft.TaskCategory'],
    );
    assert.strictEqual(result.teamId, 'Demo Team');
  });

  void it('returns an empty list when the service returns an empty array', async () => {
    const { webApi } = makeWorkPlanningCtx({
      workApi: { getBacklogs: () => Promise.resolve([]) },
    });
    const result = await listBacklogs(webApi, { projectId: 'Demo' });
    assert.deepStrictEqual(result, {
      projectId: 'Demo',
      teamId: undefined,
      count: 0,
      backlogs: [],
    });
  });

  void it('throws AzureDevOpsResourceNotFoundError when the service returns null or undefined on 404', async () => {
    const { webApi } = makeWorkPlanningCtx({
      workApi: { getBacklogs: () => Promise.resolve(undefined) },
    });
    await assert.rejects(
      () => listBacklogs(webApi, { projectId: 'NoSuchProject' }),
      AzureDevOpsResourceNotFoundError,
    );
  });

  void it('maps HTTP failures to typed errors', async () => {
    const forbidden = makeWorkPlanningCtx({
      workApi: {
        getBacklogs: () =>
          Promise.reject(Object.assign(new Error('nope'), { statusCode: 403 })),
      },
    });
    await assert.rejects(
      () => listBacklogs(forbidden.webApi, { projectId: 'Demo' }),
      AzureDevOpsPermissionError,
    );
    const boom = makeWorkPlanningCtx({
      workApi: { getBacklogs: () => Promise.reject(new Error('boom')) },
    });
    await assert.rejects(
      () => listBacklogs(boom.webApi, { projectId: 'Demo' }),
      AzureDevOpsError,
    );
  });
});
