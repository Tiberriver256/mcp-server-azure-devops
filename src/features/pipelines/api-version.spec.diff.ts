import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadHegel } from '../../shared/test/hegel.ts';
import { VsoClient } from 'azure-devops-node-api/VsoClient.js';
import type { ApiResourceLocation } from 'azure-devops-node-api/interfaces/common/VsoBaseInterfaces.js';
import { negotiateVersionFromLocation as negotiatePipelineVersion } from './api-version.ts';
import { negotiateWikiVersionFromLocation as negotiateWikiVersion } from '../wikis/api-version.ts';
import { negotiateSearchVersionFromLocation as negotiateSearchVersion } from '../search/api-version.ts';

const vsoClient = new VsoClient('https://dev.azure.com/contoso', {} as never);
const vsoAutoNegotiate = (
  vsoClient as unknown as {
    autoNegotiateApiVersion: (
      location: ApiResourceLocation,
      requestedVersion: string,
    ) => string;
  }
).autoNegotiateApiVersion.bind(vsoClient);

void describe('Direct-HTTP api-version negotiators vs VsoClient Hegel differential tests', () => {
  void it('all direct-HTTP negotiators agree identically, never emit -preview.0, and preserve GA semantics', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const minMaj = tc.draw(
        gs.integers({ minValue: 1, maxValue: 6 }),
        'minMaj',
      );
      const maxMaj = tc.draw(
        gs.integers({ minValue: minMaj, maxValue: 7 }),
        'maxMaj',
      );
      const maxMin = tc.draw(
        gs.integers({ minValue: 0, maxValue: 2 }),
        'maxMin',
      );
      const isPreviewOnly = tc.draw(gs.booleans(), 'isPreviewOnly');
      const relMaj = isPreviewOnly
        ? 0
        : tc.draw(
            gs.integers({ minValue: minMaj, maxValue: maxMaj }),
            'relMaj',
          );
      const relMin = isPreviewOnly
        ? 0
        : relMaj === maxMaj
          ? tc.draw(gs.integers({ minValue: 0, maxValue: maxMin }), 'relMin')
          : tc.draw(gs.integers({ minValue: 0, maxValue: 2 }), 'relMin');
      const rv = tc.draw(gs.integers({ minValue: 1, maxValue: 5 }), 'rv');

      const reqMaj = tc.draw(
        gs.integers({ minValue: 1, maxValue: 8 }),
        'reqMaj',
      );
      const reqMin = tc.draw(
        gs.integers({ minValue: 0, maxValue: 2 }),
        'reqMin',
      );
      const reqPreview = tc.draw(gs.booleans(), 'reqPreview');
      const reqPreviewNum = reqPreview
        ? tc.draw(
            gs.optional(gs.integers({ minValue: 0, maxValue: 6 })),
            'reqPreviewNum',
          )
        : undefined;

      const requested = reqPreview
        ? reqPreviewNum !== undefined
          ? `${reqMaj}.${reqMin}-preview.${reqPreviewNum}`
          : `${reqMaj}.${reqMin}-preview`
        : `${reqMaj}.${reqMin}`;

      const loc: ApiResourceLocation = {
        id: '00000000-0000-0000-0000-000000000001',
        area: 'pipelines',
        resourceName: 'runs',
        routeTemplate: '{project}/_apis/pipelines/{pipelineId}/runs/{runId}',
        resourceVersion: rv,
        minVersion: `${minMaj}.0`,
        maxVersion: `${maxMaj}.${maxMin}`,
        releasedVersion: `${relMaj}.${relMin}`,
      };

      const pipe = negotiatePipelineVersion(loc, requested);
      const wiki = negotiateWikiVersion(loc, requested);
      const search = negotiateSearchVersion(loc, requested);

      // 1. All direct-HTTP area negotiators must behave identically
      assert.equal(pipe, wiki);
      assert.equal(pipe, search);

      // 2. Output must always be a valid Azure DevOps api-version with preview revision >= 1
      assert.match(pipe, /^\d+\.\d+(?:-preview\.[1-9]\d*)?$/);

      // 3. A GA request against an endpoint with a GA releasedVersion must never downgrade to preview
      if (!reqPreview && !isPreviewOnly) {
        assert.ok(
          !pipe.includes('-preview'),
          `GA request ${requested} unexpectedly returned preview ${pipe}`,
        );
      }

      // 4. When requested version is in-range and GA (or preview with valid revision >= 1),
      //    check differential agreement with Microsoft's VsoClient.autoNegotiateApiVersion
      const inRangeGa =
        !reqPreview &&
        !isPreviewOnly &&
        reqMaj >= minMaj &&
        (reqMaj < relMaj || (reqMaj === relMaj && reqMin <= relMin));
      if (inRangeGa) {
        assert.equal(pipe, vsoAutoNegotiate(loc, requested));
      }
    });
  });
});
