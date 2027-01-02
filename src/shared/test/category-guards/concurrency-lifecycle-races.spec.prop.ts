import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type {
  GitChange,
  IdentityRefWithVote,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import { createTwoFilesPatch } from 'diff';
import * as fc from 'fast-check';
import { createPullRequest } from '../../../features/pull-requests/create-pull-request/feature.ts';
import { managePullRequestReviewers } from '../../../features/pull-requests/manage-pull-request-reviewers/feature.ts';
import { updatePullRequest } from '../../../features/pull-requests/update-pull-request/feature.ts';
import {
  applyStagedChange,
  finalizeStagedChanges,
  normalizeRepoPathKey,
  planCommitHeadFetches,
  stageCommitChanges,
} from '../../../features/repositories/create-commit/commit-staging.ts';
import type {
  HeadFileSnapshot,
  PlannedCommitChange,
  StagedFileState,
} from '../../../features/repositories/create-commit/commit-staging.ts';
import type { FileChange } from '../../../features/repositories/types.ts';
import { listWorkItemsForArtifact } from '../../../features/work-items/list-work-items-for-artifact/feature.ts';
import { resolveAzureDevOpsBaseUrls } from '../../azure-devops-url.ts';
import { AuthenticationMethod } from '../../auth/index.ts';
import { coalesceInFlight } from '../../session/azure-devops-session.ts';
import type { ToolContext } from '../../session/azure-devops-session.ts';
import {
  mapWithConcurrency,
  probeFirstWithConcurrency,
} from '../../utils/concurrency.ts';
import {
  buildBatchGitChangesDiffs,
  buildGitChangesDiffs,
} from '../../utils/git-diff.ts';

async function yieldMicrotasks(ticks: number): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

type ProbeCandidate =
  | { readonly kind: 'miss'; readonly ticks: number }
  | { readonly kind: 'match'; readonly ticks: number; readonly token: string }
  | {
      readonly kind: 'fatalError';
      readonly ticks: number;
      readonly errorCode: string;
    };

type SequentialProbeOracleResult =
  | { readonly kind: 'null' }
  | { readonly kind: 'match'; readonly token: string }
  | { readonly kind: 'throw'; readonly errorCode: string };

function runSequentialProbeOracle(
  candidates: readonly ProbeCandidate[],
): SequentialProbeOracleResult {
  for (const candidate of candidates) {
    if (candidate.kind === 'fatalError') {
      return { kind: 'throw', errorCode: candidate.errorCode };
    }
    if (candidate.kind === 'match') {
      return { kind: 'match', token: candidate.token };
    }
  }
  return { kind: 'null' };
}

type CoalesceWaveOutcome =
  | { readonly kind: 'resolve'; readonly ticks: number; readonly value: string }
  | {
      readonly kind: 'rejectAsync';
      readonly ticks: number;
      readonly message: string;
    }
  | { readonly kind: 'throwSync'; readonly message: string };

interface CommitOpSpec {
  readonly fileIndex: number;
  readonly pathVariant: 'plain' | 'leadingSlash' | 'doubleSlash' | 'backslash';
  readonly kind: 'add' | 'edit' | 'delete' | 'search-replace';
  readonly tag: string;
}

function formatVariantPath(
  baseSegments: readonly [string, string],
  variant: CommitOpSpec['pathVariant'],
): string {
  const joined = `${baseSegments[0]}/${baseSegments[1]}`;
  switch (variant) {
    case 'plain':
      return joined;
    case 'leadingSlash':
      return `/${joined}`;
    case 'doubleSlash':
      return `//${joined}`;
    case 'backslash':
      return `${baseSegments[0]}\\${baseSegments[1]}`;
  }
}

function buildValidCommitSequence(
  initialExists: readonly boolean[],
  ops: readonly CommitOpSpec[],
): {
  readonly headFiles: Map<string, HeadFileSnapshot>;
  readonly changes: FileChange[];
} {
  const basePaths: ReadonlyArray<readonly [string, string]> = [
    ['src', 'alpha.ts'],
    ['src', 'beta.ts'],
    ['lib', 'gamma.ts'],
  ];

  const headFiles = new Map<string, HeadFileSnapshot>();
  const currentContent = new Map<number, string | undefined>();

  for (const [i, basePath] of basePaths.entries()) {
    const canonical = `${basePath[0]}/${basePath[1]}`;
    if (initialExists[i]) {
      const initial = `line-0-${i}\n`;
      headFiles.set(canonical, { content: initial, exists: true });
      currentContent.set(i, initial);
    } else {
      currentContent.set(i, undefined);
    }
  }

  const changes: FileChange[] = [];

  for (const op of ops) {
    const idx = op.fileIndex % basePaths.length;
    const segments = basePaths[idx];
    assert.ok(segments !== undefined);
    const canonical = `${segments[0]}/${segments[1]}`;
    const variantPath = formatVariantPath(segments, op.pathVariant);
    const existing = currentContent.get(idx);

    if (op.kind === 'add') {
      if (existing !== undefined) {
        continue;
      }
      const next = `added-${op.tag}\n`;
      const patch = createTwoFilesPatch(
        '/dev/null',
        `b/${canonical}`,
        '',
        next,
      );
      changes.push({ path: variantPath, patch });
      currentContent.set(idx, next);
      continue;
    }

    if (op.kind === 'edit') {
      if (existing === undefined) {
        continue;
      }
      const next = `${existing}edit-${op.tag}\n`;
      const patch = createTwoFilesPatch(
        `a/${canonical}`,
        `b/${canonical}`,
        existing,
        next,
      );
      changes.push({ path: variantPath, patch });
      currentContent.set(idx, next);
      continue;
    }

    if (op.kind === 'delete') {
      if (existing === undefined) {
        continue;
      }
      const patch = createTwoFilesPatch(
        `a/${canonical}`,
        '/dev/null',
        existing,
        '',
      );
      changes.push({ path: variantPath, patch });
      currentContent.set(idx, undefined);
      continue;
    }

    if (existing !== undefined) {
      const firstNewline = existing.indexOf('\n');
      const firstLine =
        firstNewline >= 0 ? existing.slice(0, firstNewline) : existing;
      const replacement = `${firstLine}-${op.tag}`;
      changes.push({
        path: variantPath,
        search: firstLine,
        replace: replacement,
      });
      const updated =
        existing.slice(0, firstLine.length) === firstLine
          ? replacement + existing.slice(firstLine.length)
          : existing;
      currentContent.set(idx, updated);
    }
  }

  return { headFiles, changes };
}

function runUpfrontPlannerAndStage(
  changes: readonly FileChange[],
  headFiles: ReadonlyMap<string, HeadFileSnapshot>,
): {
  readonly planned: PlannedCommitChange[];
  readonly fetchedKeys: string[];
} {
  const { parsedChanges, requiredHeadFetches } = planCommitHeadFetches(changes);
  const fetchedMap = new Map<string, HeadFileSnapshot>();
  const fetchedKeys: string[] = [];

  for (const req of requiredHeadFetches) {
    fetchedKeys.push(req.key);
    const normalized = req.path.replaceAll('\\', '/').replace(/^\/+/, '');
    const snapshot = headFiles.get(normalized);
    if (snapshot) {
      fetchedMap.set(req.key, snapshot);
    } else if (req.allowMissing) {
      fetchedMap.set(req.key, { content: '', exists: false });
    } else {
      throw new Error(`Missing head file for ${req.path}`);
    }
  }

  let staged: ReadonlyMap<string, StagedFileState> = new Map();
  for (const parsed of parsedChanges) {
    const headFile = staged.has(parsed.key)
      ? undefined
      : fetchedMap.get(parsed.key);
    staged = applyStagedChange(staged, parsed, headFile);
  }

  return {
    planned: finalizeStagedChanges(staged),
    fetchedKeys,
  };
}

void describe('Category 3 property-based concurrency and race invariants', () => {
  void it('mapWithConcurrency bounds peak concurrency and preserves exact input index order', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            value: fc.integer({ min: -500, max: 500 }),
            ticks: fc.integer({ min: 0, max: 6 }),
          }),
          { minLength: 0, maxLength: 24 },
        ),
        fc.oneof(
          fc.integer({ min: -2, max: 12 }),
          fc.constant(Number.NaN),
          fc.constant(Number.POSITIVE_INFINITY),
        ),
        async (items, concurrency) => {
          const expectedLimit = Math.max(
            1,
            Number.isFinite(concurrency) ? Math.floor(concurrency) : 1,
          );
          let inFlight = 0;
          let peakInFlight = 0;

          const output = await mapWithConcurrency(
            items,
            concurrency,
            async (item, index) => {
              inFlight += 1;
              peakInFlight = Math.max(peakInFlight, inFlight);
              try {
                await yieldMicrotasks(item.ticks);
                return `${index}:${item.value}`;
              } finally {
                inFlight -= 1;
              }
            },
          );

          assert.ok(
            peakInFlight <= expectedLimit,
            `peakInFlight=${peakInFlight} exceeded bound=${expectedLimit}`,
          );
          assert.deepStrictEqual(
            output,
            items.map((item, index) => `${index}:${item.value}`),
          );
        },
      ),
      { numRuns: 80 },
    );
  });

  void it('mapWithConcurrency stops dispatching new work after the first failure', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 6, max: 24 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 0, max: 4 }),
        fc.array(fc.integer({ min: 0, max: 4 }), {
          minLength: 24,
          maxLength: 24,
        }),
        async (length, concurrency, rawFailIndex, tickTable) => {
          const failIndex = Math.min(rawFailIndex, length - 1);
          const dispatched: number[] = [];
          let dispatchedAtFirstFailure: number | undefined;

          await assert.rejects(
            () =>
              mapWithConcurrency(
                Array.from({ length }, (_, idx) => idx),
                concurrency,
                async (item) => {
                  dispatched.push(item);
                  await yieldMicrotasks(tickTable[item] ?? 0);
                  if (item === failIndex) {
                    dispatchedAtFirstFailure ??= dispatched.length;
                    throw new Error(`boom-${item}`);
                  }
                  return item;
                },
              ),
            (err: unknown) =>
              err instanceof Error && err.message === `boom-${failIndex}`,
          );

          assert.ok(dispatchedAtFirstFailure !== undefined);
          // At most (concurrency - 1) sibling workers already scheduled on the
          // same microtask turn can claim one item before `aborted = true` is set.
          const maxAllowedAfterThrow =
            dispatchedAtFirstFailure + Math.max(0, concurrency - 1);
          assert.ok(
            dispatched.length <= maxAllowedAfterThrow,
            `dispatched=${dispatched.length} exceeded maxAllowed=${maxAllowedAfterThrow} (atFailure=${dispatchedAtFirstFailure}, concurrency=${concurrency})`,
          );
        },
      ),
      { numRuns: 60 },
    );
  });

  void it('probeFirstWithConcurrency matches sequential oracle and invokes onDiscard exactly once per non-winning match', async () => {
    const candidateArb: fc.Arbitrary<ProbeCandidate> = fc.oneof(
      fc.record({
        kind: fc.constant('miss' as const),
        ticks: fc.integer({ min: 0, max: 6 }),
      }),
      fc.record({
        kind: fc.constant('match' as const),
        ticks: fc.integer({ min: 0, max: 6 }),
        token: fc.string({ minLength: 1, maxLength: 8 }),
      }),
      fc.record({
        kind: fc.constant('fatalError' as const),
        ticks: fc.integer({ min: 0, max: 6 }),
        errorCode: fc.string({ minLength: 1, maxLength: 8 }),
      }),
    );

    await fc.assert(
      fc.property(
        fc.array(candidateArb, { minLength: 0, maxLength: 14 }),
        fc.integer({ min: 1, max: 8 }),
        async (rawCandidates, concurrency) => {
          const candidates: ProbeCandidate[] = rawCandidates.map((c, idx) => {
            if (c.kind === 'match') {
              return { ...c, token: `match-${idx}-${c.token}` };
            }
            if (c.kind === 'fatalError') {
              return { ...c, errorCode: `err-${idx}-${c.errorCode}` };
            }
            return c;
          });

          const oracle = runSequentialProbeOracle(candidates);
          const resolvedMatchTokens = new Set<string>();
          const discardCounts = new Map<string, number>();
          let fallbackInFlight = 0;
          let peakFallbackInFlight = 0;

          let actualResult: string | null = null;
          let actualError: unknown = undefined;
          let threw = false;

          try {
            actualResult = await probeFirstWithConcurrency(
              candidates,
              async (candidate, index) => {
                if (index > 0) {
                  fallbackInFlight += 1;
                  peakFallbackInFlight = Math.max(
                    peakFallbackInFlight,
                    fallbackInFlight,
                  );
                }
                try {
                  await yieldMicrotasks(candidate.ticks);
                  if (candidate.kind === 'miss') {
                    return null;
                  }
                  if (candidate.kind === 'fatalError') {
                    throw new Error(candidate.errorCode);
                  }
                  resolvedMatchTokens.add(candidate.token);
                  return candidate.token;
                } finally {
                  if (index > 0) {
                    fallbackInFlight -= 1;
                  }
                }
              },
              {
                concurrency,
                onDiscard: (token) => {
                  discardCounts.set(token, (discardCounts.get(token) ?? 0) + 1);
                },
              },
            );
          } catch (err) {
            threw = true;
            actualError = err;
          }

          assert.ok(
            peakFallbackInFlight <= Math.max(1, concurrency),
            `peakFallbackInFlight=${peakFallbackInFlight} exceeded concurrency=${concurrency}`,
          );

          if (oracle.kind === 'throw') {
            assert.strictEqual(threw, true);
            assert.ok(actualError instanceof Error);
            assert.strictEqual(actualError.message, oracle.errorCode);
            for (const token of resolvedMatchTokens) {
              assert.strictEqual(
                discardCounts.get(token) ?? 0,
                1,
                `non-winning match ${token} must be discarded exactly once on fatalError`,
              );
            }
          } else if (oracle.kind === 'match') {
            assert.strictEqual(threw, false);
            assert.strictEqual(actualResult, oracle.token);
            assert.strictEqual(
              discardCounts.get(oracle.token) ?? 0,
              0,
              `winning match ${oracle.token} must never be discarded`,
            );
            for (const token of resolvedMatchTokens) {
              if (token !== oracle.token) {
                assert.strictEqual(
                  discardCounts.get(token) ?? 0,
                  1,
                  `losing match ${token} must be discarded exactly once`,
                );
              }
            }
          } else {
            assert.strictEqual(threw, false);
            assert.strictEqual(actualResult, null);
            assert.strictEqual(discardCounts.size, 0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('coalesceInFlight matches single-flight reference across sync throws, async rejections, concurrent waiters, and sequential retries', async () => {
    const waveOutcomeArb: fc.Arbitrary<CoalesceWaveOutcome> = fc.oneof(
      fc.record({
        kind: fc.constant('resolve' as const),
        ticks: fc.integer({ min: 0, max: 4 }),
        value: fc.string({ minLength: 1, maxLength: 10 }),
      }),
      fc.record({
        kind: fc.constant('rejectAsync' as const),
        ticks: fc.integer({ min: 0, max: 4 }),
        message: fc.string({ minLength: 1, maxLength: 10 }),
      }),
      fc.record({
        kind: fc.constant('throwSync' as const),
        message: fc.string({ minLength: 1, maxLength: 10 }),
      }),
    );

    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            key: fc.constantFrom('k1', 'k2', 'k3'),
            waiters: fc.integer({ min: 1, max: 6 }),
            outcome: waveOutcomeArb,
          }),
          { minLength: 1, maxLength: 10 },
        ),
        async (waves) => {
          const inFlight = new Map<string, Promise<unknown>>();
          let totalLoaderCalls = 0;

          for (const wave of waves) {
            let waveLoaderCalls = 0;
            const loader = (): Promise<string> => {
              waveLoaderCalls += 1;
              totalLoaderCalls += 1;
              if (wave.outcome.kind === 'throwSync') {
                throw new Error(`sync:${wave.outcome.message}`);
              }
              if (wave.outcome.kind === 'rejectAsync') {
                const msg = `async:${wave.outcome.message}`;
                const ticks = wave.outcome.ticks;
                return (async () => {
                  await yieldMicrotasks(ticks);
                  throw new Error(msg);
                })();
              }
              const val = wave.outcome.value;
              const ticks = wave.outcome.ticks;
              return (async () => {
                await yieldMicrotasks(ticks);
                return val;
              })();
            };

            const promises = Array.from({ length: wave.waiters }, () =>
              coalesceInFlight(inFlight, wave.key, loader),
            );
            const settled = await Promise.allSettled(promises);

            assert.strictEqual(
              waveLoaderCalls,
              1,
              'concurrent waiters in the same wave must share exactly one loader call',
            );
            assert.strictEqual(
              inFlight.size,
              0,
              'inFlight map must have zero stuck entries after settlement',
            );

            for (const item of settled) {
              if (wave.outcome.kind === 'resolve') {
                assert.strictEqual(item.status, 'fulfilled');
                assert.strictEqual(item.value, wave.outcome.value);
              } else {
                assert.strictEqual(item.status, 'rejected');
                assert.ok(item.reason instanceof Error);
                const expectedMsg =
                  wave.outcome.kind === 'throwSync'
                    ? `sync:${wave.outcome.message}`
                    : `async:${wave.outcome.message}`;
                assert.strictEqual(item.reason.message, expectedMsg);
              }
            }
          }

          assert.strictEqual(totalLoaderCalls, waves.length);
        },
      ),
      { numRuns: 60 },
    );
  });

  void it('manage_pull_request_reviewers serializes same-GUID mutations across aliases/casings and preserves input index order', async () => {
    const GUID_POOL = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ] as const;

    const ALIAS_BY_GUID: Readonly<Record<string, string>> = {
      [GUID_POOL[0]]: 'alice@contoso.com',
      [GUID_POOL[1]]: 'bob@contoso.com',
      [GUID_POOL[2]]: 'carol@contoso.com',
    };

    const entryArb = fc.record({
      guidIndex: fc.integer({ min: 0, max: GUID_POOL.length - 1 }),
      form: fc.constantFrom('lower', 'upper', 'alias'),
      isRequired: fc.boolean(),
      ticks: fc.integer({ min: 0, max: 5 }),
      shouldFail: fc.boolean(),
    });

    await fc.assert(
      fc.property(
        fc.array(entryArb, { minLength: 2, maxLength: 10 }),
        async (specs) => {
          const allFail = specs.every((s) => s.shouldFail);
          const effectiveSpecs = allFail
            ? specs.map((s, idx) =>
                idx === 0 ? { ...s, shouldFail: false } : s,
              )
            : specs;

          const reviewers = effectiveSpecs.map((spec) => {
            const guid = GUID_POOL[spec.guidIndex];
            assert.ok(guid !== undefined);
            const alias = ALIAS_BY_GUID[guid];
            assert.ok(alias !== undefined);
            const id =
              spec.form === 'lower'
                ? guid.toLowerCase()
                : spec.form === 'upper'
                  ? guid.toUpperCase()
                  : alias;
            return { id, isRequired: spec.isRequired };
          });

          const activeByGuid = new Map<string, number>();
          let maxPerGuidConcurrency = 0;
          const callCounterByGuid = new Map<string, number>();

          const specsByGuid = new Map<
            string,
            Array<(typeof effectiveSpecs)[number]>
          >();
          for (const spec of effectiveSpecs) {
            const guid = GUID_POOL[spec.guidIndex];
            assert.ok(guid !== undefined);
            const key = guid.toLowerCase();
            const list = specsByGuid.get(key) ?? [];
            list.push(spec);
            specsByGuid.set(key, list);
          }

          const gitApi = {
            createPullRequestReviewer: async (
              body: IdentityRefWithVote,
              _repo: string,
              _prId: number,
              reviewerId: string,
            ): Promise<IdentityRefWithVote> => {
              const key = reviewerId.toLowerCase();
              const callIdx = callCounterByGuid.get(key) ?? 0;
              callCounterByGuid.set(key, callIdx + 1);
              const spec = specsByGuid.get(key)?.[callIdx];

              const active = (activeByGuid.get(key) ?? 0) + 1;
              activeByGuid.set(key, active);
              maxPerGuidConcurrency = Math.max(maxPerGuidConcurrency, active);
              try {
                await yieldMicrotasks(spec?.ticks ?? 0);
                if (spec?.shouldFail) {
                  throw Object.assign(new Error(`failed-${key}-${callIdx}`), {
                    statusCode: 400,
                  });
                }
                return {
                  id: reviewerId,
                  isRequired: Boolean(body.isRequired),
                };
              } finally {
                activeByGuid.set(key, (activeByGuid.get(key) ?? 1) - 1);
              }
            },
          };

          const webApi = {
            getGitApi: () => Promise.resolve(gitApi),
          } as unknown as WebApi;

          const baseUrls = resolveAzureDevOpsBaseUrls(
            'https://dev.azure.com/contoso',
          );
          const ctx: ToolContext = {
            config: {
              organizationUrl: 'https://dev.azure.com/contoso',
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: 'test-pat',
              defaultProject: 'proj',
              apiVersion: '7.1',
              readOnly: false,
              spotlighting: false,
            },
            baseUrls,
            http: {} as ToolContext['http'],
            getWebApi: () => Promise.resolve(webApi),
            getAuthHeader: () => Promise.resolve('Basic test'),
            requestAzureDevOps: <T = unknown>(opts: {
              query?: Record<string, unknown>;
            }) => {
              const filterValue = String(opts.query?.['filterValue'] ?? '');
              const matchedGuid = GUID_POOL.find(
                (guid) => ALIAS_BY_GUID[guid] === filterValue,
              );
              const data = matchedGuid
                ? {
                    value: [
                      {
                        id: matchedGuid,
                        providerDisplayName: filterValue,
                        properties: { Account: { $value: filterValue } },
                      },
                    ],
                  }
                : { value: [] };
              return Promise.resolve({
                status: 200,
                headers: {},
                data: data as T,
              });
            },
            resolveBaseUrls: () => baseUrls,
            resolveProjectId: (id) => id ?? 'proj',
            resolveOptionalProjectId: (id) => id ?? 'proj',
          };

          const response = await managePullRequestReviewers(ctx, {
            action: 'add',
            pullRequestId: 42,
            repositoryId: 'repo-1',
            projectId: 'proj',
            reviewers,
          });

          assert.notStrictEqual(response.action, 'list');
          if (response.action === 'list') {
            return;
          }

          assert.strictEqual(
            maxPerGuidConcurrency,
            1,
            'same-GUID mutations must never run concurrently',
          );
          assert.strictEqual(response.results.length, reviewers.length);
          for (let i = 0; i < reviewers.length; i += 1) {
            const rev = reviewers[i];
            const spec = effectiveSpecs[i];
            if (rev === undefined || spec === undefined) {
              throw new Error(`Missing reviewer spec at index ${i}`);
            }
            assert.strictEqual(response.results[i]?.input, rev.id);
            assert.strictEqual(
              response.results[i]?.status,
              spec.shouldFail ? 'failed' : 'succeeded',
            );
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  void it('create_commit upfront head-file planner preserves sequential equivalence on leading-slash colliding paths', async () => {
    const opArb: fc.Arbitrary<CommitOpSpec> = fc.record({
      fileIndex: fc.integer({ min: 0, max: 2 }),
      pathVariant: fc.constantFrom(
        'plain' as const,
        'leadingSlash' as const,
        'doubleSlash' as const,
      ),
      kind: fc.constantFrom(
        'add' as const,
        'edit' as const,
        'delete' as const,
        'search-replace' as const,
      ),
      tag: fc.stringMatching(/^[a-z0-9]{1,5}$/),
    });

    await fc.assert(
      fc.property(
        fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()),
        fc.array(opArb, { minLength: 1, maxLength: 10 }),
        (initialExists, ops) => {
          const { headFiles, changes } = buildValidCommitSequence(
            initialExists,
            ops,
          );
          if (changes.length === 0) {
            return;
          }

          let seqResult: PlannedCommitChange[] | undefined;
          let seqError: string | undefined;
          try {
            seqResult = stageCommitChanges(changes, headFiles);
          } catch (err) {
            seqError = err instanceof Error ? err.message : String(err);
          }

          let plannedResult: PlannedCommitChange[] | undefined;
          let plannedError: string | undefined;
          let fetchedKeys: string[] = [];
          try {
            const out = runUpfrontPlannerAndStage(changes, headFiles);
            plannedResult = out.planned;
            fetchedKeys = out.fetchedKeys;
          } catch (err) {
            plannedError = err instanceof Error ? err.message : String(err);
          }

          assert.strictEqual(plannedError, seqError);
          assert.deepStrictEqual(plannedResult, seqResult);
          assert.strictEqual(
            new Set(fetchedKeys).size,
            fetchedKeys.length,
            'each unique canonical path must be fetched at most once from HEAD',
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('create_commit upfront head-file planner normalizes backslash and forward-slash path collisions equivalently', async () => {
    const opArb: fc.Arbitrary<CommitOpSpec> = fc.record({
      fileIndex: fc.integer({ min: 0, max: 1 }),
      pathVariant: fc.constantFrom(
        'plain' as const,
        'leadingSlash' as const,
        'backslash' as const,
      ),
      kind: fc.constantFrom('edit' as const, 'search-replace' as const),
      tag: fc.stringMatching(/^[a-z0-9]{1,4}$/),
    });

    await fc.assert(
      fc.property(fc.array(opArb, { minLength: 2, maxLength: 6 }), (ops) => {
        const hasBackslash = ops.some((o) => o.pathVariant === 'backslash');
        const hasSlash = ops.some((o) => o.pathVariant !== 'backslash');
        if (!hasBackslash || !hasSlash) {
          return;
        }
        const normalizedOps: CommitOpSpec[] = ops.map((o) => ({
          ...o,
          fileIndex: 0,
        }));
        const { headFiles, changes } = buildValidCommitSequence(
          [true, true, true],
          normalizedOps,
        );
        if (changes.length < 2) {
          return;
        }

        const { planned, fetchedKeys } = runUpfrontPlannerAndStage(
          changes,
          headFiles,
        );
        assert.strictEqual(
          fetchedKeys.length,
          1,
          'colliding slash and backslash paths must collapse to one HEAD fetch',
        );
        assert.strictEqual(
          planned.length,
          1,
          'colliding slash and backslash paths must collapse to one staged commit change',
        );
      }),
      { numRuns: 40 },
    );
  });

  void it('buildBatchGitChangesDiffs bounds global concurrency, preserves exact order, and deduplicates shared blob OIDs', async () => {
    const OID_POOL = ['oid-a', 'oid-b', 'oid-c', 'oid-d', 'oid-e'] as const;

    const entryArb = fc.record({
      path: fc.stringMatching(/^src\/f[0-9]{1,2}\.ts$/),
      oldOid: fc.option(fc.constantFrom(...OID_POOL), { nil: undefined }),
      newOid: fc.option(fc.constantFrom(...OID_POOL), { nil: undefined }),
    });

    await fc.assert(
      fc.property(
        fc.array(fc.array(entryArb, { minLength: 0, maxLength: 4 }), {
          minLength: 1,
          maxLength: 4,
        }),
        fc.integer({ min: 1, max: 6 }),
        fc.dictionary(
          fc.constantFrom(...OID_POOL),
          fc.integer({ min: 0, max: 5 }),
        ),
        async (groupsSpec, concurrency, delayByOid) => {
          const changeGroups: GitChange[][] = groupsSpec.map((group) =>
            group.map((e) => ({
              item: {
                path: `/${e.path}`,
                ...(e.oldOid !== undefined
                  ? { originalObjectId: e.oldOid }
                  : {}),
                ...(e.newOid !== undefined ? { objectId: e.newOid } : {}),
              },
            })),
          );

          const blobText = (oid: string): string => `content-of-${oid}\n`;
          const delayMap = new Map<string, number>(Object.entries(delayByOid));
          const fetchCounts = new Map<string, number>();
          let inFlight = 0;
          let peakInFlight = 0;

          const batchGitApi = {
            getBlobContent: async (
              _repo: string,
              objectId: string,
            ): Promise<NodeJS.ReadableStream> => {
              fetchCounts.set(objectId, (fetchCounts.get(objectId) ?? 0) + 1);
              inFlight += 1;
              peakInFlight = Math.max(peakInFlight, inFlight);
              try {
                await yieldMicrotasks(delayMap.get(objectId) ?? 0);
                return Readable.from([Buffer.from(blobText(objectId), 'utf8')]);
              } finally {
                inFlight -= 1;
              }
            },
          };

          const actual = await buildBatchGitChangesDiffs(
            batchGitApi,
            'repo-1',
            'proj-1',
            changeGroups,
            { concurrency },
          );

          const refGitApi = {
            getBlobContent: (_repo: string, objectId: string) =>
              Promise.resolve(
                Readable.from([Buffer.from(blobText(objectId), 'utf8')]),
              ),
          };
          const expected = await Promise.all(
            changeGroups.map((group) =>
              buildGitChangesDiffs(refGitApi, 'repo-1', 'proj-1', group, {
                concurrency: 1,
              }),
            ),
          );

          assert.deepStrictEqual(actual, expected);
          assert.ok(
            peakInFlight <= concurrency * 2,
            `peakInFlight=${peakInFlight} exceeded global bound 2*${concurrency}`,
          );

          const distinctOids = new Set<string>();
          for (const group of changeGroups) {
            for (const entry of group) {
              if (entry.item?.originalObjectId) {
                distinctOids.add(entry.item.originalObjectId);
              }
              if (entry.item?.objectId) {
                distinctOids.add(entry.item.objectId);
              }
            }
          }

          for (const oid of distinctOids) {
            assert.strictEqual(
              fetchCounts.get(oid),
              1,
              `blob OID ${oid} must be fetched exactly once across all commits`,
            );
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  void it('Issue 6: normalizeRepoPathKey is idempotent, removes empty and dot segments, and collapses colliding commit paths', async () => {
    const segmentArb = fc.stringMatching(/^[a-z0-9_-]{1,6}$/);
    const noisePrefixArb = fc.constantFrom('', '/', '//', './', './/', '.\\');
    const noiseSepArb = fc.constantFrom(
      '/',
      '//',
      '/./',
      '\\',
      '\\\\',
      '\\.\\',
    );

    await fc.assert(
      fc.property(
        fc.array(segmentArb, { minLength: 1, maxLength: 4 }),
        noisePrefixArb,
        fc.array(noiseSepArb, { minLength: 3, maxLength: 3 }),
        (segments, prefix, seps) => {
          const canonical = segments.join('/');
          const firstSeg = segments[0];
          assert.ok(firstSeg !== undefined);
          let messy = prefix + firstSeg;
          for (let i = 1; i < segments.length; i += 1) {
            messy += (seps[i - 1] ?? '/') + (segments[i] ?? '');
          }

          const normalized = normalizeRepoPathKey(messy);
          assert.strictEqual(normalized, canonical);
          assert.strictEqual(normalizeRepoPathKey(normalized), normalized);
          assert.strictEqual(
            normalized.split('/').some((seg) => seg === '' || seg === '.'),
            false,
          );

          const headFiles = new Map<string, HeadFileSnapshot>([
            [canonical, { content: 'v0\n', exists: true }],
          ]);
          const changes: FileChange[] = [
            { path: canonical, search: 'v0', replace: 'v1' },
            { path: messy, search: 'v1', replace: 'v2' },
          ];
          const plan = planCommitHeadFetches(changes);
          assert.strictEqual(plan.requiredHeadFetches.length, 1);
          const staged = stageCommitChanges(changes, headFiles);
          assert.strictEqual(staged.length, 1);
          const firstStaged = staged[0];
          assert.ok(firstStaged !== undefined);
          assert.strictEqual(firstStaged.kind, 'edit');
          if (firstStaged.kind === 'edit') {
            assert.strictEqual(firstStaged.content, 'v2\n');
          }
        },
      ),
      { numRuns: 80 },
    );
  });

  void it('Issue 3: createPullRequest and listWorkItemsForArtifact enforce max concurrency of 5 across arbitrary fan-out sizes', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 14 }),
        fc.array(fc.integer({ min: 0, max: 3 }), {
          minLength: 14,
          maxLength: 14,
        }),
        async (count, tickTable) => {
          let labelInFlight = 0;
          let peakLabelInFlight = 0;
          let repoInFlight = 0;
          let peakRepoInFlight = 0;

          const webApi = {
            getGitApi: () =>
              Promise.resolve({
                createPullRequest: () =>
                  Promise.resolve({ pullRequestId: 7, labels: [] }),
                createPullRequestLabel: async (label: { name: string }) => {
                  const idx =
                    Number.parseInt(label.name.replace(/\D/g, ''), 10) || 0;
                  labelInFlight += 1;
                  peakLabelInFlight = Math.max(
                    peakLabelInFlight,
                    labelInFlight,
                  );
                  try {
                    await yieldMicrotasks(
                      tickTable[idx % tickTable.length] ?? 0,
                    );
                    return { name: label.name };
                  } finally {
                    labelInFlight -= 1;
                  }
                },
                getRepository: async (repositoryId: string) => {
                  const idx =
                    Number.parseInt(repositoryId.replace(/\D/g, ''), 10) || 0;
                  repoInFlight += 1;
                  peakRepoInFlight = Math.max(peakRepoInFlight, repoInFlight);
                  try {
                    await yieldMicrotasks(
                      tickTable[idx % tickTable.length] ?? 0,
                    );
                    const hex = (idx + 1).toString(16).padStart(12, '0');
                    return {
                      id: `22222222-2222-4222-8222-${hex}`,
                      project: { id: '11111111-1111-4111-8111-111111111111' },
                    };
                  } finally {
                    repoInFlight -= 1;
                  }
                },
              }),
            getWorkItemTrackingApi: () =>
              Promise.resolve({
                queryWorkItemsForArtifactUris: () =>
                  Promise.resolve({ artifactUrisQueryResult: {} }),
              }),
          } as unknown as WebApi;

          const tags = Array.from({ length: count }, (_, i) => `t-${i}`);
          await createPullRequest(webApi, 'proj', 'repo-1', {
            title: 'PR',
            sourceRefName: 'refs/heads/a',
            targetRefName: 'refs/heads/b',
            tags,
          });
          assert.ok(peakLabelInFlight <= 5);

          const gitArtifacts = Array.from({ length: count }, (_, i) => ({
            kind: 'pullRequest' as const,
            repositoryId: `r-${i}`,
            pullRequestId: i + 1,
          }));
          await listWorkItemsForArtifact(webApi, {
            projectId: 'proj',
            gitArtifacts,
          });
          assert.ok(peakRepoInFlight <= 5);
        },
      ),
      { numRuns: 30 },
    );
  });

  void it('Issue 4: updatePullRequest deduplicates same-GUID aliases so identical entities never race concurrently', async () => {
    const GUID_POOL = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
    ] as const;
    const ALIAS_BY_GUID: Readonly<Record<string, string>> = {
      [GUID_POOL[0]]: 'alice@contoso.com',
      [GUID_POOL[1]]: 'bob@contoso.com',
      [GUID_POOL[2]]: 'carol@contoso.com',
    };

    const entryArb = fc.record({
      guidIndex: fc.integer({ min: 0, max: GUID_POOL.length - 1 }),
      form: fc.constantFrom('lower', 'upper', 'alias'),
      ticks: fc.integer({ min: 0, max: 4 }),
    });

    await fc.assert(
      fc.property(
        fc.array(entryArb, { minLength: 2, maxLength: 10 }),
        async (specs) => {
          const addReviewers = specs.map((spec) => {
            const guid = GUID_POOL[spec.guidIndex];
            assert.ok(guid !== undefined);
            const alias = ALIAS_BY_GUID[guid];
            assert.ok(alias !== undefined);
            return spec.form === 'lower'
              ? guid.toLowerCase()
              : spec.form === 'upper'
                ? guid.toUpperCase()
                : alias;
          });

          const activeByGuid = new Map<string, number>();
          let maxPerGuidConcurrency = 0;
          const writtenGuids = new Set<string>();

          const webApi = {
            getGitApi: () =>
              Promise.resolve({
                getPullRequestById: () =>
                  Promise.resolve({
                    pullRequestId: 12,
                    repository: { id: 'repo-1' },
                  }),
                updatePullRequest: () => Promise.resolve({ pullRequestId: 12 }),
                createPullRequestReviewer: async (
                  _body: IdentityRefWithVote,
                  _repo: string,
                  _prId: number,
                  reviewerId: string,
                ) => {
                  const key = reviewerId.toLowerCase();
                  const active = (activeByGuid.get(key) ?? 0) + 1;
                  activeByGuid.set(key, active);
                  maxPerGuidConcurrency = Math.max(
                    maxPerGuidConcurrency,
                    active,
                  );
                  writtenGuids.add(key);
                  try {
                    await yieldMicrotasks(2);
                    return { id: reviewerId };
                  } finally {
                    activeByGuid.set(key, (activeByGuid.get(key) ?? 1) - 1);
                  }
                },
              }),
          } as unknown as WebApi;

          const baseUrls = resolveAzureDevOpsBaseUrls(
            'https://dev.azure.com/contoso',
          );
          const ctx: ToolContext = {
            config: {
              organizationUrl: 'https://dev.azure.com/contoso',
              authMethod: AuthenticationMethod.PersonalAccessToken,
              personalAccessToken: 'test-pat',
              defaultProject: 'proj',
              apiVersion: '7.1',
              readOnly: false,
              spotlighting: false,
            },
            baseUrls,
            http: {} as ToolContext['http'],
            getWebApi: () => Promise.resolve(webApi),
            getAuthHeader: () => Promise.resolve('Basic test'),
            requestAzureDevOps: <T = unknown>(opts: {
              query?: Record<string, unknown>;
            }) => {
              const filterValue = String(opts.query?.['filterValue'] ?? '');
              const matchedGuid = GUID_POOL.find(
                (guid) => ALIAS_BY_GUID[guid] === filterValue,
              );
              const data = matchedGuid
                ? {
                    value: [
                      {
                        id: matchedGuid,
                        providerDisplayName: filterValue,
                        properties: { Account: { $value: filterValue } },
                      },
                    ],
                  }
                : { value: [] };
              return Promise.resolve({
                status: 200,
                headers: {},
                data: data as T,
              });
            },
            resolveBaseUrls: () => baseUrls,
            resolveProjectId: (id) => id ?? 'proj',
            resolveOptionalProjectId: (id) => id ?? 'proj',
          };

          await updatePullRequest(
            {
              projectId: 'proj',
              repositoryId: 'repo-1',
              pullRequestId: 12,
              addReviewers,
            },
            webApi,
            ctx,
          );

          const expectedUniqueGuids = new Set(
            specs.map((s) => {
              const guid = GUID_POOL[s.guidIndex];
              assert.ok(guid !== undefined);
              return guid.toLowerCase();
            }),
          );
          assert.strictEqual(maxPerGuidConcurrency, 1);
          assert.deepStrictEqual(writtenGuids, expectedUniqueGuids);
        },
      ),
      { numRuns: 30 },
    );
  });
});
