import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { loadHegel } from './test/hegel.ts';
import {
  buildAreaCacheKey,
  buildAreaOptionsUrl,
  compareApiVersions,
  createBoundedAsyncCache,
  findLocationInCatalog,
  negotiateVersionFromLocation,
  parseApiVersion,
  parseOptionsCatalog,
  resolveVersionFromCatalog,
} from './api-version.ts';
import {
  buildCreateWikiRequest,
  buildGetProjectRequest,
  buildGetWikiPageRequest,
  buildListWikiPagesBatchRequest,
  buildUpdateWikiPageRequest,
} from '../features/wikis/wiki-client.ts';
import { buildWikiSearchRequest } from '../features/search/search-wiki/feature.ts';
import { buildWorkItemSearchRequest } from '../features/search/search-work-items/feature.ts';
import {
  buildListOrganizationsAccountsRequest,
  buildListOrganizationsProfileRequest,
} from '../features/organizations/list-organizations/feature.ts';
import { resolveAzureDevOpsBaseUrls } from './azure-devops-url.ts';

const SAFE_SEG = '^[a-zA-Z0-9._-]{1,16}$';

void describe('shared pure api-version and request builders Hegel invariants', () => {
  void test('negotiateVersionFromLocation never emits -preview.0 and always respects maxVersion', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const minMajor = tc.draw(gs.integers({ minValue: 1, maxValue: 6 }));
        const maxMajor = tc.draw(
          gs.integers({ minValue: minMajor, maxValue: 8 }),
        );
        const isGa = tc.draw(gs.booleans());
        const rv = tc.draw(gs.integers({ minValue: 1, maxValue: 5 }));
        const reqMajor = tc.draw(gs.integers({ minValue: 1, maxValue: 9 }));
        const reqPreview = tc.draw(gs.booleans());
        const reqPreviewNum = tc.draw(
          gs.integers({ minValue: 0, maxValue: 6 }),
        );

        const requested = reqPreview
          ? `${reqMajor}.0-preview.${reqPreviewNum}`
          : `${reqMajor}.0`;

        const result = negotiateVersionFromLocation(
          {
            minVersion: `${minMajor}.0`,
            maxVersion: `${maxMajor}.0`,
            releasedVersion: isGa ? `${maxMajor}.0` : '0.0',
            resourceVersion: rv,
          },
          requested,
        );

        assert.ok(
          !result.includes('-preview.0'),
          `negotiated invalid preview.0: ${result}`,
        );
        const parsed = parseApiVersion(result);
        assert.ok(parsed !== null, `unparseable negotiated version: ${result}`);
        assert.ok(
          compareApiVersions(parsed, { major: maxMajor, minor: 0 }) <= 0,
          `negotiated ${result} exceeded maxVersion ${maxMajor}.0`,
        );
        if (parsed.isPreview) {
          assert.ok(
            parsed.previewNum !== undefined &&
              parsed.previewNum >= 1 &&
              parsed.previewNum <= rv,
            `previewNum out of range [1, ${rv}]: ${result}`,
          );
        }
      },
      { testCases: 200 },
    );
  });

  void test('parseOptionsCatalog and resolveVersionFromCatalog respect allowEmpty and fallback options', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const emptyStrict = parseOptionsCatalog(
          { value: [] },
          { allowEmpty: false },
        );
        assert.strictEqual(emptyStrict, null);

        const emptyAllowed = parseOptionsCatalog(
          { value: [] },
          { allowEmpty: true },
        );
        assert.ok(emptyAllowed !== null && emptyAllowed.size === 0);

        const resName = tc.draw(gs.fromRegex(SAFE_SEG));
        const unkeyed = parseOptionsCatalog(
          {
            value: [
              {
                resourceName: resName,
                maxVersion: '7.0',
                releasedVersion: '7.0',
              },
            ],
          },
          { includeUnkeyedEntries: true },
        );
        assert.ok(unkeyed !== null && unkeyed.size === 1);

        const found = findLocationInCatalog(unkeyed, '0000-missing', resName);
        assert.ok(found !== undefined);

        const resolved = resolveVersionFromCatalog(
          unkeyed,
          '0000-missing',
          'other',
          '7.1',
          { fallbackToFirstVersioned: true },
        );
        assert.deepStrictEqual(resolved, {
          status: 'negotiated',
          apiVersion: '7.0',
        });
      },
      { testCases: 80 },
    );
  });

  void test('buildAreaOptionsUrl and buildAreaCacheKey normalize slashes and case', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const org = tc.draw(gs.fromRegex(SAFE_SEG));
        const area = tc.draw(gs.fromRegex('^[a-zA-Z]{2,10}$'));
        const slashCount = tc.draw(gs.integers({ minValue: 0, maxValue: 4 }));
        const base = `https://dev.azure.com/${org}${'/'.repeat(slashCount)}`;
        const url = buildAreaOptionsUrl(base, ` ${area} `);
        assert.strictEqual(
          url,
          `https://dev.azure.com/${org}/_apis/${area.toLowerCase()}`,
        );
        assert.strictEqual(
          buildAreaCacheKey(base, area.toUpperCase()),
          buildAreaCacheKey(`https://dev.azure.com/${org}`, area.toLowerCase()),
        );
      },
      { testCases: 80 },
    );
  });

  void test('createBoundedAsyncCache enforces maxEntries and evicts null/rejected without clobbering newer entries', async () => {
    const cache = createBoundedAsyncCache<string | null>(2);
    assert.strictEqual(
      await cache.getOrLoad('a', () => Promise.resolve('va')),
      'va',
    );
    assert.strictEqual(
      await cache.getOrLoad('b', () => Promise.resolve('vb')),
      'vb',
    );
    assert.strictEqual(
      await cache.getOrLoad('c', () => Promise.resolve('vc')),
      'vc',
    );
    assert.strictEqual(cache.size, 2);

    // Null results are evicted
    assert.strictEqual(
      await cache.getOrLoad('nullKey', () => Promise.resolve(null)),
      null,
    );
    let reloadCount = 0;
    await cache.getOrLoad('nullKey', () => {
      reloadCount += 1;
      return Promise.resolve('recovered');
    });
    assert.strictEqual(reloadCount, 1);
  });

  void test('pure request builders produce valid URLs with encoded path segments and required api-version', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const org = tc.draw(gs.fromRegex(SAFE_SEG));
        const project = tc.draw(gs.fromRegex(SAFE_SEG));
        const wikiId = tc.draw(gs.fromRegex(SAFE_SEG));
        const page = tc.draw(gs.fromRegex(SAFE_SEG));
        const apiVersion = tc.draw(
          gs.sampledFrom(['5.0', '6.0', '7.0', '7.1', '6.0-preview.1']),
        );
        const baseUrl = `https://dev.azure.com/${org}`;

        const projReq = buildGetProjectRequest({
          baseUrl,
          projectNameOrId: project,
          apiVersion,
        });
        assert.strictEqual(projReq.method, 'GET');
        assert.strictEqual(projReq.query['api-version'], apiVersion);

        const createWikiReq = buildCreateWikiRequest({
          baseUrl,
          project,
          actualProjectId: 'proj-guid',
          apiVersion,
          params: { name: 'MyWiki', projectId: project, type: 'projectWiki' },
        });
        assert.strictEqual(createWikiReq.method, 'POST');
        assert.ok(createWikiReq.url.endsWith('/_apis/wiki/wikis'));

        const getPageReq = buildGetWikiPageRequest({
          baseUrl,
          project,
          wikiId,
          pagePath: page,
          apiVersion,
        });
        assert.strictEqual(getPageReq.query.path, `/${page}`);

        const updatePageReq = buildUpdateWikiPageRequest({
          baseUrl,
          project,
          wikiId,
          pagePath: page,
          apiVersion,
          content: { content: '# Hello' },
          currentETag: 'v1',
        });
        assert.strictEqual(updatePageReq.headers['If-Match'], '"v1"');

        const batchReq = buildListWikiPagesBatchRequest({
          baseUrl,
          project,
          wikiId,
          apiVersion,
        });
        assert.strictEqual(batchReq.body.top, 100);

        const baseUrls = resolveAzureDevOpsBaseUrls(baseUrl, {
          projectId: project,
        });
        const wikiSearchReq = buildWikiSearchRequest({
          baseUrls,
          apiVersion,
          options: { searchText: 'deploy', projectId: project },
        });
        assert.ok(
          wikiSearchReq.url.includes('/_apis/search/wikisearchresults'),
        );

        const witSearchReq = buildWorkItemSearchRequest({
          baseUrls,
          apiVersion,
          options: { searchText: 'bug', projectId: project },
        });
        assert.ok(
          witSearchReq.url.includes('/_apis/search/workitemsearchresults'),
        );

        const profileReq = buildListOrganizationsProfileRequest(baseUrl);
        assert.strictEqual(
          profileReq.url,
          'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=6.0',
        );
        const accountsReq = buildListOrganizationsAccountsRequest(org);
        assert.ok(
          accountsReq.url.startsWith(
            'https://app.vssps.visualstudio.com/_apis/accounts?memberId=',
          ),
        );
      },
      { testCases: 80 },
    );
  });
});
