import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureDevOpsValidationError } from '../../shared/errors/azure-devops-errors.ts';
import {
  COMMENTS_API_VERSION_V3,
  COMMENTS_API_VERSION_V4,
  MIN_COMMENT_CRUD_RESOURCE_VERSION,
  MIN_COMMENT_FORMAT_RESOURCE_VERSION,
  planCommentUpdate,
  validateCommentUpdateInput,
} from './comment-update-core.ts';

void describe('comment-update-core validateCommentUpdateInput', () => {
  void it('trims text and passes the format through', () => {
    assert.deepEqual(
      validateCommentUpdateInput({
        workItemId: 1,
        commentId: 2,
        text: '  hello \n',
        format: 'markdown',
      }),
      { workItemId: 1, commentId: 2, text: 'hello', format: 'markdown' },
    );
    assert.deepEqual(
      validateCommentUpdateInput({
        workItemId: 1,
        commentId: 2,
        text: 'x',
        format: 'html',
      }),
      { workItemId: 1, commentId: 2, text: 'x', format: 'html' },
    );
  });

  void it('omits format when it is undefined', () => {
    const result = validateCommentUpdateInput({
      workItemId: 5,
      commentId: 6,
      text: 'body',
    });
    assert.deepEqual(result, { workItemId: 5, commentId: 6, text: 'body' });
    assert.equal('format' in result, false);
  });

  void it('rejects non-positive and non-integer work item ids', () => {
    for (const workItemId of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
    ]) {
      assert.throws(
        () =>
          validateCommentUpdateInput({ workItemId, commentId: 1, text: 't' }),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message === 'workItemId must be a positive integer',
      );
    }
  });

  void it('rejects non-positive and non-integer comment ids', () => {
    for (const commentId of [0, -3, 2.25, Number.NaN]) {
      assert.throws(
        () =>
          validateCommentUpdateInput({ workItemId: 1, commentId, text: 't' }),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message === 'commentId must be a positive integer',
      );
    }
  });

  void it('rejects empty and whitespace-only text', () => {
    for (const text of ['', '   ', '\t\n ']) {
      assert.throws(
        () => validateCommentUpdateInput({ workItemId: 1, commentId: 1, text }),
        (error: unknown) =>
          error instanceof AzureDevOpsValidationError &&
          error.message === 'Comment text must not be empty',
      );
    }
  });
});

void describe('comment-update-core planCommentUpdate', () => {
  void it('exports the version constants', () => {
    assert.equal(COMMENTS_API_VERSION_V4, '7.1-preview.4');
    assert.equal(COMMENTS_API_VERSION_V3, '7.0-preview.3');
    assert.equal(MIN_COMMENT_CRUD_RESOURCE_VERSION, 3);
    assert.equal(MIN_COMMENT_FORMAT_RESOURCE_VERSION, 4);
  });

  void it('rejects an undefined location', () => {
    assert.throws(
      () => planCommentUpdate(undefined, undefined),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.includes('requires Azure DevOps Server 2020 or later'),
    );
  });

  void it('rejects a location without resourceVersion or below 3', () => {
    for (const location of [
      {},
      { resourceVersion: 0 },
      { resourceVersion: 1 },
      { resourceVersion: 2 },
      { resourceVersion: 2.9 },
    ]) {
      assert.throws(
        () => planCommentUpdate(location, 'html'),
        AzureDevOpsValidationError,
      );
    }
  });

  void it('rejects non-finite and non-numeric resourceVersion', () => {
    for (const resourceVersion of [Number.NaN, Number.POSITIVE_INFINITY, 'x']) {
      assert.throws(
        () => planCommentUpdate({ resourceVersion }, undefined),
        /requires Azure DevOps Server 2020 or later/,
      );
    }
  });

  void it('uses 7.0-preview.3 for resourceVersion 3 with html or no format', () => {
    assert.deepEqual(planCommentUpdate({ resourceVersion: 3 }, undefined), {
      apiVersion: '7.0-preview.3',
    });
    assert.deepEqual(planCommentUpdate({ resourceVersion: 3 }, 'html'), {
      apiVersion: '7.0-preview.3',
    });
    assert.deepEqual(planCommentUpdate({ resourceVersion: '3' }, undefined), {
      apiVersion: '7.0-preview.3',
    });
  });

  void it('rejects markdown for resourceVersion 3', () => {
    assert.throws(
      () => planCommentUpdate({ resourceVersion: 3 }, 'markdown'),
      (error: unknown) =>
        error instanceof AzureDevOpsValidationError &&
        error.message.includes("format 'markdown' requires"),
    );
  });

  void it('uses 7.1-preview.4 and forwards format for resourceVersion >= 4', () => {
    assert.deepEqual(planCommentUpdate({ resourceVersion: 4 }, undefined), {
      apiVersion: '7.1-preview.4',
    });
    assert.deepEqual(planCommentUpdate({ resourceVersion: 4 }, 'markdown'), {
      apiVersion: '7.1-preview.4',
      queryParams: { format: 'markdown' },
    });
    assert.deepEqual(planCommentUpdate({ resourceVersion: '5' }, 'html'), {
      apiVersion: '7.1-preview.4',
      queryParams: { format: 'html' },
    });
  });
});
