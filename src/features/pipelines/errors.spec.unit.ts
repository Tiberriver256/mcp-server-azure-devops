import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../shared/errors/index.ts';
import { HttpError } from '../../shared/http/http-client.ts';
import {
  PIPELINES_LOCATION_ID,
  PIPELINES_UNSUPPORTED_ERROR_MESSAGE,
} from './api-version.ts';
import { mapPipelineError } from './errors.ts';

const baseOptions = {
  notFoundPrefix: 'Pipeline or project not found',
  fallbackPrefix: 'Failed to load pipeline',
};

void describe('mapPipelineError unit tests', () => {
  void it('rethrows AzureDevOpsError instances unchanged before other checks', () => {
    const baseError = new AzureDevOpsError('already typed');
    const notFoundError = new AzureDevOpsResourceNotFoundError(
      'missing resource',
    );
    const validationError = new AzureDevOpsValidationError('invalid input');

    assert.throws(
      () =>
        mapPipelineError(baseError, {
          ...baseOptions,
          httpErrorContext: 'downloading artifact',
          checkUnsupportedLocation: true,
        }),
      (err: unknown) => err === baseError,
    );

    assert.throws(
      () => mapPipelineError(notFoundError, baseOptions),
      (err: unknown) => err === notFoundError,
    );

    assert.throws(
      () => mapPipelineError(validationError, baseOptions),
      (err: unknown) => err === validationError,
    );
  });

  void it('maps HttpError via mapHttpErrorToAzureDevOpsError when httpErrorContext is set', () => {
    const forbiddenError = new HttpError({
      message: 'HTTP 403 Forbidden',
      status: 403,
      statusText: 'Forbidden',
      url: 'https://dev.azure.com/org/proj/_apis/pipelines',
      responseData: { message: 'Access denied to artifact' },
    });

    assert.throws(
      () =>
        mapPipelineError(forbiddenError, {
          ...baseOptions,
          httpErrorContext: 'downloading pipeline artifact',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsPermissionError);
        assert.equal(
          err.message,
          'Permission denied while downloading pipeline artifact: Access denied to artifact',
        );
        return true;
      },
    );

    const notFoundHttpError = new HttpError({
      message: 'HTTP 404 Not Found',
      status: 404,
      statusText: 'Not Found',
      url: 'https://dev.azure.com/org/proj/_apis/pipelines',
    });

    assert.throws(
      () =>
        mapPipelineError(notFoundHttpError, {
          ...baseOptions,
          httpErrorContext: 'downloading pipeline artifact',
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsResourceNotFoundError);
        assert.equal(
          err.message,
          'Resource not found while downloading pipeline artifact: HTTP 404 Not Found',
        );
        return true;
      },
    );
  });

  void it('skips HttpError mapping when httpErrorContext is omitted', () => {
    const httpError = new HttpError({
      message: 'HTTP 403 Forbidden',
      status: 403,
      statusText: 'Forbidden',
      url: 'https://dev.azure.com/org/proj/_apis/pipelines',
    });

    assert.throws(
      () => mapPipelineError(httpError, baseOptions),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.ok(!(err instanceof AzureDevOpsPermissionError));
        assert.equal(
          err.message,
          'Failed to load pipeline: HTTP 403 Forbidden',
        );
        return true;
      },
    );
  });

  void it('throws AzureDevOpsValidationError for unsupported pipelines location when enabled', () => {
    const locationError = new Error(
      `Failed to find api location for area: pipelines id: ${PIPELINES_LOCATION_ID}`,
    );

    assert.throws(
      () =>
        mapPipelineError(locationError, {
          ...baseOptions,
          checkUnsupportedLocation: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsValidationError);
        assert.equal(err.message, PIPELINES_UNSUPPORTED_ERROR_MESSAGE);
        return true;
      },
    );

    assert.throws(
      () => mapPipelineError(locationError, baseOptions),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.ok(!(err instanceof AzureDevOpsValidationError));
        assert.equal(
          err.message,
          `Failed to load pipeline: ${locationError.message}`,
        );
        return true;
      },
    );
  });

  void it('performs case-insensitive auth and not-found matching by default', () => {
    for (const msg of [
      'AUTHENTICATION failed',
      'User is unauthorized',
      'HTTP 401 from server',
    ]) {
      assert.throws(
        () => mapPipelineError(new Error(msg), baseOptions),
        (err: unknown) => {
          assert.ok(err instanceof AzureDevOpsAuthenticationError);
          assert.equal(err.message, `Failed to authenticate: ${msg}`);
          return true;
        },
      );
    }

    for (const msg of [
      'Resource NOT FOUND',
      'Project Does Not Exist',
      'HTTP 404 returned',
    ]) {
      assert.throws(
        () => mapPipelineError(new Error(msg), baseOptions),
        (err: unknown) => {
          assert.ok(err instanceof AzureDevOpsResourceNotFoundError);
          assert.equal(err.message, `Pipeline or project not found: ${msg}`);
          return true;
        },
      );
    }
  });

  void it('preserves case-sensitive matching when caseSensitiveMatching is true', () => {
    const caseSensitiveOptions = {
      ...baseOptions,
      caseSensitiveMatching: true,
    };

    for (const msg of [
      'Authentication failed',
      'Unauthorized access',
      'Status 401',
    ]) {
      assert.throws(
        () => mapPipelineError(new Error(msg), caseSensitiveOptions),
        (err: unknown) => {
          assert.ok(err instanceof AzureDevOpsAuthenticationError);
          assert.equal(err.message, `Failed to authenticate: ${msg}`);
          return true;
        },
      );
    }

    for (const msg of ['authentication failed', 'unauthorized access']) {
      assert.throws(
        () => mapPipelineError(new Error(msg), caseSensitiveOptions),
        (err: unknown) => {
          assert.ok(err instanceof AzureDevOpsError);
          assert.ok(!(err instanceof AzureDevOpsAuthenticationError));
          assert.equal(err.message, `Failed to load pipeline: ${msg}`);
          return true;
        },
      );
    }

    for (const msg of [
      'Pipeline not found',
      'Project does not exist',
      'HTTP 404',
    ]) {
      assert.throws(
        () => mapPipelineError(new Error(msg), caseSensitiveOptions),
        (err: unknown) => {
          assert.ok(err instanceof AzureDevOpsResourceNotFoundError);
          assert.equal(err.message, `Pipeline or project not found: ${msg}`);
          return true;
        },
      );
    }

    assert.throws(
      () =>
        mapPipelineError(new Error('Pipeline NOT FOUND'), caseSensitiveOptions),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.ok(!(err instanceof AzureDevOpsResourceNotFoundError));
        assert.equal(
          err.message,
          'Failed to load pipeline: Pipeline NOT FOUND',
        );
        return true;
      },
    );
  });

  void it('prioritizes authentication match over not-found match when both appear', () => {
    assert.throws(
      () =>
        mapPipelineError(
          new Error('Unauthorized: resource not found'),
          baseOptions,
        ),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsAuthenticationError);
        assert.equal(
          err.message,
          'Failed to authenticate: Unauthorized: resource not found',
        );
        return true;
      },
    );
  });

  void it('wraps fallback Error and non-Error values with fallbackPrefix', () => {
    assert.throws(
      () => mapPipelineError(new Error('socket hang up'), baseOptions),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.equal(err.message, 'Failed to load pipeline: socket hang up');
        return true;
      },
    );

    assert.throws(
      () => mapPipelineError('raw string failure', baseOptions),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.equal(
          err.message,
          'Failed to load pipeline: raw string failure',
        );
        return true;
      },
    );

    assert.throws(
      () => mapPipelineError(500, baseOptions),
      (err: unknown) => {
        assert.ok(err instanceof AzureDevOpsError);
        assert.equal(err.message, 'Failed to load pipeline: 500');
        return true;
      },
    );
  });
});
