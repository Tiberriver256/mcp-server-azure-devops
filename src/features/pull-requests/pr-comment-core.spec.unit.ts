import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  normalizeUpdatedPrComment,
  validatePrCommentEditInput,
} from './pr-comment-core.ts';

void describe('pr-comment-core unit tests', () => {
  void describe('validatePrCommentEditInput', () => {
    void it('accepts valid positive integers and non-empty content', () => {
      assert.deepStrictEqual(
        validatePrCommentEditInput({
          pullRequestId: 10,
          threadId: 2,
          commentId: 1,
          content: 'Updated comment',
        }),
        {
          pullRequestId: 10,
          threadId: 2,
          commentId: 1,
          content: 'Updated comment',
        },
      );
    });

    void it('rejects non-positive or non-integer IDs and blank content', () => {
      assert.throws(
        () =>
          validatePrCommentEditInput({
            pullRequestId: 0,
            threadId: 1,
            commentId: 1,
            content: 'ok',
          }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          validatePrCommentEditInput({
            pullRequestId: 1,
            threadId: -2,
            commentId: 1,
            content: 'ok',
          }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          validatePrCommentEditInput({
            pullRequestId: 1,
            threadId: 1,
            commentId: 1.5,
            content: 'ok',
          }),
        AzureDevOpsValidationError,
      );
      assert.throws(
        () =>
          validatePrCommentEditInput({
            pullRequestId: 1,
            threadId: 1,
            commentId: 1,
            content: '   \n\t  ',
          }),
        AzureDevOpsValidationError,
      );
    });
  });

  void describe('normalizeUpdatedPrComment', () => {
    void it('normalizes all comment fields including numeric commentType, author, and Date/string timestamps', () => {
      const result = normalizeUpdatedPrComment(
        {
          id: 5,
          content: 'Edited body',
          commentType: 1,
          author: {
            id: 'u1',
            displayName: 'Bob',
            uniqueName: 'bob@example.com',
          },
          publishedDate: new Date('2026-01-01T00:00:00Z'),
          lastUpdatedDate: '2026-01-02T00:00:00Z' as unknown as Date,
          lastContentUpdatedDate: new Date('2026-01-03T00:00:00Z'),
          isDeleted: true,
        },
        {
          projectId: 'MyProj',
          repositoryId: 'MyRepo',
          pullRequestId: 42,
          threadId: 3,
          commentId: 5,
          fallbackContent: 'Fallback',
        },
      );

      assert.deepStrictEqual(result, {
        projectId: 'MyProj',
        repositoryId: 'MyRepo',
        pullRequestId: 42,
        threadId: 3,
        commentId: 5,
        content: 'Edited body',
        commentType: 'text',
        author: {
          id: 'u1',
          displayName: 'Bob',
          uniqueName: 'bob@example.com',
        },
        publishedDate: '2026-01-01T00:00:00.000Z',
        lastUpdatedDate: '2026-01-02T00:00:00Z',
        lastContentUpdatedDate: '2026-01-03T00:00:00.000Z',
        isDeleted: true,
      });
    });

    void it('falls back cleanly when optional fields are omitted, empty, or invalid', () => {
      const result = normalizeUpdatedPrComment(
        {
          id: 0,
          commentType: 'text' as unknown as number,
          author: {},
          publishedDate: new Date('invalid'),
          lastUpdatedDate: '   ' as unknown as Date,
        },
        {
          projectId: 'MyProj',
          repositoryId: 'MyRepo',
          pullRequestId: 42,
          threadId: 3,
          commentId: 9,
          fallbackContent: 'Fallback content',
        },
      );

      assert.deepStrictEqual(result, {
        projectId: 'MyProj',
        repositoryId: 'MyRepo',
        pullRequestId: 42,
        threadId: 3,
        commentId: 9,
        content: 'Fallback content',
        commentType: 'text',
        isDeleted: false,
      });

      const emptyStrType = normalizeUpdatedPrComment(
        { commentType: '   ' as unknown as number },
        {
          projectId: 'P',
          repositoryId: 'R',
          pullRequestId: 1,
          threadId: 2,
          commentId: 3,
          fallbackContent: 'x',
        },
      );
      assert.strictEqual(emptyStrType.commentType, undefined);

      const noType = normalizeUpdatedPrComment(
        {},
        {
          projectId: 'P',
          repositoryId: 'R',
          pullRequestId: 1,
          threadId: 2,
          commentId: 3,
          fallbackContent: 'x',
        },
      );
      assert.strictEqual(noType.commentType, undefined);

      const nullDates = normalizeUpdatedPrComment(
        {
          publishedDate: null as unknown as Date,
          lastUpdatedDate: null as unknown as Date,
          lastContentUpdatedDate: null as unknown as Date,
        },
        {
          projectId: 'P',
          repositoryId: 'R',
          pullRequestId: 1,
          threadId: 2,
          commentId: 3,
          fallbackContent: 'x',
        },
      );
      assert.strictEqual(nullDates.publishedDate, undefined);
      assert.strictEqual(nullDates.lastUpdatedDate, undefined);
      assert.strictEqual(nullDates.lastContentUpdatedDate, undefined);
    });
  });
});
