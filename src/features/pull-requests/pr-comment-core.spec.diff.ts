import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { toOutputJsonSchema } from '../../shared/utils/to-json-schema.ts';
import { UpdatePullRequestCommentOutputSchema } from './schemas.ts';
import { normalizeUpdatedPrComment } from './pr-comment-core.ts';

void describe('pr-comment-core differential & AJV outputSchema tests', () => {
  void it('validates normalizeUpdatedPrComment output against AJV compiled UpdatePullRequestCommentOutputSchema', () => {
    const validator = new AjvJsonSchemaValidator().getValidator(
      toOutputJsonSchema(UpdatePullRequestCommentOutputSchema),
    );

    const sample = normalizeUpdatedPrComment(
      {
        id: 2,
        content: 'Updated review note',
        commentType: 1,
        author: {
          id: 'u1',
          displayName: 'Alice',
          uniqueName: 'alice@corp.com',
        },
        publishedDate: new Date('2026-04-01T12:00:00Z'),
        lastUpdatedDate: new Date('2026-04-01T12:05:00Z'),
        lastContentUpdatedDate: new Date('2026-04-01T12:05:00Z'),
        isDeleted: false,
      },
      {
        projectId: 'Proj',
        repositoryId: 'Repo',
        pullRequestId: 77,
        threadId: 12,
        commentId: 2,
        fallbackContent: 'Updated review note',
      },
    );

    const validation = validator(sample);
    assert.strictEqual(
      validation.valid,
      true,
      validation.valid ? undefined : validation.errorMessage,
    );
  });
});
