import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { VsoClient } from 'azure-devops-node-api/VsoClient.js';
import type { ApiResourceLocation } from 'azure-devops-node-api/interfaces/common/VsoBaseInterfaces.js';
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
import type { ApiResourceLocationLike } from './api-version.ts';
import { normalizeWikiPagePath } from './domain/ado-identifiers.ts';
import {
  buildCreateWikiRequest,
  buildGetProjectRequest,
  buildGetWikiPageRequest,
  buildListWikiPagesBatchRequest,
  buildUpdateWikiPageRequest,
} from '../features/wikis/wiki-client.ts';
import { buildCodeSearchRequest } from '../features/search/search-code/feature.ts';
import { buildWikiSearchRequest } from '../features/search/search-wiki/feature.ts';
import { buildWorkItemSearchRequest } from '../features/search/search-work-items/feature.ts';
import {
  buildListOrganizationsAccountsRequest,
  buildListOrganizationsProfileRequest,
} from '../features/organizations/list-organizations/feature.ts';
import { buildGetMeRequest } from '../features/users/get-me/feature.ts';
import { resolveAzureDevOpsBaseUrls } from './azure-devops-url.ts';
import { buildResolveIdentityRequest } from './session/identity-resolver.ts';

const SAFE_SEG = '^[a-zA-Z0-9._-]{1,16}$';
const RESERVED_URL_CHARS = [
  'a',
  'B',
  '1',
  ' ',
  '/',
  '?',
  '#',
  '%',
  '&',
  '-',
  '_',
] as const;

const vsoClient = new VsoClient('https://dev.azure.com/contoso', {} as never);
const vsoAutoNegotiate = (
  vsoClient as unknown as {
    autoNegotiateApiVersion: (
      location: ApiResourceLocation,
      requestedVersion: string,
    ) => string;
  }
).autoNegotiateApiVersion.bind(vsoClient);

void describe('shared pure api-version and request builders Hegel invariants', () => {
  void test('parseApiVersion round-trips valid versions and strictly rejects invalid syntax', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const major = tc.draw(gs.integers({ minValue: 0, maxValue: 99 }));
        const minor = tc.draw(gs.integers({ minValue: 0, maxValue: 99 }));
        const form = tc.draw(
          gs.sampledFrom(['ga', 'preview-bare', 'preview-numbered'] as const),
        );
        const previewTag = tc.draw(
          gs.sampledFrom(['preview', 'PREVIEW', 'Preview'] as const),
        );
        const previewNum =
          form === 'preview-numbered'
            ? tc.draw(gs.integers({ minValue: 0, maxValue: 99 }))
            : undefined;
        const pad = tc.draw(gs.sampledFrom(['', ' ', '  \t'] as const));

        const raw =
          form === 'ga'
            ? `${pad}${major}.${minor}${pad}`
            : form === 'preview-bare'
              ? `${pad}${major}.${minor}-${previewTag}${pad}`
              : `${pad}${major}.${minor}-${previewTag}.${previewNum}${pad}`;

        const parsed = parseApiVersion(raw);
        assert.ok(parsed !== null, `expected parseable version: ${raw}`);
        assert.strictEqual(parsed.major, major);
        assert.strictEqual(parsed.minor, minor);
        assert.strictEqual(parsed.isPreview, form !== 'ga');
        assert.strictEqual(parsed.previewNum, previewNum);

        // Canonical round-trip formatting parses identically
        const formatted = parsed.isPreview
          ? parsed.previewNum !== undefined
            ? `${parsed.major}.${parsed.minor}-preview.${parsed.previewNum}`
            : `${parsed.major}.${parsed.minor}-preview`
          : `${parsed.major}.${parsed.minor}`;
        assert.deepStrictEqual(parseApiVersion(formatted), parsed);

        // Strict rejection of invalid syntax derived from generated numbers
        const invalidVariants = [
          '',
          '   ',
          `${major}`,
          `${major}.`,
          `.${minor}`,
          `v${major}.${minor}`,
          `${major}.${minor}.0`,
          `-${major}.${minor}`,
          `${major}.-${minor}`,
          `${major}.${minor}-beta.1`,
          `${major}.${minor}-preview.`,
          `${major}.${minor}-preview.abc`,
          `${major}.${minor}-preview.1.2`,
          `${major}. ${minor}`,
          `${major}.${minor} -preview.1`,
        ];
        for (const bad of invalidVariants) {
          assert.strictEqual(
            parseApiVersion(bad),
            null,
            `expected null for invalid api-version "${bad}"`,
          );
        }
      },
      { testCases: 150 },
    );
  });

  void test('compareApiVersions satisfies reflexivity, antisymmetry, transitivity, major-first ordering, and major.minor tuple equivalence across preview/GA', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const a = {
          major: tc.draw(gs.integers({ minValue: 0, maxValue: 20 })),
          minor: tc.draw(gs.integers({ minValue: 0, maxValue: 20 })),
        };
        const b = {
          major: tc.draw(gs.integers({ minValue: 0, maxValue: 20 })),
          minor: tc.draw(gs.integers({ minValue: 0, maxValue: 20 })),
        };
        const c = {
          major: tc.draw(gs.integers({ minValue: 0, maxValue: 20 })),
          minor: tc.draw(gs.integers({ minValue: 0, maxValue: 20 })),
        };

        // Reflexivity
        assert.strictEqual(compareApiVersions(a, a), 0);
        assert.strictEqual(compareApiVersions(b, b), 0);
        assert.strictEqual(compareApiVersions(c, c), 0);

        // Antisymmetry
        const ab = compareApiVersions(a, b);
        const ba = compareApiVersions(b, a);
        assert.strictEqual(Math.sign(ab) + Math.sign(ba), 0);

        // Major-first lexicographic order
        if (a.major < b.major) {
          assert.ok(ab < 0);
        } else if (a.major > b.major) {
          assert.ok(ab > 0);
        } else {
          assert.strictEqual(Math.sign(ab), Math.sign(a.minor - b.minor));
        }

        // Transitivity across all 3 tuples sorted into non-decreasing order
        const [s0, s1, s2] = [a, b, c].sort(compareApiVersions);
        assert.ok(s0 !== undefined && s1 !== undefined && s2 !== undefined);
        const s01 = compareApiVersions(s0, s1);
        const s12 = compareApiVersions(s1, s2);
        const s02 = compareApiVersions(s0, s2);
        assert.ok(s01 <= 0 && s12 <= 0 && s02 <= 0);
        if (s01 < 0 || s12 < 0) {
          assert.ok(s02 < 0);
        }

        // ApiVersionMajorMinor contract: equal major.minor compares equal regardless of preview/GA flags
        const previewParsed = parseApiVersion(
          `${a.major}.${a.minor}-preview.1`,
        );
        const gaParsed = parseApiVersion(`${a.major}.${a.minor}`);
        assert.ok(previewParsed !== null && gaParsed !== null);
        assert.strictEqual(compareApiVersions(previewParsed, gaParsed), 0);
        assert.strictEqual(compareApiVersions(gaParsed, previewParsed), 0);
      },
      { testCases: 200 },
    );
  });

  void test('negotiateVersionFromLocation satisfies bounds/sanitization invariants, idempotence, and differential agreement with VsoClient.autoNegotiateApiVersion', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const minMajor = tc.draw(gs.integers({ minValue: 1, maxValue: 6 }));
        const minMinor = tc.draw(gs.integers({ minValue: 0, maxValue: 2 }));
        const maxMajor = tc.draw(
          gs.integers({ minValue: minMajor, maxValue: 8 }),
        );
        const maxMinor = tc.draw(
          gs.integers({
            minValue: maxMajor === minMajor ? minMinor : 0,
            maxValue: 2,
          }),
        );

        const releaseMode = tc.draw(
          gs.sampledFrom([
            'preview-only',
            'ga-below-max',
            'ga-at-max',
            'omitted',
          ] as const),
        );

        let releasedVersion: string | undefined;
        let releasedTuple: { major: number; minor: number } | null = null;
        if (releaseMode === 'preview-only') {
          releasedVersion = '0.0';
        } else if (releaseMode === 'ga-at-max') {
          releasedVersion = `${maxMajor}.${maxMinor}`;
          releasedTuple = { major: maxMajor, minor: maxMinor };
        } else if (releaseMode === 'ga-below-max') {
          const relMajor = tc.draw(
            gs.integers({ minValue: minMajor, maxValue: maxMajor }),
          );
          const relMinMinor = relMajor === minMajor ? minMinor : 0;
          const relMaxMinor = relMajor === maxMajor ? maxMinor : 2;
          const relMinor = tc.draw(
            gs.integers({ minValue: relMinMinor, maxValue: relMaxMinor }),
          );
          releasedVersion = `${relMajor}.${relMinor}`;
          releasedTuple = { major: relMajor, minor: relMinor };
        }

        // Include invalid resourceVersion inputs: undefined, negative (-5, -1), 0, float (1.5), and NaN
        const rv = tc.draw(
          gs.sampledFrom([
            undefined,
            -5,
            -1,
            0,
            1.5,
            Number.NaN,
            1,
            2,
            3,
            4,
            5,
          ] as const),
        );
        const hasValidRv =
          typeof rv === 'number' && Number.isInteger(rv) && rv > 0;
        const expectedRv = hasValidRv ? rv : 1;

        const reqMajor = tc.draw(gs.integers({ minValue: 1, maxValue: 9 }));
        const reqMinor = tc.draw(gs.integers({ minValue: 0, maxValue: 2 }));
        const reqPreviewNum = tc.draw(
          gs.integers({ minValue: 0, maxValue: 6 }),
        );
        const reqKind = tc.draw(
          gs.sampledFrom([
            'ga',
            'preview-numbered',
            'preview-bare',
            'malformed',
          ] as const),
        );

        let requested: string;
        if (reqKind === 'ga') {
          requested = `${reqMajor}.${reqMinor}`;
        } else if (reqKind === 'preview-numbered') {
          requested = `${reqMajor}.${reqMinor}-preview.${reqPreviewNum}`;
        } else if (reqKind === 'preview-bare') {
          requested = `${reqMajor}.${reqMinor}-preview`;
        } else {
          requested = tc.draw(
            gs.sampledFrom(['', 'invalid', 'v7.1', '7', '7.1-beta.1'] as const),
          );
        }

        const location: ApiResourceLocationLike = {
          minVersion: `${minMajor}.${minMinor}`,
          maxVersion: `${maxMajor}.${maxMinor}`,
          releasedVersion,
          resourceVersion: rv,
        };

        const result = negotiateVersionFromLocation(location, requested);

        // 1. Strict syntactic format: never -preview.0, never bare -preview, never NaN/negative/float preview
        assert.match(
          result,
          /^\d+\.\d+(?:-preview\.[1-9]\d*)?$/,
          `invalid negotiated api-version: ${result} for loc=${JSON.stringify(location)} req=${JSON.stringify(requested)}`,
        );

        const parsed = parseApiVersion(result);
        assert.ok(parsed !== null, `unparseable negotiated version: ${result}`);

        // 2. Always bounded within [minVersion, maxVersion]
        assert.ok(
          compareApiVersions(parsed, { major: minMajor, minor: minMinor }) >= 0,
          `negotiated ${result} fell below minVersion ${minMajor}.${minMinor}`,
        );
        assert.ok(
          compareApiVersions(parsed, { major: maxMajor, minor: maxMinor }) <= 0,
          `negotiated ${result} exceeded maxVersion ${maxMajor}.${maxMinor}`,
        );
        if (parsed.isPreview) {
          assert.ok(
            parsed.previewNum !== undefined &&
              parsed.previewNum >= 1 &&
              parsed.previewNum <= expectedRv,
            `previewNum out of range [1, ${expectedRv}]: ${result}`,
          );
        }

        // 3. Preview-only locations always produce -preview.N (N >= 1)
        if (releasedTuple === null) {
          assert.strictEqual(parsed.isPreview, true);
          assert.ok(parsed.previewNum !== undefined && parsed.previewNum >= 1);
        }

        // 4. GA requests against GA locations never downgrade to -preview and never exceed releasedVersion
        if (reqKind === 'ga' && releasedTuple !== null) {
          assert.strictEqual(parsed.isPreview, false);
          assert.ok(compareApiVersions(parsed, releasedTuple) <= 0);
        }

        // 5. Independent differential verification against Microsoft's VsoClient.autoNegotiateApiVersion
        if (hasValidRv && releasedVersion !== undefined) {
          const vsoLocation: ApiResourceLocation = {
            id: '00000000-0000-0000-0000-000000000001',
            area: 'core',
            resourceName: 'resource',
            routeTemplate: '_apis/core/resource',
            minVersion: `${minMajor}.${minMinor}`,
            maxVersion: `${maxMajor}.${maxMinor}`,
            releasedVersion,
            resourceVersion: rv,
          };

          const reqTuple = { major: reqMajor, minor: reqMinor };
          const minTuple = { major: minMajor, minor: minMinor };
          const maxTuple = { major: maxMajor, minor: maxMinor };
          const reqAtOrAboveMin =
            reqKind !== 'malformed' &&
            compareApiVersions(reqTuple, minTuple) >= 0;
          const reqAtOrBelowMax =
            reqKind !== 'malformed' &&
            compareApiVersions(reqTuple, maxTuple) <= 0;
          const reqAboveMax =
            reqKind !== 'malformed' &&
            compareApiVersions(reqTuple, maxTuple) > 0;

          const inRangeGa =
            reqKind === 'ga' &&
            releasedTuple !== null &&
            reqAtOrAboveMin &&
            compareApiVersions(reqTuple, releasedTuple) <= 0;
          const inRangeValidNumberedPreview =
            reqKind === 'preview-numbered' &&
            reqAtOrAboveMin &&
            reqAtOrBelowMax &&
            reqPreviewNum >= 1 &&
            reqPreviewNum <= rv;
          const aboveMaxAgreed =
            reqAboveMax &&
            (releaseMode === 'ga-at-max' ||
              releaseMode === 'preview-only' ||
              reqKind !== 'ga');
          const nonNumericMalformed =
            reqKind === 'malformed' &&
            (requested === '' || requested === 'invalid');

          if (
            inRangeGa ||
            inRangeValidNumberedPreview ||
            aboveMaxAgreed ||
            nonNumericMalformed
          ) {
            assert.strictEqual(
              result,
              vsoAutoNegotiate(vsoLocation, requested),
              `VsoClient differential mismatch for loc=${JSON.stringify(location)} req=${JSON.stringify(requested)}`,
            );
          }

          // Intentional divergence check: GA request > releasedVersion on ga-below-max stays GA (never downgrades to preview like VsoClient)
          if (
            reqKind === 'ga' &&
            releasedTuple !== null &&
            compareApiVersions(reqTuple, releasedTuple) > 0
          ) {
            assert.strictEqual(result, releasedVersion);
          }
        }

        // 6. Idempotence: negotiating an already-negotiated version yields the exact same version
        assert.strictEqual(
          negotiateVersionFromLocation(location, result),
          result,
          `non-idempotent negotiation for ${result}`,
        );
      },
      { testCases: 250 },
    );

    // Missing or malformed maxVersion returns requestedVersion unchanged
    assert.strictEqual(negotiateVersionFromLocation({}, '7.1'), '7.1');
    assert.strictEqual(
      negotiateVersionFromLocation({ maxVersion: 'invalid' }, '6.0-preview.1'),
      '6.0-preview.1',
    );
  });

  void test('parseOptionsCatalog and resolveVersionFromCatalog enforce GUID precedence, malformed payloads, unkeyed filtering, and unavailable/missing-location states', async () => {
    // Constant empty-catalog checks live outside the property loop
    assert.strictEqual(
      parseOptionsCatalog({ value: [] }, { allowEmpty: false }),
      null,
    );
    const emptyAllowed = parseOptionsCatalog(
      { value: [] },
      { allowEmpty: true },
    );
    assert.ok(emptyAllowed !== null && emptyAllowed.size === 0);

    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const targetId = tc.draw(gs.fromRegex('^[0-9a-f]{8}-[0-9a-f]{4}$'));
        const otherId = tc.draw(gs.fromRegex('^[0-9a-f]{8}-[0-9a-f]{4}$'));
        const targetName = tc.draw(gs.fromRegex(SAFE_SEG));
        const otherName = tc.draw(gs.fromRegex(SAFE_SEG));
        const unkeyedName = tc.draw(gs.fromRegex(SAFE_SEG));
        const fallbackVersion = tc.draw(
          gs.sampledFrom(['7.1', '7.0', '6.0-preview.1']),
        );

        // Malformed payloads always return null and resolve to status === 'unavailable'
        const malformedPayload = tc.draw(
          gs.sampledFrom<unknown>([
            null,
            undefined,
            42,
            'not-an-object',
            true,
            [],
            {},
            { value: 'not-array' },
            { value: 123 },
          ]),
        );
        const parsedMalformed = parseOptionsCatalog(malformedPayload);
        assert.strictEqual(parsedMalformed, null);
        assert.deepStrictEqual(
          resolveVersionFromCatalog(
            parsedMalformed,
            targetId,
            targetName,
            fallbackVersion,
          ),
          { status: 'unavailable', apiVersion: fallbackVersion },
        );

        // includeUnkeyedEntries: false (default) drops entries lacking id
        const unkeyedOnlyPayload = {
          value: [
            {
              resourceName: unkeyedName,
              maxVersion: '7.0',
              releasedVersion: '7.0',
            },
          ],
        };
        const droppedUnkeyed = parseOptionsCatalog(unkeyedOnlyPayload, {
          includeUnkeyedEntries: false,
        });
        assert.ok(droppedUnkeyed !== null && droppedUnkeyed.size === 0);
        assert.strictEqual(
          parseOptionsCatalog(unkeyedOnlyPayload, {
            allowEmpty: false,
            includeUnkeyedEntries: false,
          }),
          null,
        );

        const keptUnkeyed = parseOptionsCatalog(unkeyedOnlyPayload, {
          includeUnkeyedEntries: true,
        });
        assert.ok(keptUnkeyed !== null && keptUnkeyed.size === 1);
        assert.ok(
          findLocationInCatalog(keptUnkeyed, '0000-missing', unkeyedName) !==
            undefined,
        );
        assert.deepStrictEqual(
          resolveVersionFromCatalog(
            keptUnkeyed,
            '0000-missing',
            `other-${unkeyedName}`,
            '7.1',
            { fallbackToFirstVersioned: true },
          ),
          { status: 'negotiated', apiVersion: '7.0' },
        );

        // Multi-entry catalog: GUID match beats resourceName match (case-insensitively)
        const distinctOtherId =
          otherId === targetId ? `${otherId}-alt` : otherId;
        const distinctOtherName =
          otherName.toLowerCase() === targetName.toLowerCase()
            ? `${otherName}-other`
            : otherName;
        const multiCatalog = parseOptionsCatalog({
          value: [
            {
              id: distinctOtherId,
              resourceName: targetName,
              minVersion: '1.0',
              maxVersion: '7.0',
              releasedVersion: '7.0',
            },
            {
              id: targetId,
              resourceName: distinctOtherName,
              minVersion: '1.0',
              maxVersion: '6.0',
              releasedVersion: '6.0',
            },
            {
              resourceName: `unkeyed-${unkeyedName}`,
              maxVersion: '5.0',
              releasedVersion: '5.0',
            },
          ],
        });
        assert.ok(multiCatalog !== null);
        // Unkeyed third entry dropped under default includeUnkeyedEntries: false
        assert.strictEqual(multiCatalog.size, 2);

        // Matching by GUID beats resourceName even though resourceName entry appeared first
        const byGuid = resolveVersionFromCatalog(
          multiCatalog,
          targetId.toUpperCase(),
          targetName,
          '7.1',
        );
        assert.deepStrictEqual(byGuid, {
          status: 'negotiated',
          apiVersion: '6.0',
        });

        // Missing GUID falls back to case-insensitive resourceName match
        const byName = resolveVersionFromCatalog(
          multiCatalog,
          '99999999-missing',
          targetName.toUpperCase(),
          '7.1',
        );
        assert.deepStrictEqual(byName, {
          status: 'negotiated',
          apiVersion: '7.0',
        });

        // Unknown GUID + unknown resourceName without fallback returns missing-location
        const missing = resolveVersionFromCatalog(
          multiCatalog,
          '99999999-missing',
          `missing-${targetName}-${distinctOtherName}`,
          fallbackVersion,
        );
        assert.deepStrictEqual(missing, {
          status: 'missing-location',
          apiVersion: fallbackVersion,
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

  void test('createBoundedAsyncCache matches FIFO capacity, eviction, concurrent deduplication, clear, and stale-write reference model across randomized operation sequences', async () => {
    const { hegel, gs } = await loadHegel();
    await hegel.testAsync(
      async (tc) => {
        const maxEntries = tc.draw(gs.integers({ minValue: 1, maxValue: 5 }));
        const keyPoolSize = tc.draw(gs.integers({ minValue: 2, maxValue: 6 }));
        const keys = Array.from({ length: keyPoolSize }, (_, i) => `k${i}`);
        const opCount = tc.draw(gs.integers({ minValue: 8, maxValue: 18 }));

        const cache = createBoundedAsyncCache<string | null>(maxEntries);
        // Independent FIFO reference model of currently cached settled non-null values
        const model = new Map<string, string>();

        const evictOldestIfAtCapacity = (): void => {
          if (model.size >= maxEntries) {
            const oldestKey = model.keys().next().value;
            if (oldestKey !== undefined) {
              model.delete(oldestKey);
            }
          }
        };

        for (let step = 0; step < opCount; step += 1) {
          const op = tc.draw(
            gs.sampledFrom([
              'load-ok',
              'load-null',
              'load-reject',
              'delete',
              'clear',
              'stale-clear-race',
            ] as const),
          );
          const key = tc.draw(gs.sampledFrom(keys));

          if (op === 'clear') {
            cache.clear();
            model.clear();
          } else if (op === 'delete') {
            cache.delete(key);
            model.delete(key);
          } else if (op === 'load-ok') {
            const concurrency = tc.draw(
              gs.integers({ minValue: 1, maxValue: 4 }),
            );
            const nextVal = `val_${step}_${key}`;
            let loaderCalls = 0;
            let releaseGate!: () => void;
            const gate = new Promise<void>((res) => {
              releaseGate = res;
            });

            const calls = Array.from({ length: concurrency }, () =>
              cache.getOrLoad(key, async () => {
                loaderCalls += 1;
                await gate;
                return nextVal;
              }),
            );
            releaseGate();
            const results = await Promise.all(calls);

            if (model.has(key)) {
              assert.strictEqual(loaderCalls, 0);
              const cachedVal = model.get(key);
              assert.deepStrictEqual(
                results,
                Array.from({ length: concurrency }, () => cachedVal),
              );
            } else {
              assert.strictEqual(loaderCalls, 1);
              assert.deepStrictEqual(
                results,
                Array.from({ length: concurrency }, () => nextVal),
              );
              evictOldestIfAtCapacity();
              model.set(key, nextVal);
            }
          } else if (op === 'load-null') {
            const concurrency = tc.draw(
              gs.integers({ minValue: 1, maxValue: 3 }),
            );
            let loaderCalls = 0;
            let releaseGate!: () => void;
            const gate = new Promise<void>((res) => {
              releaseGate = res;
            });

            const calls = Array.from({ length: concurrency }, () =>
              cache.getOrLoad(key, async () => {
                loaderCalls += 1;
                await gate;
                return null;
              }),
            );
            releaseGate();
            const results = await Promise.all(calls);

            if (model.has(key)) {
              assert.strictEqual(loaderCalls, 0);
              const cachedVal = model.get(key);
              assert.deepStrictEqual(
                results,
                Array.from({ length: concurrency }, () => cachedVal),
              );
            } else {
              // In-flight load takes a slot (evicting oldest if full), then self-evicts on null
              evictOldestIfAtCapacity();
              assert.strictEqual(loaderCalls, 1);
              assert.deepStrictEqual(
                results,
                Array.from({ length: concurrency }, () => null),
              );
            }
          } else if (op === 'load-reject') {
            const concurrency = tc.draw(
              gs.integers({ minValue: 1, maxValue: 3 }),
            );
            let loaderCalls = 0;
            let releaseGate!: () => void;
            const gate = new Promise<void>((res) => {
              releaseGate = res;
            });

            const calls = Array.from({ length: concurrency }, () =>
              cache.getOrLoad(key, async () => {
                loaderCalls += 1;
                await gate;
                throw new Error(`err_${step}`);
              }),
            );
            const settledPromise = Promise.allSettled(calls);
            releaseGate();
            const settled = await settledPromise;

            if (model.has(key)) {
              assert.strictEqual(loaderCalls, 0);
              const cachedVal = model.get(key);
              for (const outcome of settled) {
                assert.strictEqual(outcome.status, 'fulfilled');
                assert.strictEqual(outcome.value, cachedVal);
              }
            } else {
              // In-flight load takes a slot (evicting oldest if full), then self-evicts on reject
              evictOldestIfAtCapacity();
              assert.strictEqual(loaderCalls, 1);
              for (const outcome of settled) {
                assert.strictEqual(outcome.status, 'rejected');
                assert.ok(outcome.reason instanceof Error);
                assert.match(outcome.reason.message, new RegExp(`err_${step}`));
              }
            }
          } else {
            // stale-clear-race: an older in-flight null/reject settling after clear() must NOT clobber newer cached entry
            const staleOutcome = tc.draw(
              gs.sampledFrom(['null', 'reject'] as const),
            );
            const freshVal = `fresh_${step}_${key}`;
            cache.clear();
            model.clear();

            let resolveStale!: (v: null) => void;
            let rejectStale!: (err: Error) => void;
            const stalePromise = cache.getOrLoad(
              key,
              () =>
                new Promise<string | null>((res, rej) => {
                  resolveStale = res;
                  rejectStale = rej;
                }),
            );

            cache.clear();
            const loadedFresh = await cache.getOrLoad(key, () =>
              Promise.resolve(freshVal),
            );
            assert.strictEqual(loadedFresh, freshVal);
            model.set(key, freshVal);

            if (staleOutcome === 'null') {
              resolveStale(null);
              assert.strictEqual(await stalePromise, null);
            } else {
              const expectReject = assert.rejects(
                () => stalePromise,
                /stale-failure/,
              );
              rejectStale(new Error('stale-failure'));
              await expectReject;
            }
          }

          assert.strictEqual(cache.size, model.size);
          assert.ok(cache.size <= maxEntries);
        }

        // Verify every surviving entry in the reference model is still a cache hit with exact value
        for (const [key, expectedVal] of model.entries()) {
          let sentinelCalls = 0;
          const actual = await cache.getOrLoad(key, () => {
            sentinelCalls += 1;
            return Promise.resolve('unexpected-reload');
          });
          assert.strictEqual(sentinelCalls, 0);
          assert.strictEqual(actual, expectedVal);
        }
      },
      { testCases: 60 },
    );
  });

  void test('pure request builders percent-encode reserved URL characters and attach required api-version on all 12 builders', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test(
      (tc) => {
        const drawReservedSeg = (label: string): string => {
          const mid = tc.draw(
            gs.arrays(gs.sampledFrom(RESERVED_URL_CHARS), {
              minSize: 1,
              maxSize: 5,
            }),
            label,
          );
          return `p${mid.join('')}z`;
        };

        const org = drawReservedSeg('org');
        const project = drawReservedSeg('project');
        const wikiId = drawReservedSeg('wikiId');
        const page = drawReservedSeg('page');
        const publicAlias = drawReservedSeg('publicAlias');
        const apiVersion = tc.draw(
          gs.sampledFrom(['5.0', '6.0', '7.0', '7.1', '6.0-preview.1']),
        );
        const encodedOrg = encodeURIComponent(org);
        const encodedProject = encodeURIComponent(project);
        const encodedWikiId = encodeURIComponent(wikiId);
        const baseUrl = `https://dev.azure.com/${encodedOrg}`;

        // 1. buildGetProjectRequest
        const projReq = buildGetProjectRequest({
          baseUrl,
          projectNameOrId: project,
          apiVersion,
        });
        assert.strictEqual(projReq.method, 'GET');
        assert.strictEqual(
          projReq.url,
          `${baseUrl}/_apis/projects/${encodedProject}`,
        );
        assert.strictEqual(projReq.query['api-version'], apiVersion);

        // 2. buildCreateWikiRequest
        const createWikiReq = buildCreateWikiRequest({
          baseUrl,
          project,
          actualProjectId: 'proj-guid',
          apiVersion,
          params: { name: 'MyWiki', projectId: project, type: 'projectWiki' },
        });
        assert.strictEqual(createWikiReq.method, 'POST');
        assert.strictEqual(
          createWikiReq.url,
          `${baseUrl}/${encodedProject}/_apis/wiki/wikis`,
        );
        assert.strictEqual(createWikiReq.query['api-version'], apiVersion);

        // 3. buildGetWikiPageRequest
        const getPageReq = buildGetWikiPageRequest({
          baseUrl,
          project,
          wikiId,
          pagePath: page,
          apiVersion,
        });
        assert.strictEqual(getPageReq.method, 'GET');
        assert.strictEqual(
          getPageReq.url,
          `${baseUrl}/${encodedProject}/_apis/wiki/wikis/${encodedWikiId}/pages`,
        );
        assert.strictEqual(getPageReq.query['api-version'], apiVersion);
        assert.strictEqual(getPageReq.query.path, normalizeWikiPagePath(page));

        // 4. buildUpdateWikiPageRequest
        const updatePageReq = buildUpdateWikiPageRequest({
          baseUrl,
          project,
          wikiId,
          pagePath: page,
          apiVersion,
          content: { content: '# Hello' },
          currentETag: 'v1',
        });
        assert.strictEqual(updatePageReq.method, 'PUT');
        assert.strictEqual(
          updatePageReq.url,
          `${baseUrl}/${encodedProject}/_apis/wiki/wikis/${encodedWikiId}/pages`,
        );
        assert.strictEqual(updatePageReq.query['api-version'], apiVersion);
        assert.strictEqual(updatePageReq.headers['If-Match'], '"v1"');

        // 5. buildListWikiPagesBatchRequest
        const batchReq = buildListWikiPagesBatchRequest({
          baseUrl,
          project,
          wikiId,
          apiVersion,
        });
        assert.strictEqual(batchReq.method, 'POST');
        assert.strictEqual(
          batchReq.url,
          `${baseUrl}/${encodedProject}/_apis/wiki/wikis/${encodedWikiId}/pagesbatch`,
        );
        assert.strictEqual(batchReq.query['api-version'], apiVersion);
        assert.strictEqual(batchReq.body.top, 100);

        // 6. buildWikiSearchRequest
        const baseUrls = resolveAzureDevOpsBaseUrls(baseUrl, {
          organizationId: org,
          projectId: project,
        });
        const wikiSearchReq = buildWikiSearchRequest({
          baseUrls,
          apiVersion,
          options: { searchText: 'deploy', projectId: project },
        });
        assert.strictEqual(wikiSearchReq.method, 'POST');
        assert.strictEqual(
          wikiSearchReq.url,
          `https://almsearch.dev.azure.com/${encodedOrg}/${encodedProject}/_apis/search/wikisearchresults`,
        );
        assert.strictEqual(wikiSearchReq.query['api-version'], apiVersion);

        // 7. buildWorkItemSearchRequest
        const witSearchReq = buildWorkItemSearchRequest({
          baseUrls,
          apiVersion,
          options: { searchText: 'bug', projectId: project },
        });
        assert.strictEqual(witSearchReq.method, 'POST');
        assert.strictEqual(
          witSearchReq.url,
          `https://almsearch.dev.azure.com/${encodedOrg}/${encodedProject}/_apis/search/workitemsearchresults`,
        );
        assert.strictEqual(witSearchReq.query['api-version'], apiVersion);

        // 8. buildListOrganizationsProfileRequest
        const profileReq = buildListOrganizationsProfileRequest(baseUrl);
        assert.strictEqual(profileReq.method, 'GET');
        assert.strictEqual(
          profileReq.url,
          'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=6.0',
        );
        assert.strictEqual(
          new URL(profileReq.url).searchParams.get('api-version'),
          '6.0',
        );

        // 9. buildListOrganizationsAccountsRequest
        const accountsReq = buildListOrganizationsAccountsRequest(publicAlias);
        assert.strictEqual(accountsReq.method, 'GET');
        assert.strictEqual(
          accountsReq.url,
          `https://app.vssps.visualstudio.com/_apis/accounts?memberId=${encodeURIComponent(publicAlias)}&api-version=6.0`,
        );
        const parsedAccounts = new URL(accountsReq.url);
        assert.strictEqual(
          parsedAccounts.searchParams.get('memberId'),
          publicAlias,
        );
        assert.strictEqual(
          parsedAccounts.searchParams.get('api-version'),
          '6.0',
        );

        // 10. buildCodeSearchRequest
        const codeSearchReq = buildCodeSearchRequest({
          searchBaseUrl: baseUrls.searchBaseUrl,
          projectId: project,
          apiVersion,
          options: { searchText: 'auth', projectId: project },
        });
        assert.strictEqual(codeSearchReq.method, 'POST');
        assert.strictEqual(
          codeSearchReq.url,
          `https://almsearch.dev.azure.com/${encodedOrg}/${encodedProject}/_apis/search/codesearchresults`,
        );
        assert.strictEqual(codeSearchReq.query['api-version'], apiVersion);

        // 11. buildGetMeRequest
        const getMeReq = buildGetMeRequest(baseUrl);
        assert.strictEqual(getMeReq.method, 'GET');
        assert.strictEqual(
          getMeReq.url,
          `https://vssps.dev.azure.com/${encodedOrg}/_apis/profile/profiles/me?api-version=7.1`,
        );
        assert.strictEqual(
          new URL(getMeReq.url).searchParams.get('api-version'),
          '7.1',
        );

        // 12. buildResolveIdentityRequest
        const identityIdentifier = drawReservedSeg('identityIdentifier');
        const resolveIdReq = buildResolveIdentityRequest({
          baseUrls,
          identifier: identityIdentifier,
          apiVersion,
        });
        assert.strictEqual(resolveIdReq.method, 'GET');
        assert.strictEqual(
          resolveIdReq.url,
          `https://vssps.dev.azure.com/${encodedOrg}/_apis/identities`,
        );
        assert.strictEqual(resolveIdReq.query['api-version'], apiVersion);
        assert.strictEqual(resolveIdReq.query.searchFilter, 'General');
        assert.strictEqual(resolveIdReq.query.filterValue, identityIdentifier);
        assert.strictEqual(resolveIdReq.query.queryMembership, 'None');
      },
      { testCases: 100 },
    );
  });
});
