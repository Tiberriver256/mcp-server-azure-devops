/**
 * Local numeric enum mirrors for `azure-devops-node-api/interfaces/GitInterfaces.js`
 * so startup-loaded modules never pay the cost of loading the full Git interfaces bundle.
 */
const COMMENT_THREAD_STATUS = {
  Unknown: 0,
  Active: 1,
  Fixed: 2,
  WontFix: 3,
  Closed: 4,
  ByDesign: 5,
  Pending: 6,
} as const;

const COMMENT_TYPE = {
  Unknown: 0,
  Text: 1,
  CodeChange: 2,
  System: 3,
} as const;

const PULL_REQUEST_STATUS = {
  Active: 1,
  Abandoned: 2,
  Completed: 3,
} as const;

const GIT_PULL_REQUEST_MERGE_STRATEGY = {
  NoFastForward: 1,
  Squash: 2,
  Rebase: 3,
  RebaseMerge: 4,
} as const;

const GIT_VERSION_TYPE = {
  Branch: 0,
  Tag: 1,
  Commit: 2,
} as const;

export interface EnumMapper {
  readonly keys: readonly string[];
  toEnum: (value: string) => number | undefined;
  toString: (value: number) => string;
}

/**
 * Generic enum mapper that creates prototype-safe bidirectional mappings
 * between case-insensitive strings and numeric enums.
 */
function createEnumMapper(
  mappings: Record<string, number>,
  defaultStringValue = 'unknown',
): EnumMapper {
  const normalizedMappings = new Map<string, number>();
  const reverseMap = new Map<number, string>();
  const keys: string[] = [];

  for (const [key, value] of Object.entries(mappings)) {
    keys.push(key);
    normalizedMappings.set(key.toLowerCase(), value);
    reverseMap.set(value, key);
  }

  return {
    keys,
    toEnum: (value: string): number | undefined => {
      return normalizedMappings.get(value.toLowerCase());
    },
    toString: (value: number): string => {
      return reverseMap.get(value) ?? defaultStringValue;
    },
  };
}

export const commentThreadStatusMapper = createEnumMapper({
  unknown: COMMENT_THREAD_STATUS.Unknown,
  active: COMMENT_THREAD_STATUS.Active,
  fixed: COMMENT_THREAD_STATUS.Fixed,
  wontfix: COMMENT_THREAD_STATUS.WontFix,
  closed: COMMENT_THREAD_STATUS.Closed,
  bydesign: COMMENT_THREAD_STATUS.ByDesign,
  pending: COMMENT_THREAD_STATUS.Pending,
});

export const commentTypeMapper = createEnumMapper({
  unknown: COMMENT_TYPE.Unknown,
  text: COMMENT_TYPE.Text,
  codechange: COMMENT_TYPE.CodeChange,
  system: COMMENT_TYPE.System,
});

export const pullRequestStatusMapper = createEnumMapper({
  active: PULL_REQUEST_STATUS.Active,
  abandoned: PULL_REQUEST_STATUS.Abandoned,
  completed: PULL_REQUEST_STATUS.Completed,
});

export const pullRequestMergeStrategyMapper = createEnumMapper({
  noFastForward: GIT_PULL_REQUEST_MERGE_STRATEGY.NoFastForward,
  squash: GIT_PULL_REQUEST_MERGE_STRATEGY.Squash,
  rebase: GIT_PULL_REQUEST_MERGE_STRATEGY.Rebase,
  rebaseMerge: GIT_PULL_REQUEST_MERGE_STRATEGY.RebaseMerge,
});

export const gitVersionTypeMapper = createEnumMapper({
  branch: GIT_VERSION_TYPE.Branch,
  commit: GIT_VERSION_TYPE.Commit,
  tag: GIT_VERSION_TYPE.Tag,
});

export function transformCommentThreadStatus(
  status?: number,
): string | undefined {
  return status !== undefined
    ? commentThreadStatusMapper.toString(status)
    : undefined;
}

export function transformCommentType(type?: number): string | undefined {
  return type !== undefined ? commentTypeMapper.toString(type) : undefined;
}

export function transformPullRequestStatus(
  status?: number,
): string | undefined {
  return status !== undefined
    ? pullRequestStatusMapper.toString(status)
    : undefined;
}
