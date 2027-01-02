import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as fc from 'fast-check';
import { resolveAzureDevOpsBaseUrls } from '../../../shared/azure-devops-url.ts';
import { AzureDevOpsValidationError } from '../../../shared/errors/azure-devops-errors.ts';
import { buildCommitSearchRequest } from './commit-search-core.ts';

const servicesBaseUrls = resolveAzureDevOpsBaseUrls(
  'https://dev.azure.com/prop-org',
);
const serverBaseUrls = resolveAzureDevOpsBaseUrls(
  'https://ado.local/tfs/DefaultCollection',
);

void describe('commit-search-core property tests', () => {
  void it('strips refs/heads/ prefixes and deduplicates branchName filters', async () => {
    await fc.assert(
      fc.property(
        fc.array(
          fc
            .stringMatching(/^[a-zA-Z0-9._/-]{1,24}$/)
            .filter((s) => s.replace(/^\/+|\/+$/g, '').length > 0),
          { minLength: 1, maxLength: 8 },
        ),
        (rawBranches) => {
          const withPrefixes = rawBranches.flatMap((b) => [
            b,
            `refs/heads/${b}`,
            `  refs/heads/${b}  `,
          ]);
          const req = buildCommitSearchRequest({
            baseUrls: servicesBaseUrls,
            apiVersion: '7.2-preview.1',
            options: {
              searchText: 'fix',
              filters: { branchName: withPrefixes },
            },
          });
          const branches = req.body.filters?.['branchName'] ?? [];
          assert.strictEqual(new Set(branches).size, branches.length);
          for (const branch of branches) {
            assert.strictEqual(branch.startsWith('refs/heads/'), false);
            assert.strictEqual(branch.trim(), branch);
            assert.ok(branch.length > 0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  void it('enforces commitStartDate <= commitEndDate for arbitrary ISO dates', async () => {
    const isoDateArb = fc
      .integer({ min: 2015, max: 2030 })
      .chain((year) =>
        fc
          .integer({ min: 1, max: 12 })
          .chain((month) =>
            fc
              .integer({ min: 1, max: 28 })
              .map(
                (day) =>
                  `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
              ),
          ),
      );

    await fc.assert(
      fc.property(isoDateArb, isoDateArb, (startDate, endDate) => {
        if (Date.parse(startDate) > Date.parse(endDate)) {
          assert.throws(
            () =>
              buildCommitSearchRequest({
                baseUrls: servicesBaseUrls,
                apiVersion: '7.2-preview.1',
                options: {
                  searchText: 'fix',
                  filters: {
                    commitStartDate: startDate,
                    commitEndDate: endDate,
                  },
                },
              }),
            AzureDevOpsValidationError,
          );
        } else {
          const req = buildCommitSearchRequest({
            baseUrls: servicesBaseUrls,
            apiVersion: '7.2-preview.1',
            options: {
              searchText: 'fix',
              filters: {
                commitStartDate: startDate,
                commitEndDate: endDate,
              },
            },
          });
          assert.deepStrictEqual(req.body.filters?.['commitStartDate'], [
            startDate,
          ]);
          assert.deepStrictEqual(req.body.filters?.['commitEndDate'], [
            endDate,
          ]);
        }
      }),
      { numRuns: 100 },
    );
  });

  void it('routes Server requests to collection host with URL-encoded project and never leaks almsearch.dev.azure.com', async () => {
    await fc.assert(
      fc.property(
        fc
          .stringMatching(/^[a-zA-Z0-9 _.-]{1,24}$/)
          .filter((s) => s.trim().length > 0),
        fc.constantFrom('ASC' as const, 'DESC' as const),
        (projectId, orderBy) => {
          const req = buildCommitSearchRequest({
            baseUrls: serverBaseUrls,
            apiVersion: '7.0',
            options: {
              searchText: 'refactor',
              projectId,
              orderBy,
            },
          });
          const parsedUrl = new URL(req.url);
          assert.strictEqual(parsedUrl.protocol, 'https:');
          assert.strictEqual(parsedUrl.hostname, 'ado.local');
          assert.strictEqual(
            req.url,
            `https://ado.local/tfs/DefaultCollection/${encodeURIComponent(projectId.trim())}/_apis/search/commitSearchResults`,
          );
          assert.deepStrictEqual(req.body.$orderBy, [
            { field: 'commitDate', sortOrder: orderBy },
          ]);
        },
      ),
      { numRuns: 100 },
    );
  });
});
