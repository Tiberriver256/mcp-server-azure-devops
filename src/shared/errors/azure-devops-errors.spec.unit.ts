import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractErrorStatusCode,
  isNotFoundError,
} from './azure-devops-errors.ts';
import * as errorsBarrel from './index.ts';

void describe('extractErrorStatusCode', () => {
  void it('returns numeric error.statusCode directly', () => {
    assert.strictEqual(extractErrorStatusCode({ statusCode: 404 }), 404);
    assert.strictEqual(extractErrorStatusCode({ statusCode: 401 }), 401);
    assert.strictEqual(extractErrorStatusCode({ statusCode: 0 }), 0);
  });

  void it('returns numeric error.response.status when statusCode is absent', () => {
    assert.strictEqual(
      extractErrorStatusCode({ response: { status: 403 } }),
      403,
    );
    assert.strictEqual(
      extractErrorStatusCode({ response: { status: 404 } }),
      404,
    );
  });

  void it('prefers numeric error.statusCode over error.response.status', () => {
    assert.strictEqual(
      extractErrorStatusCode({ statusCode: 409, response: { status: 404 } }),
      409,
    );
  });

  void it('falls back to error.response.status when statusCode is non-numeric', () => {
    assert.strictEqual(
      extractErrorStatusCode({
        statusCode: '404',
        response: { status: 500 },
      }),
      500,
    );
    assert.strictEqual(
      extractErrorStatusCode({
        statusCode: undefined,
        response: { status: 400 },
      }),
      400,
    );
  });

  void it('extracts status code attached to Error instances', () => {
    const errWithStatusCode = Object.assign(new Error('not found'), {
      statusCode: 404,
    });
    assert.strictEqual(extractErrorStatusCode(errWithStatusCode), 404);

    const errWithResponseStatus = Object.assign(new Error('forbidden'), {
      response: { status: 403 },
    });
    assert.strictEqual(extractErrorStatusCode(errWithResponseStatus), 403);
  });

  void it('returns undefined for non-numeric status values and invalid response shapes', () => {
    assert.strictEqual(
      extractErrorStatusCode({ statusCode: '404' }),
      undefined,
    );
    assert.strictEqual(extractErrorStatusCode({ statusCode: null }), undefined);
    assert.strictEqual(extractErrorStatusCode({ statusCode: true }), undefined);
    assert.strictEqual(
      extractErrorStatusCode({ response: { status: '404' } }),
      undefined,
    );
    assert.strictEqual(
      extractErrorStatusCode({ response: { status: null } }),
      undefined,
    );
    assert.strictEqual(extractErrorStatusCode({ response: null }), undefined);
    assert.strictEqual(extractErrorStatusCode({ response: '404' }), undefined);
    assert.strictEqual(extractErrorStatusCode({ response: 404 }), undefined);
    assert.strictEqual(extractErrorStatusCode({}), undefined);
    assert.strictEqual(extractErrorStatusCode(new Error('boom')), undefined);
  });

  void it('returns undefined for null, undefined, and primitive values', () => {
    assert.strictEqual(extractErrorStatusCode(null), undefined);
    assert.strictEqual(extractErrorStatusCode(undefined), undefined);
    assert.strictEqual(extractErrorStatusCode(404), undefined);
    assert.strictEqual(extractErrorStatusCode('404'), undefined);
    assert.strictEqual(extractErrorStatusCode(true), undefined);
    assert.strictEqual(extractErrorStatusCode(false), undefined);
  });
});

void describe('isNotFoundError', () => {
  void it('returns true when error.statusCode === 404', () => {
    assert.strictEqual(isNotFoundError({ statusCode: 404 }), true);
    assert.strictEqual(
      isNotFoundError(Object.assign(new Error('missing'), { statusCode: 404 })),
      true,
    );
  });

  void it('returns true when error.response.status === 404', () => {
    assert.strictEqual(isNotFoundError({ response: { status: 404 } }), true);
    assert.strictEqual(
      isNotFoundError(
        Object.assign(new Error('missing'), { response: { status: 404 } }),
      ),
      true,
    );
    assert.strictEqual(
      isNotFoundError({ statusCode: 500, response: { status: 404 } }),
      true,
    );
  });

  void it('returns false for other status codes and non-numeric values', () => {
    assert.strictEqual(isNotFoundError({ statusCode: 400 }), false);
    assert.strictEqual(isNotFoundError({ statusCode: 403 }), false);
    assert.strictEqual(isNotFoundError({ statusCode: 500 }), false);
    assert.strictEqual(isNotFoundError({ statusCode: '404' }), false);
    assert.strictEqual(isNotFoundError({ response: { status: 500 } }), false);
    assert.strictEqual(isNotFoundError({ response: { status: '404' } }), false);
    assert.strictEqual(isNotFoundError({ response: null }), false);
    assert.strictEqual(isNotFoundError({ response: 404 }), false);
    assert.strictEqual(isNotFoundError({}), false);
    assert.strictEqual(isNotFoundError(new Error('404')), false);
  });

  void it('returns false for null, undefined, and primitive values', () => {
    assert.strictEqual(isNotFoundError(null), false);
    assert.strictEqual(isNotFoundError(undefined), false);
    assert.strictEqual(isNotFoundError(404), false);
    assert.strictEqual(isNotFoundError('404'), false);
    assert.strictEqual(isNotFoundError(true), false);
    assert.strictEqual(isNotFoundError(false), false);
  });
});

void describe('shared errors barrel re-exports', () => {
  void it('re-exports extractErrorStatusCode and isNotFoundError from index.ts', () => {
    assert.strictEqual(
      errorsBarrel.extractErrorStatusCode,
      extractErrorStatusCode,
    );
    assert.strictEqual(errorsBarrel.isNotFoundError, isNotFoundError);
  });
});
