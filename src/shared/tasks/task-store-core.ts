import type { McpCallToolResult } from '../registry/tool-registry.ts';

export const DEFAULT_TASK_TTL_MS = 60_000;
export const MIN_TASK_TTL_MS = 1_000;
export const MAX_TASK_TTL_MS = 600_000;
export const DEFAULT_TASK_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_MAX_TASKS = 100;
export const DEFAULT_TASK_PAGE_SIZE = 50;
export const MAX_TASK_PAGE_SIZE = 100;

export type TaskStatus =
  | 'working'
  | 'input_required'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type TerminalTaskStatus = 'completed' | 'failed' | 'cancelled';

export interface McpTaskWire {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly ttl: number | null;
  readonly createdAt: string;
  readonly lastUpdatedAt: string;
  readonly pollInterval?: number;
  readonly statusMessage?: string;
}

export interface TaskRecord<TResult = McpCallToolResult> {
  readonly taskId: string;
  readonly toolName: string;
  readonly status: TaskStatus;
  readonly ttlMs: number;
  readonly createdAtMs: number;
  readonly lastUpdatedAtMs: number;
  readonly expiresAtMs: number;
  readonly pollIntervalMs: number;
  readonly statusMessage?: string;
  readonly result?: TResult;
}

export interface TaskStoreConfig {
  readonly maxTasks: number;
  readonly defaultTtlMs: number;
  readonly maxTtlMs: number;
  readonly minTtlMs: number;
  readonly defaultPollIntervalMs: number;
}

export interface TaskStoreState<TResult = McpCallToolResult> {
  readonly config: TaskStoreConfig;
  readonly tasks: ReadonlyMap<string, TaskRecord<TResult>>;
}

export type TaskStoreErrorCode =
  | 'not_found'
  | 'already_terminal'
  | 'capacity_exceeded'
  | 'invalid_cursor'
  | 'invalid_task_id';

export interface TaskStoreError {
  readonly code: TaskStoreErrorCode;
  readonly message: string;
}

export type TaskStoreOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: TaskStoreError };

export interface CreateTaskInput {
  readonly taskId: string;
  readonly toolName: string;
  readonly nowMs: number;
  readonly requestedTtl?: number | null | undefined;
  readonly statusMessage?: string | undefined;
}

export interface CompleteTaskInput<TResult> {
  readonly taskId: string;
  readonly status: 'completed' | 'failed';
  readonly result: TResult;
  readonly nowMs: number;
  readonly statusMessage?: string | undefined;
}

export interface CancelTaskInput {
  readonly taskId: string;
  readonly nowMs: number;
  readonly statusMessage?: string | undefined;
}

export interface ListTasksPageInput {
  readonly nowMs: number;
  readonly cursor?: string | undefined;
  readonly pageSize?: number | undefined;
}

const DEFAULT_TASK_STORE_CONFIG: TaskStoreConfig = {
  maxTasks: DEFAULT_MAX_TASKS,
  defaultTtlMs: DEFAULT_TASK_TTL_MS,
  maxTtlMs: MAX_TASK_TTL_MS,
  minTtlMs: MIN_TASK_TTL_MS,
  defaultPollIntervalMs: DEFAULT_TASK_POLL_INTERVAL_MS,
};

export function isTerminalTaskStatus(
  status: TaskStatus,
): status is TerminalTaskStatus {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

export function clampTaskTtlMs(
  requestedTtl: number | null | undefined,
  config: Pick<
    TaskStoreConfig,
    'defaultTtlMs' | 'minTtlMs' | 'maxTtlMs'
  > = DEFAULT_TASK_STORE_CONFIG,
): number {
  if (requestedTtl === null) {
    return config.maxTtlMs;
  }
  if (requestedTtl === undefined || !Number.isFinite(requestedTtl)) {
    return config.defaultTtlMs;
  }
  const truncated = Math.trunc(requestedTtl);
  return Math.min(config.maxTtlMs, Math.max(config.minTtlMs, truncated));
}

export function createTaskStoreState<TResult = McpCallToolResult>(
  overrides?: Partial<TaskStoreConfig>,
): TaskStoreState<TResult> {
  const minTtlMs = Math.max(
    1,
    Math.trunc(overrides?.minTtlMs ?? DEFAULT_TASK_STORE_CONFIG.minTtlMs),
  );
  const maxTtlMs = Math.max(
    minTtlMs,
    Math.trunc(overrides?.maxTtlMs ?? DEFAULT_TASK_STORE_CONFIG.maxTtlMs),
  );
  const defaultTtlMs = Math.min(
    maxTtlMs,
    Math.max(
      minTtlMs,
      Math.trunc(
        overrides?.defaultTtlMs ?? DEFAULT_TASK_STORE_CONFIG.defaultTtlMs,
      ),
    ),
  );
  const maxTasks = Math.max(
    1,
    Math.trunc(overrides?.maxTasks ?? DEFAULT_TASK_STORE_CONFIG.maxTasks),
  );
  const defaultPollIntervalMs = Math.max(
    100,
    Math.trunc(
      overrides?.defaultPollIntervalMs ??
        DEFAULT_TASK_STORE_CONFIG.defaultPollIntervalMs,
    ),
  );

  return {
    config: {
      maxTasks,
      defaultTtlMs,
      maxTtlMs,
      minTtlMs,
      defaultPollIntervalMs,
    },
    tasks: new Map<string, TaskRecord<TResult>>(),
  };
}

export function toMcpTaskWire<TResult>(
  record: TaskRecord<TResult>,
): McpTaskWire {
  return {
    taskId: record.taskId,
    status: record.status,
    ttl: record.ttlMs,
    createdAt: new Date(record.createdAtMs).toISOString(),
    lastUpdatedAt: new Date(record.lastUpdatedAtMs).toISOString(),
    ...(!isTerminalTaskStatus(record.status)
      ? { pollInterval: record.pollIntervalMs }
      : {}),
    ...(record.statusMessage !== undefined
      ? { statusMessage: record.statusMessage }
      : {}),
  };
}

export function pruneExpiredTasks<TResult>(
  state: TaskStoreState<TResult>,
  nowMs: number,
): {
  readonly state: TaskStoreState<TResult>;
  readonly expiredTaskIds: readonly string[];
} {
  const expiredTaskIds: string[] = [];
  for (const [taskId, record] of state.tasks) {
    if (nowMs >= record.expiresAtMs) {
      expiredTaskIds.push(taskId);
    }
  }
  if (expiredTaskIds.length === 0) {
    return { state, expiredTaskIds };
  }
  const nextTasks = new Map(state.tasks);
  for (const taskId of expiredTaskIds) {
    nextTasks.delete(taskId);
  }
  return {
    state: { config: state.config, tasks: nextTasks },
    expiredTaskIds,
  };
}

function findOldestTerminalTaskId<TResult>(
  tasks: ReadonlyMap<string, TaskRecord<TResult>>,
): string | undefined {
  let oldestId: string | undefined;
  let oldestUpdatedAtMs = Infinity;
  for (const [taskId, record] of tasks) {
    if (
      isTerminalTaskStatus(record.status) &&
      record.lastUpdatedAtMs < oldestUpdatedAtMs
    ) {
      oldestId = taskId;
      oldestUpdatedAtMs = record.lastUpdatedAtMs;
    }
  }
  return oldestId;
}

export function createTask<TResult = McpCallToolResult>(
  state: TaskStoreState<TResult>,
  input: CreateTaskInput,
): TaskStoreOutcome<{
  readonly state: TaskStoreState<TResult>;
  readonly record: TaskRecord<TResult>;
}> {
  if (input.taskId.trim().length === 0) {
    return {
      ok: false,
      error: {
        code: 'invalid_task_id',
        message: 'Task ID must be a non-empty string',
      },
    };
  }

  const pruned = pruneExpiredTasks(state, input.nowMs).state;
  if (pruned.tasks.has(input.taskId)) {
    return {
      ok: false,
      error: {
        code: 'invalid_task_id',
        message: `Task '${input.taskId}' already exists`,
      },
    };
  }

  const nextTasks = new Map(pruned.tasks);
  if (nextTasks.size >= pruned.config.maxTasks) {
    const evictId = findOldestTerminalTaskId(nextTasks);
    if (evictId === undefined) {
      return {
        ok: false,
        error: {
          code: 'capacity_exceeded',
          message: `Maximum active task capacity (${pruned.config.maxTasks}) reached`,
        },
      };
    }
    nextTasks.delete(evictId);
  }

  const ttlMs = clampTaskTtlMs(input.requestedTtl, pruned.config);
  const record: TaskRecord<TResult> = {
    taskId: input.taskId,
    toolName: input.toolName,
    status: 'working',
    ttlMs,
    createdAtMs: input.nowMs,
    lastUpdatedAtMs: input.nowMs,
    expiresAtMs: input.nowMs + ttlMs,
    pollIntervalMs: pruned.config.defaultPollIntervalMs,
    ...(input.statusMessage !== undefined
      ? { statusMessage: input.statusMessage }
      : {}),
  };
  nextTasks.set(record.taskId, record);

  return {
    ok: true,
    value: {
      state: { config: pruned.config, tasks: nextTasks },
      record,
    },
  };
}

export function getTask<TResult = McpCallToolResult>(
  state: TaskStoreState<TResult>,
  taskId: string,
  nowMs: number,
): TaskStoreOutcome<{
  readonly state: TaskStoreState<TResult>;
  readonly record: TaskRecord<TResult>;
}> {
  const pruned = pruneExpiredTasks(state, nowMs).state;
  const record = pruned.tasks.get(taskId);
  if (!record) {
    return {
      ok: false,
      error: {
        code: 'not_found',
        message: `Task '${taskId}' not found`,
      },
    };
  }
  return {
    ok: true,
    value: { state: pruned, record },
  };
}

export function completeTask<TResult = McpCallToolResult>(
  state: TaskStoreState<TResult>,
  input: CompleteTaskInput<TResult>,
): TaskStoreOutcome<{
  readonly state: TaskStoreState<TResult>;
  readonly record: TaskRecord<TResult>;
}> {
  const pruned = pruneExpiredTasks(state, input.nowMs).state;
  const existing = pruned.tasks.get(input.taskId);
  if (!existing) {
    return {
      ok: false,
      error: {
        code: 'not_found',
        message: `Task '${input.taskId}' not found`,
      },
    };
  }
  if (isTerminalTaskStatus(existing.status)) {
    return {
      ok: false,
      error: {
        code: 'already_terminal',
        message: `Task '${input.taskId}' is already in terminal status '${existing.status}'`,
      },
    };
  }

  const updated: TaskRecord<TResult> = {
    ...existing,
    status: input.status,
    result: input.result,
    lastUpdatedAtMs: input.nowMs,
    expiresAtMs: input.nowMs + existing.ttlMs,
    ...(input.statusMessage !== undefined
      ? { statusMessage: input.statusMessage }
      : {}),
  };
  const nextTasks = new Map(pruned.tasks);
  nextTasks.set(updated.taskId, updated);

  return {
    ok: true,
    value: {
      state: { config: pruned.config, tasks: nextTasks },
      record: updated,
    },
  };
}

export function cancelTask<TResult = McpCallToolResult>(
  state: TaskStoreState<TResult>,
  input: CancelTaskInput,
): TaskStoreOutcome<{
  readonly state: TaskStoreState<TResult>;
  readonly record: TaskRecord<TResult>;
}> {
  const pruned = pruneExpiredTasks(state, input.nowMs).state;
  const existing = pruned.tasks.get(input.taskId);
  if (!existing) {
    return {
      ok: false,
      error: {
        code: 'not_found',
        message: `Task '${input.taskId}' not found`,
      },
    };
  }
  if (isTerminalTaskStatus(existing.status)) {
    return {
      ok: false,
      error: {
        code: 'already_terminal',
        message: `Cannot cancel task '${input.taskId}' in terminal status '${existing.status}'`,
      },
    };
  }

  const updated: TaskRecord<TResult> = {
    ...existing,
    status: 'cancelled',
    lastUpdatedAtMs: input.nowMs,
    expiresAtMs: input.nowMs + existing.ttlMs,
    statusMessage: input.statusMessage ?? 'Task cancelled by client',
  };
  const nextTasks = new Map(pruned.tasks);
  nextTasks.set(updated.taskId, updated);

  return {
    ok: true,
    value: {
      state: { config: pruned.config, tasks: nextTasks },
      record: updated,
    },
  };
}

function parseTaskCursor(cursor: string | undefined): number | null {
  if (cursor === undefined) {
    return 0;
  }
  if (!/^\d+$/.test(cursor)) {
    return null;
  }
  const offset = Number(cursor);
  return Number.isSafeInteger(offset) ? offset : null;
}

export function listTasksPage<TResult = McpCallToolResult>(
  state: TaskStoreState<TResult>,
  input: ListTasksPageInput,
): TaskStoreOutcome<{
  readonly state: TaskStoreState<TResult>;
  readonly tasks: readonly McpTaskWire[];
  readonly nextCursor?: string;
}> {
  const offset = parseTaskCursor(input.cursor);
  if (offset === null) {
    return {
      ok: false,
      error: {
        code: 'invalid_cursor',
        message: `Invalid tasks/list cursor '${String(input.cursor)}'`,
      },
    };
  }

  const pruned = pruneExpiredTasks(state, input.nowMs).state;
  const pageSize = Math.min(
    MAX_TASK_PAGE_SIZE,
    Math.max(1, Math.trunc(input.pageSize ?? DEFAULT_TASK_PAGE_SIZE)),
  );
  const sorted = [...pruned.tasks.values()].sort((a, b) => {
    if (a.createdAtMs !== b.createdAtMs) {
      return a.createdAtMs - b.createdAtMs;
    }
    return a.taskId < b.taskId ? -1 : 1;
  });

  const slice = sorted.slice(offset, offset + pageSize).map(toMcpTaskWire);
  const nextOffset = offset + pageSize;
  const nextCursor =
    nextOffset < sorted.length ? String(nextOffset) : undefined;

  return {
    ok: true,
    value: {
      state: pruned,
      tasks: slice,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
    },
  };
}
