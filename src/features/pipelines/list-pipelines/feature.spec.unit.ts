import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type { WebApi } from 'azure-devops-node-api';
import type { IPipelinesApi } from 'azure-devops-node-api/PipelinesApi.js';
import { toJsonSchema } from '../../../shared/utils/to-json-schema.ts';
import { ListPipelinesOutputSchema } from '../output-schemas.ts';
import { listPipelines, listPipelinesPage } from './feature.ts';
import { ListPipelinesSchema } from './schema.ts';

const ajv = new AjvJsonSchemaValidator();
const validateListPipelinesOutput = ajv.getValidator(
  toJsonSchema(ListPipelinesOutputSchema),
);

void describe('listPipelines / listPipelinesPage unit', () => {
  void it('preserves continuationToken when parsing MCP tool input through ListPipelinesSchema', () => {
    const parsed = ListPipelinesSchema.parse({
      projectId: 'Proj',
      top: 1,
      continuationToken: 'pipe-tok-2',
    });
    assert.deepStrictEqual(parsed, {
      projectId: 'Proj',
      top: 1,
      continuationToken: 'pipe-tok-2',
    });
  });

  void it('extracts x-ms-continuationtoken via getVersionedVsoCollection and passes AJV outputSchema', async () => {
    const restGet = mock.fn((url: string) => {
      if (url.includes('continuationToken=pipe-tok-2')) {
        return Promise.resolve({
          statusCode: 200,
          headers: {},
          result: {
            value: [{ id: 2, name: 'Release', folder: '\\', revision: 1 }],
          },
        });
      }
      return Promise.resolve({
        statusCode: 200,
        headers: { 'x-ms-continuationtoken': 'pipe-tok-2' },
        result: {
          value: [{ id: 1, name: 'CI', folder: '\\', revision: 3 }],
        },
      });
    });

    const pipelinesApi = {
      vsoClient: {
        getVersioningData: mock.fn(
          (
            _ver: string,
            _area: string,
            _loc: string,
            _route?: Record<string, unknown>,
            query?: Record<string, unknown>,
          ) => {
            const params = new URLSearchParams();
            for (const [k, v] of Object.entries(query ?? {})) {
              params.set(k, String(v));
            }
            return Promise.resolve({
              requestUrl: `https://tfs.corp.local/DefaultCollection/Proj/_apis/pipelines?${params.toString()}`,
              apiVersion: '7.0',
            });
          },
        ),
      },
      createRequestOptions: mock.fn(() => ({})),
      rest: { get: restGet },
    } as unknown as IPipelinesApi;

    const conn = {
      getPipelinesApi: mock.fn(() => Promise.resolve(pipelinesApi)),
    } as unknown as WebApi;

    const page1 = await listPipelinesPage(conn, {
      projectId: 'Proj',
      top: 1,
      orderBy: 'name asc',
    });
    assert.strictEqual(page1.items.length, 1);
    assert.strictEqual(page1.items[0]?.id, 1);
    assert.strictEqual(page1.continuationToken, 'pipe-tok-2');
    assert.strictEqual(
      validateListPipelinesOutput({
        items: page1.items,
        count: page1.items.length,
        continuationToken: page1.continuationToken,
      }).valid,
      true,
    );

    const page2 = await listPipelinesPage(conn, {
      projectId: 'Proj',
      top: 1,
      continuationToken: page1.continuationToken,
    });
    assert.strictEqual(page2.items.length, 1);
    assert.strictEqual(page2.items[0]?.id, 2);
    assert.strictEqual(page2.continuationToken, undefined);
    assert.strictEqual(
      validateListPipelinesOutput({
        items: page2.items,
        count: page2.items.length,
      }).valid,
      true,
    );
  });

  void it('falls back to SDK pipelinesApi.listPipelines when vsoClient REST support is absent', async () => {
    const sdkListPipelines = mock.fn(() =>
      Promise.resolve([{ id: 42, name: 'Build', folder: '\\', revision: 1 }]),
    );
    const conn = {
      getPipelinesApi: mock.fn(() =>
        Promise.resolve({
          listPipelines: sdkListPipelines,
        } as unknown as IPipelinesApi),
      ),
    } as unknown as WebApi;

    const items = await listPipelines(conn, {
      projectId: 'Proj',
      top: 10,
    });
    assert.strictEqual(sdkListPipelines.mock.callCount(), 1);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0]?.id, 42);
  });
});
