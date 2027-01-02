import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import {
  SearchCodeOutputSchema,
  SearchCommitsOutputSchema,
  SearchWikiOutputSchema,
  SearchWorkItemsOutputSchema,
} from './output-schemas.ts';
import { SearchCodeSchema, SearchCommitsSchema } from './schemas.ts';

void describe('search schemas', () => {
  const originalDefaultProject = process.env['AZURE_DEVOPS_DEFAULT_PROJECT'];
  const originalOrgUrl = process.env['AZURE_DEVOPS_ORG_URL'];

  afterEach(() => {
    if (originalDefaultProject === undefined) {
      delete process.env['AZURE_DEVOPS_DEFAULT_PROJECT'];
    } else {
      process.env['AZURE_DEVOPS_DEFAULT_PROJECT'] = originalDefaultProject;
    }
    if (originalOrgUrl === undefined) {
      delete process.env['AZURE_DEVOPS_ORG_URL'];
    } else {
      process.env['AZURE_DEVOPS_ORG_URL'] = originalOrgUrl;
    }
  });

  void describe('SearchCodeSchema', () => {
    void it('does not inject a placeholder projectId when projectId is omitted and AZURE_DEVOPS_DEFAULT_PROJECT is unset', () => {
      process.env['AZURE_DEVOPS_DEFAULT_PROJECT'] = '';

      const parsed = SearchCodeSchema.parse({
        searchText: 'hello',
      });

      assert.strictEqual(parsed.projectId, undefined);
    });

    void it('defaults includeContent to true and includeSnippet to true', () => {
      const parsed = SearchCodeSchema.parse({
        searchText: 'hello',
      });

      assert.strictEqual(parsed.includeContent, true);
      assert.strictEqual(parsed.includeSnippet, true);
      assert.strictEqual(parsed.top, 100);
    });

    void it('does not inject a placeholder organizationId when organizationId is omitted and AZURE_DEVOPS_ORG_URL is unset', () => {
      process.env['AZURE_DEVOPS_ORG_URL'] = '';

      const parsed = SearchCodeSchema.parse({
        searchText: 'hello',
      });

      assert.strictEqual(parsed.organizationId, undefined);
    });
  });

  void describe('SearchCommitsSchema', () => {
    void it('applies defaults for top (25), skip (0), and includeFacets (false)', () => {
      const parsed = SearchCommitsSchema.parse({
        searchText: '  fix auth  ',
      });

      assert.strictEqual(parsed.searchText, 'fix auth');
      assert.strictEqual(parsed.top, 25);
      assert.strictEqual(parsed.skip, 0);
      assert.strictEqual(parsed.includeFacets, false);
      assert.strictEqual(parsed.orderBy, undefined);
      assert.strictEqual(parsed.projectId, undefined);
    });

    void it('rejects empty or whitespace-only searchText and invalid orderBy', () => {
      assert.throws(() => SearchCommitsSchema.parse({ searchText: '   ' }));
      assert.throws(() =>
        SearchCommitsSchema.parse({ searchText: 'fix', orderBy: 'NEWEST' }),
      );
    });
  });

  void describe('search outputSchemas', () => {
    void it('validates facets: null via AJV across SearchCodeOutputSchema, SearchCommitsOutputSchema, SearchWikiOutputSchema, and SearchWorkItemsOutputSchema', () => {
      const ajv = new AjvJsonSchemaValidator();
      const payload = {
        count: 1,
        results: [{ name: 'README.md' }],
        infoCode: 0,
        facets: null,
      };
      for (const schema of [
        SearchCodeOutputSchema,
        SearchCommitsOutputSchema,
        SearchWikiOutputSchema,
        SearchWorkItemsOutputSchema,
      ]) {
        const validate = ajv.getValidator(toOutputJsonSchema(schema));
        assert.strictEqual(validate(payload).valid, true);
      }
    });
  });
});
