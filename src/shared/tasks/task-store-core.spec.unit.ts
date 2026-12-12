import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_TASK_POLL_INTERVAL_MS,
  DEFAULT_TASK_TTL_MS,
  MAX_TASK_TTL_MS,
  MIN_TASK_TTL_MS,
  cancelTask,
  clampTaskTtlMs,
  completeTask,
  createTask,
  createTaskStoreState,
  getTask,
  isTerminalTaskStatus,
  listTasksPage,
  pruneExpiredTasks,
  toMcpTaskWire,
} from './task-store-core.ts';

const T0 = 1_700_000_000_000;

void describe('task-store-core unit tests', () => {
  void it('clamps TTL values across undefined, null, non-finite, below-min, above-max, and fractional inputs', () => {
    assert.strictEqual(clampTaskTtlMs(undefined), DEFAULT_TASK_TTL_MS);
    assert.strictEqual(clampTaskTtlMs(null), MAX_TASK_TTL_MS);
    assert.strictEqual(clampTaskTtlMs(Number.NaN), DEFAULT_TASK_TTL_MS);
    assert.strictEqual(
      clampTaskTtlMs(Number.POSITIVE_INFINITY),
      DEFAULT_TASK_TTL_MS,
    );
    assert.strictEqual(clampTaskTtlMs(0), MIN_TASK_TTL_MS);
    assert.strictEqual(clampTaskTtlMs(-500), MIN_TASK_TTL_MS);
    assert.strictEqual(clampTaskTtlMs(999_999_999), MAX_TASK_TTL_MS);
    assert.strictEqual(clampTaskTtlMs(12_345.9), 12_345);
  });

  void it('normalizes TaskStoreConfig bounds and classifies terminal statuses', () => {
    const state = createTaskStoreState({
      maxTasks: 0,
      minTtlMs: 2_000,
      maxTtlMs: 1_000,
      defaultTtlMs: 500,
      defaultPollIntervalMs: 10,
    });
    assert.deepStrictEqual(state.config, {
      maxTasks: 1,
      minTtlMs: 2_000,
      maxTtlMs: 2_000,
      defaultTtlMs: 2_000,
      defaultPollIntervalMs: 100,
    });

    assert.strictEqual(isTerminalTaskStatus('working'), false);
    assert.strictEqual(isTerminalTaskStatus('input_required'), false);
    assert.strictEqual(isTerminalTaskStatus('completed'), true);
    assert.strictEqual(isTerminalTaskStatus('failed'), true);
    assert.strictEqual(isTerminalTaskStatus('cancelled'), true);
  });

  void it('creates, gets, completes, and rejects transitions on terminal or missing tasks immutably', () => {
    const s0 = createTaskStoreState<string>();

    const emptyId = createTask(s0, {
      taskId: '   ',
      toolName: 'get_me',
      nowMs: T0,
    });
    assert.strictEqual(emptyId.ok, false);
    assert.strictEqual(emptyId.error.code, 'invalid_task_id');

    const created = createTask(s0, {
      taskId: 'task-1',
      toolName: 'get_me',
      nowMs: T0,
      requestedTtl: 10_000,
      statusMessage: 'Running get_me',
    });
    assert.strictEqual(created.ok, true);
    assert.strictEqual(s0.tasks.size, 0);
    assert.strictEqual(created.value.record.status, 'working');

    const wireWorking = toMcpTaskWire(created.value.record);
    assert.strictEqual(wireWorking.pollInterval, DEFAULT_TASK_POLL_INTERVAL_MS);
    assert.strictEqual(wireWorking.statusMessage, 'Running get_me');

    const dup = createTask(created.value.state, {
      taskId: 'task-1',
      toolName: 'get_me',
      nowMs: T0 + 1,
    });
    assert.strictEqual(dup.ok, false);
    assert.strictEqual(dup.error.code, 'invalid_task_id');

    const fetched = getTask(created.value.state, 'task-1', T0 + 500);
    assert.strictEqual(fetched.ok, true);
    assert.strictEqual(fetched.value.record.taskId, 'task-1');

    const missingGet = getTask(created.value.state, 'nope', T0 + 500);
    assert.strictEqual(missingGet.ok, false);
    assert.strictEqual(missingGet.error.code, 'not_found');

    const missingComplete = completeTask(created.value.state, {
      taskId: 'nope',
      status: 'completed',
      result: 'ok',
      nowMs: T0 + 600,
    });
    assert.strictEqual(missingComplete.ok, false);
    assert.strictEqual(missingComplete.error.code, 'not_found');

    const completed = completeTask(created.value.state, {
      taskId: 'task-1',
      status: 'completed',
      result: 'payload',
      nowMs: T0 + 1_000,
      statusMessage: 'Done',
    });
    assert.strictEqual(completed.ok, true);
    assert.strictEqual(completed.value.record.status, 'completed');
    assert.strictEqual(completed.value.record.result, 'payload');
    const wireCompleted = toMcpTaskWire(completed.value.record);
    assert.strictEqual(wireCompleted.pollInterval, undefined);
    assert.strictEqual(wireCompleted.statusMessage, 'Done');

    const secondComplete = completeTask(completed.value.state, {
      taskId: 'task-1',
      status: 'failed',
      result: 'err',
      nowMs: T0 + 1_100,
    });
    assert.strictEqual(secondComplete.ok, false);
    assert.strictEqual(secondComplete.error.code, 'already_terminal');

    const cancelTerminal = cancelTask(completed.value.state, {
      taskId: 'task-1',
      nowMs: T0 + 1_200,
    });
    assert.strictEqual(cancelTerminal.ok, false);
    assert.strictEqual(cancelTerminal.error.code, 'already_terminal');
  });

  void it('cancels working tasks and rejects cancellation of missing tasks', () => {
    const s0 = createTaskStoreState<string>();
    const missing = cancelTask(s0, { taskId: 'missing', nowMs: T0 });
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.error.code, 'not_found');

    const c1 = createTask(s0, {
      taskId: 'task-cancel',
      toolName: 'list_projects',
      nowMs: T0,
    });
    assert.strictEqual(c1.ok, true);
    const wireNoMsg = toMcpTaskWire(c1.value.record);
    assert.strictEqual(wireNoMsg.statusMessage, undefined);

    const cancelled = cancelTask(c1.value.state, {
      taskId: 'task-cancel',
      nowMs: T0 + 250,
    });
    assert.strictEqual(cancelled.ok, true);
    assert.strictEqual(cancelled.value.record.status, 'cancelled');
    assert.strictEqual(
      cancelled.value.record.statusMessage,
      'Task cancelled by client',
    );

    const c2 = createTask(cancelled.value.state, {
      taskId: 'task-cancel-custom',
      toolName: 'list_projects',
      nowMs: T0 + 300,
    });
    assert.strictEqual(c2.ok, true);
    const cancelledCustom = cancelTask(c2.value.state, {
      taskId: 'task-cancel-custom',
      nowMs: T0 + 350,
      statusMessage: 'Session closing',
    });
    assert.strictEqual(cancelledCustom.ok, true);
    assert.strictEqual(
      cancelledCustom.value.record.statusMessage,
      'Session closing',
    );
  });

  void it('evicts expired tasks first, then oldest terminal tasks, and rejects when all active slots are full', () => {
    let state = createTaskStoreState<string>({ maxTasks: 2 });

    const r1 = createTask(state, {
      taskId: 't1',
      toolName: 'tool_a',
      nowMs: T0,
      requestedTtl: 5_000,
    });
    assert.strictEqual(r1.ok, true);
    state = r1.value.state;

    const r2 = createTask(state, {
      taskId: 't2',
      toolName: 'tool_b',
      nowMs: T0 + 100,
      requestedTtl: 5_000,
    });
    assert.strictEqual(r2.ok, true);
    state = r2.value.state;

    // Both active -> capacity exceeded
    const r3Blocked = createTask(state, {
      taskId: 't3',
      toolName: 'tool_c',
      nowMs: T0 + 200,
    });
    assert.strictEqual(r3Blocked.ok, false);
    assert.strictEqual(r3Blocked.error.code, 'capacity_exceeded');

    // Complete t2 at T0+300 and t1 at T0+400 -> t2 is oldest terminal
    const c2 = completeTask(state, {
      taskId: 't2',
      status: 'completed',
      result: 'ok2',
      nowMs: T0 + 300,
    });
    assert.strictEqual(c2.ok, true);
    const c1 = completeTask(c2.value.state, {
      taskId: 't1',
      status: 'failed',
      result: 'err1',
      nowMs: T0 + 400,
    });
    assert.strictEqual(c1.ok, true);

    const r3 = createTask(c1.value.state, {
      taskId: 't3',
      toolName: 'tool_c',
      nowMs: T0 + 500,
      requestedTtl: 5_000,
    });
    assert.strictEqual(r3.ok, true);
    assert.strictEqual(r3.value.state.tasks.has('t2'), false);
    assert.strictEqual(r3.value.state.tasks.has('t1'), true);
    assert.strictEqual(r3.value.state.tasks.has('t3'), true);

    // Complete t3 at T0+600 (newer than t1 at T0+400) so t1 is evicted next
    const c3 = completeTask(r3.value.state, {
      taskId: 't3',
      status: 'completed',
      result: 'ok3',
      nowMs: T0 + 600,
    });
    assert.strictEqual(c3.ok, true);
    const r4 = createTask(c3.value.state, {
      taskId: 't4',
      toolName: 'tool_d',
      nowMs: T0 + 700,
      requestedTtl: 5_000,
    });
    assert.strictEqual(r4.ok, true);
    assert.strictEqual(r4.value.state.tasks.has('t1'), false);
    assert.strictEqual(r4.value.state.tasks.has('t3'), true);
    assert.strictEqual(r4.value.state.tasks.has('t4'), true);

    // Prune after TTL expiry
    const pruned = pruneExpiredTasks(r4.value.state, T0 + 10_000);
    assert.strictEqual(pruned.state.tasks.size, 0);
    assert.deepStrictEqual([...pruned.expiredTaskIds].sort(), ['t3', 't4']);
  });

  void it('paginates tasks deterministically and rejects invalid cursors', () => {
    let state = createTaskStoreState<string>();
    for (const [taskId, createdAt] of [
      ['b', T0],
      ['a', T0],
      ['d', T0],
      ['c', T0 + 10],
    ] as const) {
      const res = createTask(state, {
        taskId,
        toolName: 'get_me',
        nowMs: createdAt,
      });
      assert.strictEqual(res.ok, true);
      state = res.value.state;
    }

    const defaultPage = listTasksPage(state, { nowMs: T0 + 20 });
    assert.strictEqual(defaultPage.ok, true);
    assert.deepStrictEqual(
      defaultPage.value.tasks.map((t) => t.taskId),
      ['a', 'b', 'd', 'c'],
    );
    assert.strictEqual(defaultPage.value.nextCursor, undefined);

    const page1 = listTasksPage(state, { nowMs: T0 + 20, pageSize: 2 });
    assert.strictEqual(page1.ok, true);
    assert.deepStrictEqual(
      page1.value.tasks.map((t) => t.taskId),
      ['a', 'b'],
    );
    assert.strictEqual(page1.value.nextCursor, '2');

    const page2 = listTasksPage(state, {
      nowMs: T0 + 20,
      cursor: page1.value.nextCursor,
      pageSize: 2,
    });
    assert.strictEqual(page2.ok, true);
    assert.deepStrictEqual(
      page2.value.tasks.map((t) => t.taskId),
      ['d', 'c'],
    );
    assert.strictEqual(page2.value.nextCursor, undefined);

    const badCursor1 = listTasksPage(state, { nowMs: T0 + 20, cursor: '-1' });
    assert.strictEqual(badCursor1.ok, false);
    assert.strictEqual(badCursor1.error.code, 'invalid_cursor');

    const badCursor2 = listTasksPage(state, {
      nowMs: T0 + 20,
      cursor: '99999999999999999999999999',
    });
    assert.strictEqual(badCursor2.ok, false);
    assert.strictEqual(badCursor2.error.code, 'invalid_cursor');
  });
});
