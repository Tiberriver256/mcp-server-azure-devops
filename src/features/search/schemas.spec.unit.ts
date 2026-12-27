import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import {
  SearchCodeOutputSchema,
  SearchWikiOutputSchema,
  SearchWorkItemsOutputSchema,
} from './output-schemas.ts';
import { SearchCodeSchema } from './schemas.ts';

void describe('search schemas', () => {
  const originalDefaultProject = process.env.AZURE_DEVOPS_DEFAULT_PROJECT;
  const originalOrgUrl = process.env.AZURE_DEVOPS_ORG_URL;

  afterEach(() => {
    if (originalDefaultProject === undefined) {
      delete process.env.AZURE_DEVOPS_DEFAULT_PROJECT;
    } else {
      process.env.AZURE_DEVOPS_DEFAULT_PROJECT = originalDefaultProject;
    }
    if (originalOrgUrl === undefined) {
      delete process.env.AZURE_DEVOPS_ORG_URL;
    } else {
      process.env.AZURE_DEVOPS_ORG_URL = originalOrgUrl;
    }
  });

  void describe('SearchCodeSchema', () => {
    void it('does not inject a placeholder projectId when projectId is omitted and AZURE_DEVOPS_DEFAULT_PROJECT is unset', () => {
      process.env.AZURE_DEVOPS_DEFAULT_PROJECT = '';

      const parsed = SearchCodeSchema.parse({
        searchText: 'hello',
      });

      assert.strictEqual(parsed.projectId, undefined);
    });

    void it('defaults includeContent to false and includeSnippet to true', () => {
      const parsed = SearchCodeSchema.parse({
        searchText: 'hello',
      });

      assert.strictEqual(parsed.includeContent, false);
      assert.strictEqual(parsed.includeSnippet, true);
      assert.strictEqual(parsed.top, 100);
    });

    void it('does not inject a placeholder organizationId when organizationId is omitted and AZURE_DEVOPS_ORG_URL is unset', () => {
      process.env.AZURE_DEVOPS_ORG_URL = '';

      const parsed = SearchCodeSchema.parse({
        searchText: 'hello',
      });

      assert.strictEqual(parsed.organizationId, undefined);
    });
  });

  void describe('search outputSchemas', () => {
    void it('validates facets: null via AJV across SearchCodeOutputSchema, SearchWikiOutputSchema, and SearchWorkItemsOutputSchema', () => {
      const ajv = new AjvJsonSchemaValidator();
      const payload = {
        count: 1,
        results: [{ name: 'README.md' }],
        infoCode: 0,
        facets: null,
      };
      for (const schema of [
        SearchCodeOutputSchema,
        SearchWikiOutputSchema,
        SearchWorkItemsOutputSchema,
      ]) {
        const validate = ajv.getValidator(toOutputJsonSchema(schema));
        assert.strictEqual(validate(payload).valid, true);
      }
    });
  });
});
