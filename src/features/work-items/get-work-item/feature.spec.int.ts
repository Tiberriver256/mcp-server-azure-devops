import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import { getWorkItem } from './feature.ts';
import {
  getTestConnection,
  shouldSkipIntegrationTest,
} from '../../../shared/test/test-helpers.ts';

import { AzureDevOpsResourceNotFoundError } from '../../../shared/errors/index.ts';
import { createWorkItem } from '../create-work-item/feature.ts';
import { manageWorkItemLink } from '../manage-work-item-link/feature.ts';
import type { CreateWorkItemOptions } from '../types.ts';

const shouldSkip = shouldSkipIntegrationTest();

void describe(
  'getWorkItem integration',
  {
    skip: shouldSkip ? 'No real Azure DevOps connection available' : false,
  },
  () => {
    let connection: WebApi;
    let testWorkItemId: number;
    let linkedWorkItemId: number;
    let projectName: string;

    before(async () => {
      // Get a real connection using environment variables
      const testConnection = await getTestConnection();
      if (!testConnection) {
        throw new Error(
          'Connection should be available when integration tests are enabled',
        );
      }
      connection = testConnection;
      projectName =
        process.env['AZURE_DEVOPS_DEFAULT_PROJECT'] || 'DefaultProject';

      // Create a test work item
      const uniqueTitle = `Test Work Item ${new Date().toISOString()}`;
      const options: CreateWorkItemOptions = {
        title: uniqueTitle,
        description: 'Test work item for get-work-item integration tests',
      };

      const testWorkItem = await createWorkItem(
        connection,
        projectName,
        'Task',
        options,
      );

      // Create another work item to link to the first one
      const linkedItemOptions: CreateWorkItemOptions = {
        title: `Linked Work Item ${new Date().toISOString()}`,
        description: 'Linked work item for get-work-item integration tests',
      };

      const linkedWorkItem = await createWorkItem(
        connection,
        projectName,
        'Task',
        linkedItemOptions,
      );

      if (!testWorkItem?.id || !linkedWorkItem?.id) {
        throw new Error('Failed to create required work items for testing');
      }

      testWorkItemId = testWorkItem.id;
      linkedWorkItemId = linkedWorkItem.id;

      // Create a link between the two work items
      await manageWorkItemLink(connection, projectName, {
        sourceWorkItemId: testWorkItemId,
        targetWorkItemId: linkedWorkItemId,
        operation: 'add',
        relationType: 'System.LinkTypes.Related',
        comment: 'Link created for get-work-item integration tests',
      });
    });

    void test('should retrieve a real work item from Azure DevOps with default expand=all', async () => {
      // Act - get work item by ID
      const result = await getWorkItem(connection, testWorkItemId);

      // Assert
      assert.notStrictEqual(result, undefined);
      assert.strictEqual(result.id, testWorkItemId);

      // Verify expanded fields and data are present
      assert.notStrictEqual(result.fields, undefined);
      assert.notStrictEqual(result._links, undefined);

      // With expand=all and a linked item, relations should be defined
      assert.notStrictEqual(result.relations, undefined);

      if (result.fields) {
        // Verify common fields that should be present with expand=all
        assert.notStrictEqual(result.fields['System.Title'], undefined);
        assert.notStrictEqual(result.fields['System.State'], undefined);
        assert.notStrictEqual(result.fields['System.CreatedDate'], undefined);
        assert.notStrictEqual(result.fields['System.ChangedDate'], undefined);
      }
    });

    void test('should retrieve work item with expanded relations', async () => {
      // Act - get work item with relations expansion
      const result = await getWorkItem(connection, testWorkItemId, 'relations');

      // Assert
      assert.notStrictEqual(result, undefined);
      assert.strictEqual(result.id, testWorkItemId);

      // When using expand=relations on a work item with links, relations should be defined
      assert.notStrictEqual(result.relations, undefined);

      // Verify we can access the related work item
      if (result.relations && result.relations.length > 0) {
        const relation = result.relations[0];
        assert.ok(relation);
        assert.strictEqual(relation.rel, 'System.LinkTypes.Related');
        assert.ok(relation.url?.includes(linkedWorkItemId.toString()));
      }

      // Verify fields exist
      assert.notStrictEqual(result.fields, undefined);
      if (result.fields) {
        assert.notStrictEqual(result.fields['System.Title'], undefined);
      }
    });

    void test('should retrieve work item with minimal fields when using expand=none', async () => {
      // Act - get work item with no expansion
      const result = await getWorkItem(connection, testWorkItemId, 'none');

      // Assert
      assert.notStrictEqual(result, undefined);
      assert.strictEqual(result.id, testWorkItemId);
      assert.notStrictEqual(result.fields, undefined);

      // With expand=none, we should still get _links but no relations
      // The Azure DevOps API still returns _links even with expand=none
      assert.strictEqual(result.relations, undefined);
    });

    void test('should throw AzureDevOpsResourceNotFoundError for non-existent work item', async () => {
      // Use a very large ID that's unlikely to exist
      const nonExistentId = 999999999;

      // Assert that it throws the correct error
      await assert.rejects(
        () => getWorkItem(connection, nonExistentId),
        AzureDevOpsResourceNotFoundError,
      );
    });

    void test('should project form-visible fields by default and support includeHiddenFields and explicit fields allowlist', async () => {
      const defaultResult = await getWorkItem(connection, testWorkItemId);

      assert.notStrictEqual(defaultResult, undefined);
      assert.notStrictEqual(defaultResult.fields, undefined);

      const defaultFieldKeys = Object.keys(defaultResult.fields ?? {});
      const defaultFieldKeySet = new Set(defaultFieldKeys);

      assert.strictEqual(
        defaultResult.hiddenFieldCount,
        defaultResult.hiddenFieldNames.length,
      );
      assert.ok(defaultResult.hiddenFieldCount >= 0);

      for (const hiddenName of defaultResult.hiddenFieldNames) {
        assert.strictEqual(
          defaultFieldKeySet.has(hiddenName),
          false,
          `Hidden field '${hiddenName}' must not appear in projected fields`,
        );
      }

      for (const visibleKey of defaultFieldKeys) {
        const lower = visibleKey.toLowerCase();
        assert.strictEqual(
          lower.startsWith('wef_'),
          false,
          `Internal WEF field '${visibleKey}' must not appear in default projected fields`,
        );
        assert.notStrictEqual(
          lower,
          'system.watermark',
          'System.Watermark must not appear in default projected fields',
        );
      }

      const fullResult = await getWorkItem(connection, testWorkItemId, 'all', {
        includeHiddenFields: true,
      });
      assert.strictEqual(fullResult.hiddenFieldCount, 0);
      assert.deepStrictEqual(fullResult.hiddenFieldNames, []);

      const fullFieldKeySet = new Set(Object.keys(fullResult.fields ?? {}));
      for (const hiddenName of defaultResult.hiddenFieldNames) {
        assert.strictEqual(
          fullFieldKeySet.has(hiddenName),
          true,
          `Previously hidden field '${hiddenName}' must appear when includeHiddenFields is true`,
        );
      }

      const allowlisted = await getWorkItem(connection, testWorkItemId, 'all', {
        fields: ['System.Title', 'System.State'],
      });
      assert.deepStrictEqual(Object.keys(allowlisted.fields ?? {}).sort(), [
        'System.State',
        'System.Title',
      ]);
    });
  },
);
