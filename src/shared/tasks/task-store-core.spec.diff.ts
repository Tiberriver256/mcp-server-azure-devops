import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CancelTaskResultSchema,
  CreateTaskResultSchema,
  GetTaskResultSchema,
  ListTasksResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  cancelTask,
  completeTask,
  createTask,
  createTaskStoreState,
  getTask,
  listTasksPage,
  toMcpTaskWire,
} from './task-store-core.ts';

const T0 = 1_700_000_000_000;

void describe('task-store-core differential tests vs MCP SDK Task schemas', () => {
  void it('emits wire objects accepted by CreateTaskResultSchema, GetTaskResultSchema, ListTasksResultSchema, and CancelTaskResultSchema', () => {
    const s0 = createTaskStoreState<{
      content: Array<{ type: 'text'; text: string }>;
    }>();

    const created1 = createTask(s0, {
      taskId: 'task-alpha',
      toolName: 'list_projects',
      nowMs: T0,
      requestedTtl: 30_000,
    });
    assert.strictEqual(created1.ok, true);

    const createWire = CreateTaskResultSchema.parse({
      task: toMcpTaskWire(created1.value.record),
    });
    assert.strictEqual(createWire.task.taskId, 'task-alpha');
    assert.strictEqual(createWire.task.status, 'working');

    const fetched = getTask(created1.value.state, 'task-alpha', T0 + 100);
    assert.strictEqual(fetched.ok, true);
    const getWire = GetTaskResultSchema.parse(
      toMcpTaskWire(fetched.value.record),
    );
    assert.strictEqual(getWire.taskId, 'task-alpha');
    assert.strictEqual(getWire.status, 'working');

    const created2 = createTask(created1.value.state, {
      taskId: 'task-beta',
      toolName: 'get_me',
      nowMs: T0 + 200,
      requestedTtl: null,
    });
    assert.strictEqual(created2.ok, true);

    const completed2 = completeTask(created2.value.state, {
      taskId: 'task-beta',
      status: 'completed',
      result: { content: [{ type: 'text', text: '{"ok":true}' }] },
      nowMs: T0 + 300,
    });
    assert.strictEqual(completed2.ok, true);

    const cancelled1 = cancelTask(completed2.value.state, {
      taskId: 'task-alpha',
      nowMs: T0 + 400,
    });
    assert.strictEqual(cancelled1.ok, true);

    const cancelWire = CancelTaskResultSchema.parse(
      toMcpTaskWire(cancelled1.value.record),
    );
    assert.strictEqual(cancelWire.taskId, 'task-alpha');
    assert.strictEqual(cancelWire.status, 'cancelled');

    const listed = listTasksPage(cancelled1.value.state, {
      nowMs: T0 + 500,
      pageSize: 1,
    });
    assert.strictEqual(listed.ok, true);
    const listWire = ListTasksResultSchema.parse({
      tasks: [...listed.value.tasks],
      ...(listed.value.nextCursor !== undefined
        ? { nextCursor: listed.value.nextCursor }
        : {}),
    });
    assert.strictEqual(listWire.tasks.length, 1);
    assert.strictEqual(listWire.nextCursor, '1');
  });
});
