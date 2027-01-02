import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { IWorkItemTrackingApi } from 'azure-devops-node-api/WorkItemTrackingApi.js';
import * as fc from 'fast-check';
import { compileAnalyticsMetricPreset } from '../../../features/analytics/get-analytics-metrics/metric-presets.ts';
import { buildSingleOpBatchPayload } from '../../../features/analytics/odata-guardrails.ts';
import { normalizeMyApprovals } from '../../../features/pipelines/list-my-pending-approvals/my-approvals.ts';
import { ListMyPendingApprovalsOutputSchema } from '../../../features/pipelines/list-my-pending-approvals/schema.ts';
import { normalizeMyPipelineRuns } from '../../../features/pipelines/list-my-pipeline-runs/my-pipeline-runs.ts';
import { ListMyPipelineRunsOutputSchema } from '../../../features/pipelines/list-my-pipeline-runs/schema.ts';
import {
  MAX_COMBINED_MY_PR_FETCH_TOP,
  mergeMyPullRequests,
} from '../../../features/pull-requests/list-my-pull-requests/my-pull-requests.ts';
import { ListMyPullRequestsOutputSchema } from '../../../features/pull-requests/schemas.ts';
import { aggregateMyBranches } from '../../../features/repositories/list-my-branches/my-branches.ts';
import { ListMyBranchesOutputSchema } from '../../../features/repositories/schemas.ts';
import {
  CreateWikiPageSchema,
  UpdateWikiPageSchema,
} from '../../../features/wikis/schemas.ts';
import { buildUpdateWikiPageRequest } from '../../../features/wikis/wiki-client.ts';
import { normalizeBacklogWorkItems } from '../../../features/work/backlog-core.ts';
import { GetBacklogWorkItemsOutputSchema } from '../../../features/work/output-schemas.ts';
import {
  buildMyWorkItemsWiql,
  buildRecentActivityResponse,
} from '../../../features/work-items/list-my-work-items/my-work-items-query.ts';
import {
  MAX_WIQL_TOP,
  computeServerQueryTop,
  paginateWorkItemIds,
} from '../../../features/work-items/list-work-items/query-result.ts';
import { ListMyWorkItemsOutputSchema } from '../../../features/work-items/output-schemas.ts';
import { resolveWorkItemProjectId } from '../../../features/work-items/resolve-work-item-project.ts';
import { buildCreatePatchDocument } from '../../../features/work-items/work-item-patch-core.ts';
import { createBasicAuthHeader } from '../../auth/auth-factory.ts';
import { normalizeUniqueStrings } from '../../domain/ado-normalization.ts';
import { AzureDevOpsValidationError } from '../../errors/index.ts';
import { toJsonSchema } from '../../utils/to-json-schema.ts';

// oxlint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\r\n\u0000-\u001f\u007f]/;

const asciiControlCharArb: fc.Arbitrary<string> = fc.oneof(
  fc.constant('\r'),
  fc.constant('\n'),
  fc.constant('\r\n'),
  fc.constant('\u0000'),
  fc.integer({ min: 0x00, max: 0x1f }).map((code) => String.fromCharCode(code)),
  fc.constant('\u007f'),
);

const printableAsciiFragmentArb: fc.Arbitrary<string> = fc.stringMatching(
  /^[A-Za-z0-9._:/"=-]{1,16}$/,
);

const poisonedHeaderValueArb: fc.Arbitrary<string> = fc
  .tuple(
    printableAsciiFragmentArb,
    asciiControlCharArb,
    printableAsciiFragmentArb,
  )
  .map(([prefix, ctrl, suffix]) => `${prefix}${ctrl}${suffix}`);

const ajv = new AjvJsonSchemaValidator();
const validateListMyWorkItems = ajv.getValidator(
  toJsonSchema(ListMyWorkItemsOutputSchema),
);
const validateGetBacklogWorkItems = ajv.getValidator(
  toJsonSchema(GetBacklogWorkItemsOutputSchema),
);
const validateListMyPullRequests = ajv.getValidator(
  toJsonSchema(ListMyPullRequestsOutputSchema),
);
const validateListMyBranches = ajv.getValidator(
  toJsonSchema(ListMyBranchesOutputSchema),
);
const validateListMyPipelineRuns = ajv.getValidator(
  toJsonSchema(ListMyPipelineRunsOutputSchema),
);
const validateListMyPendingApprovals = ajv.getValidator(
  toJsonSchema(ListMyPendingApprovalsOutputSchema),
);

void describe('Category 4 Property Guard 1: HTTP header injection & control-char fuzzing', () => {
  void it('UpdateWikiPageSchema, CreateWikiPageSchema, and buildUpdateWikiPageRequest reject all CR/LF/NUL/control-char strings cleanly', async () => {
    await fc.assert(
      fc.property(poisonedHeaderValueArb, (badETag) => {
        const updateParsed = UpdateWikiPageSchema.safeParse({
          wikiId: 'wiki-1',
          pagePath: '/Home',
          content: '# Body',
          eTag: badETag,
        });
        assert.strictEqual(updateParsed.success, false);

        const createParsed = CreateWikiPageSchema.safeParse({
          wikiId: 'wiki-1',
          pagePath: '/Home',
          content: '# Body',
          eTag: badETag,
        });
        assert.strictEqual(createParsed.success, false);

        assert.throws(
          () =>
            buildUpdateWikiPageRequest({
              baseUrl: 'https://tfs.corp.local/DefaultCollection',
              project: 'Proj',
              wikiId: 'wiki-1',
              pagePath: '/Home',
              apiVersion: '7.0',
              content: { content: '# Body' },
              options: { eTag: badETag },
            }),
          AzureDevOpsValidationError,
        );
      }),
      { numRuns: 150 },
    );
  });

  void it('accepts safe printable ETags and never emits control characters in If-Match', async () => {
    await fc.assert(
      fc.property(printableAsciiFragmentArb, (safeETag) => {
        const updateParsed = UpdateWikiPageSchema.safeParse({
          wikiId: 'wiki-1',
          pagePath: '/Home',
          content: '# Body',
          eTag: safeETag,
        });
        assert.strictEqual(updateParsed.success, true);

        const req = buildUpdateWikiPageRequest({
          baseUrl: 'https://tfs.corp.local/DefaultCollection',
          project: 'Proj',
          wikiId: 'wiki-1',
          pagePath: '/Home',
          apiVersion: '7.0',
          content: { content: '# Body' },
          options: { eTag: safeETag },
        });
        const ifMatch = req.headers['If-Match'];
        assert.strictEqual(typeof ifMatch, 'string');
        assert.strictEqual(CONTROL_CHAR_RE.test(ifMatch ?? ''), false);
      }),
      { numRuns: 100 },
    );
  });

  void it('buildSingleOpBatchPayload rejects CR, LF, and NUL in target URL and boundary', async () => {
    const crLfNulArb = fc.constantFrom('\r', '\n', '\r\n', '\u0000');
    await fc.assert(
      fc.property(
        printableAsciiFragmentArb,
        crLfNulArb,
        printableAsciiFragmentArb,
        (a, bad, b) => {
          assert.throws(
            () => buildSingleOpBatchPayload(`${a}${bad}${b}`, 'batch_valid'),
            AzureDevOpsValidationError,
          );
          assert.throws(
            () =>
              buildSingleOpBatchPayload('WorkItems?$top=1', `${a}${bad}${b}`),
            AzureDevOpsValidationError,
          );
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('buildMyWorkItemsWiql rejects control characters in projectId, states, and workItemTypes', async () => {
    await fc.assert(
      fc.property(poisonedHeaderValueArb, (poisoned) => {
        assert.throws(
          () => buildMyWorkItemsWiql({ mode: 'assigned', projectId: poisoned }),
          AzureDevOpsValidationError,
        );
        assert.throws(
          () => buildMyWorkItemsWiql({ mode: 'assigned', states: [poisoned] }),
          AzureDevOpsValidationError,
        );
        assert.throws(
          () =>
            buildMyWorkItemsWiql({
              mode: 'created',
              workItemTypes: [poisoned],
            }),
          AzureDevOpsValidationError,
        );
      }),
      { numRuns: 100 },
    );
  });

  void it('createBasicAuthHeader never emits CR/LF/control chars for any arbitrary PAT string', async () => {
    await fc.assert(
      fc.property(fc.string({ minLength: 0, maxLength: 64 }), (pat) => {
        const header = createBasicAuthHeader(pat);
        assert.strictEqual(header.startsWith('Basic '), true);
        assert.strictEqual(CONTROL_CHAR_RE.test(header), false);
      }),
      { numRuns: 150 },
    );
  });
});

void describe('Category 4 Property Guard 2: Pagination ceiling & AJV outputSchema invariants', () => {
  void it('WIQL pagination ceiling invariant: hasMore === true implies skip + count < MAX_WIQL_TOP', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_WIQL_TOP - 1 }),
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 0, max: MAX_WIQL_TOP }),
        (skip, top, totalRefs) => {
          const wiqlTop = computeServerQueryTop({ skip, top: top + 1 });
          assert.ok(wiqlTop !== undefined && wiqlTop <= MAX_WIQL_TOP);

          const returnedLen = Math.min(totalRefs, wiqlTop);
          const pageLen = Math.max(0, Math.min(top, returnedLen - skip));
          const reachedCeiling = skip + pageLen >= MAX_WIQL_TOP;
          const truncatedByCeiling =
            wiqlTop === MAX_WIQL_TOP && returnedLen >= MAX_WIQL_TOP;
          const hasMore =
            !reachedCeiling &&
            (returnedLen > skip + pageLen || truncatedByCeiling);

          if (hasMore) {
            assert.ok(
              skip + pageLen < MAX_WIQL_TOP,
              `Dead-end pagination: skip=${skip}, pageLen=${pageLen}, MAX_WIQL_TOP=${MAX_WIQL_TOP}`,
            );
          }

          const sampleRefs = Array.from(
            { length: Math.min(returnedLen, 50) },
            (_, idx) => ({ id: idx + 1 }),
          );
          const sliced = paginateWorkItemIds(sampleRefs, {
            skip: Math.min(skip, 50),
            top,
          });
          assert.ok(sliced.length <= top);
        },
      ),
      { numRuns: 300 },
    );
  });

  void it('buildRecentActivityResponse advances strictly when hasMore === true and always passes AJV', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 0, max: 70 }),
        (totalItems, top, skip) => {
          const rawItems = Array.from({ length: totalItems }, (_, i) => ({
            id: i + 1,
            title: `WI ${i + 1}`,
            state: 'Active',
            workItemType: 'Task',
            teamProject: 'Proj',
            activityType: 0,
            activityDate: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
          }));

          const page = buildRecentActivityResponse(rawItems, { top, skip });
          assert.strictEqual(page.count, page.items.length);
          assert.ok(page.count <= top);
          assert.strictEqual(
            validateListMyWorkItems(page).valid,
            true,
            'buildRecentActivityResponse output must pass AJV',
          );

          if (page.hasMore) {
            assert.ok(page.count > 0);
            const nextPage = buildRecentActivityResponse(rawItems, {
              top,
              skip: skip + page.count,
            });
            assert.strictEqual(
              validateListMyWorkItems(nextPage).valid,
              true,
              'next page of buildRecentActivityResponse must pass AJV',
            );
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('normalizeBacklogWorkItems advances strictly when hasMore === true and always passes AJV', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 1, max: 40 }),
        fc.integer({ min: 0, max: 70 }),
        (totalItems, top, skip) => {
          const raw = {
            workItems: Array.from({ length: totalItems }, (_, i) => ({
              target: { id: i + 1 },
            })),
          };
          const page = normalizeBacklogWorkItems(
            raw,
            'Microsoft.RequirementCategory',
            { top, skip },
          );
          assert.strictEqual(page.count, page.references.length);
          assert.ok(page.count <= top);
          assert.strictEqual(
            validateGetBacklogWorkItems({ projectId: 'Proj', ...page }).valid,
            true,
          );

          if (page.hasMore) {
            assert.strictEqual(page.nextSkip, skip + page.count);
            assert.ok(page.count > 0);
            const nextPage = normalizeBacklogWorkItems(
              raw,
              'Microsoft.RequirementCategory',
              { top, skip: page.nextSkip },
            );
            assert.strictEqual(
              validateGetBacklogWorkItems({ projectId: 'Proj', ...nextPage })
                .valid,
              true,
            );
          } else {
            assert.strictEqual(page.nextSkip, undefined);
          }
        },
      ),
      { numRuns: 150 },
    );
  });

  void it('mergeMyPullRequests never returns count=0 with hasMore=true across all roles, overlaps, invalid IDs, and MAX_COMBINED_MY_PR_FETCH_TOP', async () => {
    const roleArb = fc.constantFrom(
      'all' as const,
      'author' as const,
      'reviewer' as const,
    );
    const prEntryArb = fc.oneof(
      fc
        .tuple(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 0, max: 60 }))
        .map(([id, sec]) => ({
          pullRequestId: id,
          title: `PR ${id}`,
          status: 1,
          creationDate: new Date(Date.UTC(2026, 0, 1, 0, 0, sec)),
        })),
      fc.constantFrom(
        { pullRequestId: undefined, title: 'Missing ID', status: 1 },
        { pullRequestId: Number.NaN, title: 'NaN ID', status: 1 },
        { pullRequestId: 1.5, title: 'Non-integer ID', status: 1 },
      ),
    );

    await fc.assert(
      fc.property(
        roleArb,
        fc.array(prEntryArb, { minLength: 0, maxLength: 30 }),
        fc.array(prEntryArb, { minLength: 0, maxLength: 30 }),
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 0, max: 45 }),
        fc.oneof(
          fc.constant(MAX_COMBINED_MY_PR_FETCH_TOP),
          fc.integer({ min: 1, max: 30 }),
        ),
        (role, authored, reviewing, top, skip, fetchedLimitPerQuery) => {
          const res = mergeMyPullRequests({
            currentUserId: 'u1',
            projectId: 'Proj',
            role,
            status: 'active',
            authored,
            reviewing,
            top,
            skip,
            fetchedLimitPerQuery,
          });
          assert.strictEqual(res.count, res.pullRequests.length);
          assert.ok(res.count <= top);
          assert.strictEqual(
            res.count === 0 && res.hasMore,
            false,
            `Dead-end pagination for role=${role}, skip=${skip}, top=${top}, limit=${fetchedLimitPerQuery}`,
          );
          assert.strictEqual(validateListMyPullRequests(res).valid, true);
        },
      ),
      { numRuns: 200 },
    );
  });

  void it('mergeMyPullRequests, aggregateMyBranches, normalizeMyPipelineRuns, and normalizeMyApprovals always satisfy count bounds and AJV outputSchema', async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 25 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 0, max: 25 }),
        (total, top, skip) => {
          const prs = Array.from({ length: total }, (_, i) => ({
            pullRequestId: i + 1,
            title: `PR ${i + 1}`,
            status: 1,
            creationDate: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
          }));
          const prRes = mergeMyPullRequests({
            currentUserId: 'u1',
            projectId: 'Proj',
            role: 'author',
            status: 'active',
            authored: prs,
            top,
            skip,
          });
          assert.strictEqual(prRes.count, prRes.pullRequests.length);
          assert.ok(prRes.count <= top);
          assert.strictEqual(validateListMyPullRequests(prRes).valid, true);

          const branchRes = aggregateMyBranches({
            projectId: 'Proj',
            batches: [
              {
                repositoryId: 'r1',
                repositoryName: 'repo-1',
                branches: Array.from({ length: total }, (_, i) => ({
                  name: `feat-${i}`,
                  refName: `refs/heads/feat-${i}`,
                  isLocked: false,
                })),
              },
            ],
            top,
            scannedRepositories: 1,
            truncatedRepositories: 0,
          });
          assert.strictEqual(branchRes.count, branchRes.branches.length);
          assert.ok(branchRes.count <= top);
          assert.strictEqual(validateListMyBranches(branchRes).valid, true);

          const runRes = normalizeMyPipelineRuns(
            Array.from({ length: total }, (_, i) => ({
              id: i + 1,
              status: 2,
              result: 2,
            })),
            { userId: 'u1', projectId: 'Proj', top },
          );
          assert.strictEqual(runRes.count, runRes.runs.length);
          assert.ok(runRes.count <= top);
          assert.strictEqual(validateListMyPipelineRuns(runRes).valid, true);

          const approvalRes = normalizeMyApprovals(
            Array.from({ length: total }, (_, i) => ({
              id: `appr-${i + 1}`,
              status: 'pending',
              steps: [],
            })),
            {
              currentUserId: 'u1',
              projectId: 'Proj',
              state: 'pending',
              top,
            },
          );
          assert.strictEqual(approvalRes.count, approvalRes.approvals.length);
          assert.ok(approvalRes.count <= top);
          assert.strictEqual(
            validateListMyPendingApprovals(approvalRes).valid,
            true,
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});

void describe('Category 4 Property Guard 3: Zero-value & whitespace-only boundary parity (#556, #562, #567, #568)', () => {
  void it('days=0 in compileAnalyticsMetricPreset always emits a lookback filter clause across all 6 metrics', async () => {
    const metricArb = fc.constantFrom(
      'pipeline_pass_rate' as const,
      'pipeline_duration_percentiles' as const,
      'flaky_tests' as const,
      'failed_tests' as const,
      'work_item_cycle_time' as const,
      'work_item_counts' as const,
    );
    const validDateArb = fc
      .integer({ min: 1_577_836_800_000, max: 1_893_456_000_000 })
      .map((ms) => new Date(ms));

    await fc.assert(
      fc.property(metricArb, validDateArb, (metric, now) => {
        const compiled = compileAnalyticsMetricPreset(
          { metric, days: 0, scope: 'project', version: 'v4.0-preview' },
          now,
        );
        assert.ok(
          compiled.apply.includes(' ge '),
          `days=0 must not be dropped as falsy for metric=${metric}: ${compiled.apply}`,
        );
      }),
      { numRuns: 100 },
    );
  });

  void it('priority=0 in buildCreatePatchDocument always emits Priority=0 patch operation', async () => {
    await fc.assert(
      fc.property(printableAsciiFragmentArb, (title) => {
        const doc = buildCreatePatchDocument({ title, priority: 0 });
        const priorityOp = doc.find(
          (op) => op.path === '/fields/Microsoft.VSTS.Common.Priority',
        );
        assert.deepStrictEqual(priorityOp, {
          op: 'add',
          path: '/fields/Microsoft.VSTS.Common.Priority',
          value: 0,
        });
      }),
      { numRuns: 100 },
    );
  });

  void it('whitespace-only projectId in resolveWorkItemProjectId always falls back to witApi.getWorkItem', async () => {
    const whitespaceArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), {
        minLength: 0,
        maxLength: 8,
      })
      .map((chars) => chars.join(''));

    await fc.assert(
      fc.property(
        whitespaceArb,
        fc.integer({ min: 1, max: 10_000 }),
        async (blankProject, workItemId) => {
          const getWorkItem = mock.fn(() =>
            Promise.resolve({
              id: workItemId,
              fields: { 'System.TeamProject': 'FallbackProject' },
            }),
          );
          const witApi = { getWorkItem } as unknown as IWorkItemTrackingApi;
          const resolved = await resolveWorkItemProjectId(
            witApi,
            workItemId,
            blankProject,
          );
          assert.strictEqual(resolved, 'FallbackProject');
          assert.strictEqual(getWorkItem.mock.callCount(), 1);
        },
      ),
      { numRuns: 60 },
    );
  });

  void it('normalizeUniqueStrings drops blanks, deduplicates case-insensitively preserving first-seen casing, and is idempotent', async () => {
    const entryArb = fc.oneof(
      fc.constant(''),
      fc.constant('   '),
      fc.constant('\t\n'),
      fc
        .tuple(
          fc.constantFrom('', ' ', '\t'),
          fc.constantFrom(
            'Active',
            'active',
            'ACTIVE',
            'New',
            'new',
            'Bug',
            'bug',
          ),
          fc.constantFrom('', ' ', '\n'),
        )
        .map(([l, core, r]) => `${l}${core}${r}`),
    );

    await fc.assert(
      fc.property(
        fc.array(entryArb, { minLength: 0, maxLength: 20 }),
        (raw) => {
          const normalized = normalizeUniqueStrings(raw);
          const lowerSet = new Set<string>();
          for (const item of normalized) {
            assert.strictEqual(item, item.trim());
            assert.ok(item.length > 0);
            const lower = item.toLowerCase();
            assert.strictEqual(lowerSet.has(lower), false);
            lowerSet.add(lower);
          }
          assert.deepStrictEqual(
            normalizeUniqueStrings(normalized),
            normalized,
          );
        },
      ),
      { numRuns: 150 },
    );
  });
});
