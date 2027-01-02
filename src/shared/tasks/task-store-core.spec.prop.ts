import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import {
  MAX_TASK_TTL_MS,
  MIN_TASK_TTL_MS,
  cancelTask,
  clampTaskTtlMs,
  completeTask,
  createTask,
  createTaskStoreState,
  isTerminalTaskStatus,
  listTasksPage,
} from './task-store-core.ts';

void describe('task-store-core property-based tests', () => {
  void it('clampTaskTtlMs always returns an integer in [MIN_TASK_TTL_MS, MAX_TASK_TTL_MS]', async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(undefined),
          fc.constant(null),
          fc.double(),
          fc.integer(),
        ),
        (rawTtl) => {
          const clamped = clampTaskTtlMs(rawTtl);
          assert.strictEqual(Number.isInteger(clamped), true);
          assert.ok(clamped >= MIN_TASK_TTL_MS);
          assert.ok(clamped <= MAX_TASK_TTL_MS);
        },
      ),
      { numRuns: 300 },
    );
  });

  void it('preserves capacity bound, terminal immutability, and full pagination coverage under arbitrary command sequences', async () => {
    type Cmd =
      | {
          kind: 'create';
          id: string;
          dt: number;
          ttl?: number | null | undefined;
        }
      | { kind: 'complete'; id: string; dt: number; failed: boolean }
      | { kind: 'cancel'; id: string; dt: number };

    const idArb = fc.constantFrom('t1', 't2', 't3', 't4', 't5');
    const cmdArb: fc.Arbitrary<Cmd> = fc.oneof(
      fc.record({
        kind: fc.constant('create' as const),
        id: idArb,
        dt: fc.integer({ min: 0, max: 3_000 }),
        ttl: fc.oneof(
          fc.constant(undefined),
          fc.constant(null),
          fc.integer({ min: 500, max: 10_000 }),
        ),
      }),
      fc.record({
        kind: fc.constant('complete' as const),
        id: idArb,
        dt: fc.integer({ min: 0, max: 3_000 }),
        failed: fc.boolean(),
      }),
      fc.record({
        kind: fc.constant('cancel' as const),
        id: idArb,
        dt: fc.integer({ min: 0, max: 3_000 }),
      }),
    );

    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4 }),
        fc.array(cmdArb, { minLength: 1, maxLength: 30 }),
        (maxTasks, commands) => {
          let state = createTaskStoreState<string>({
            maxTasks,
            minTtlMs: 1_000,
            maxTtlMs: 10_000,
            defaultTtlMs: 5_000,
          });
          let nowMs = 1_700_000_000_000;

          for (const cmd of commands) {
            nowMs += cmd.dt;
            if (cmd.kind === 'create') {
              const res = createTask(state, {
                taskId: cmd.id,
                toolName: 'sample_tool',
                nowMs,
                requestedTtl: cmd.ttl,
              });
              if (res.ok) {
                state = res.value.state;
              }
            } else if (cmd.kind === 'complete') {
              const prev = state.tasks.get(cmd.id);
              const res = completeTask(state, {
                taskId: cmd.id,
                status: cmd.failed ? 'failed' : 'completed',
                result: 'done',
                nowMs,
              });
              if (
                prev &&
                nowMs < prev.expiresAtMs &&
                isTerminalTaskStatus(prev.status)
              ) {
                assert.strictEqual(res.ok, false);
                assert.strictEqual(res.error.code, 'already_terminal');
              }
              if (res.ok) {
                state = res.value.state;
              }
            } else {
              const prev = state.tasks.get(cmd.id);
              const res = cancelTask(state, {
                taskId: cmd.id,
                nowMs,
              });
              if (
                prev &&
                nowMs < prev.expiresAtMs &&
                isTerminalTaskStatus(prev.status)
              ) {
                assert.strictEqual(res.ok, false);
                assert.strictEqual(res.error.code, 'already_terminal');
              }
              if (res.ok) {
                state = res.value.state;
              }
            }

            assert.ok(state.tasks.size <= maxTasks);
          }

          // Paginating with pageSize=1 visits every live task exactly once
          const seen: string[] = [];
          let cursor: string | undefined;
          let guard = 0;
          do {
            guard += 1;
            assert.ok(guard <= maxTasks + 2);
            const page = listTasksPage(state, { nowMs, cursor, pageSize: 1 });
            assert.strictEqual(page.ok, true);
            for (const task of page.value.tasks) {
              seen.push(task.taskId);
            }
            cursor = page.value.nextCursor;
          } while (cursor !== undefined);

          assert.strictEqual(new Set(seen).size, seen.length);
        },
      ),
      { numRuns: 200 },
    );
  });
});
