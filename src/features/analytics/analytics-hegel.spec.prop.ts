import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadHegel } from '../../shared/test/hegel.ts';
import { AzureDevOpsValidationError } from '../../shared/errors/index.ts';
import { parseEdmxMetadata } from './edmx-parser.ts';
import {
  buildSingleOpBatchPayload,
  parseSingleOpBatchResponse,
  validateAnalyticsQuery,
} from './odata-guardrails.ts';

void describe('Analytics EDMX and OData Hegel property tests', () => {
  void it('parseEdmxMetadata preserves all properties when XML attributes contain literal > or numeric entities', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const propA = tc.draw(
        gs.fromRegex('^[A-Za-z][A-Za-z0-9]{1,12}$'),
        'propA',
      );
      const propB = tc.draw(
        gs.fromRegex('^[A-Za-z][A-Za-z0-9]{1,12}$'),
        'propB',
      );
      tc.assume(
        propA !== propB && propA !== 'WorkItemSK' && propB !== 'WorkItemSK',
      );
      const trickyAttr = tc.draw(
        gs.sampledFrom([
          'a>b',
          'x >= 1 && y > 0',
          'foo&#x20;bar',
          'num&#38;val',
          '&lt;tag&gt;',
        ]),
        'trickyAttr',
      );

      const xml = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0">
  <edmx:DataServices>
    <Schema Namespace="Microsoft.VisualStudio.Services.Analytics.Model">
      <EntityType Name="WorkItem">
        <Key><PropertyRef Name="WorkItemSK" /></Key>
        <Property Name="WorkItemSK" Type="Edm.Int64" Nullable="false" />
        <Property DefaultValue="${trickyAttr}" Name="${propA}" Type="Edm.String" Nullable="false" />
        <Property Name="${propB}" Type="Edm.Int32" Nullable="true" />
      </EntityType>
      <EntityContainer Name="Default">
        <EntitySet Name="WorkItems" EntityType="Microsoft.VisualStudio.Services.Analytics.Model.WorkItem" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

      const parsed = parseEdmxMetadata(xml);
      const wi = parsed.entityTypes.get('WorkItem');
      assert.ok(wi);
      const names = new Set(wi.properties.map((p) => p.name));
      assert.ok(names.has('WorkItemSK'));
      assert.ok(names.has(propA));
      assert.ok(names.has(propB));
      assert.equal(
        wi.properties.find((p) => p.name === propA)?.nullable,
        false,
      );
    });
  });

  void it('buildSingleOpBatchPayload rejects any CR, LF, or NUL injection and emits strictly 1 GET operation', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const prefix = tc.draw(
        gs.fromRegex('^[A-Za-z0-9_/?=&.%-]{1,24}$'),
        'prefix',
      );
      const badChar = tc.draw(
        gs.sampledFrom(['\r', '\n', '\r\n', '\u0000']),
        'badChar',
      );
      const suffix = tc.draw(
        gs.fromRegex('^[A-Za-z0-9_ /.-]{0,20}$'),
        'suffix',
      );
      assert.throws(
        () =>
          buildSingleOpBatchPayload(
            `${prefix}${badChar}${suffix}`,
            'batch_hegel_test',
          ),
        AzureDevOpsValidationError,
      );

      const safe = buildSingleOpBatchPayload(prefix, 'batch_hegel_test');
      const httpOps =
        safe.body.match(
          /^(?:GET|POST|PUT|PATCH|DELETE)\s+.+\s+HTTP\/1\.[01]/gm,
        ) ?? [];
      assert.equal(httpOps.length, 1);
    });
  });

  void it('parseSingleOpBatchResponse preserves JSON string values containing --<boundary> substrings', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const boundary = tc.draw(
        gs.fromRegex('^batch_[a-z0-9]{4,12}$'),
        'boundary',
      );
      const label = tc.draw(gs.fromRegex('^[A-Za-z0-9 _-]{1,16}$'), 'label');
      const title = `${label} --${boundary} trailing`;
      const innerJson = JSON.stringify({ value: [{ Title: title }] });
      const raw =
        `--${boundary}\r\n` +
        `Content-Type: application/http\r\n` +
        `Content-Transfer-Encoding: binary\r\n\r\n` +
        `HTTP/1.1 200 OK\r\n` +
        `Content-Type: application/json\r\n\r\n` +
        `${innerJson}\r\n` +
        `--${boundary}--\r\n`;

      const parsed = parseSingleOpBatchResponse(
        raw,
        `multipart/mixed; boundary=${boundary}`,
      );
      assert.equal(parsed.status, 200);
      assert.deepEqual(parsed.data, { value: [{ Title: title }] });
    });
  });

  void it('validateAnalyticsQuery rejects unbalanced single quotes that could mask blocked OData keywords', async () => {
    const { hegel, gs } = await loadHegel();
    hegel.test((tc) => {
      const clause = tc.draw(
        gs.sampledFrom(['filter', 'apply', 'expand', 'orderby'] as const),
        'clause',
      );
      const suffix = tc.draw(
        gs.sampledFrom([
          'groupby((WorkItemId),aggregate($count as N))',
          'countdistinct(WorkItemId)',
          'Revisions',
          '2026-01-01',
        ]),
        'suffix',
      );
      const badExpr = `'unclosed ${suffix}`;
      assert.throws(
        () =>
          validateAnalyticsQuery({
            entitySet: 'WorkItems',
            select: ['WorkItemId'],
            [clause]: badExpr,
          }),
        AzureDevOpsValidationError,
      );
    });
  });
});
