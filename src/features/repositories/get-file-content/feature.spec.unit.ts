import assert from 'node:assert/strict';
import { beforeEach, describe, it, mock } from 'node:test';
import type { Mock } from 'node:test';
import type { WebApi } from 'azure-devops-node-api';
import type { IGitApi } from 'azure-devops-node-api/GitApi.js';
import {
  GitObjectType,
  GitVersionType,
  VersionControlRecursionType,
} from 'azure-devops-node-api/interfaces/GitInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsError,
  AzureDevOpsPermissionError,
  AzureDevOpsResourceNotFoundError,
  AzureDevOpsValidationError,
} from '../../../shared/errors/index.ts';
import { getFileContent } from './feature.ts';
import { Readable } from 'stream';

interface MockHttpStream extends Readable {
  statusCode?: number;
  statusMessage?: string;
  headers?: Record<string, string | string[] | undefined>;
}

void describe('getFileContent', () => {
  let mockConnection: WebApi;
  let mockGitApi: IGitApi;
  let mockGetGitApi: Mock<() => Promise<IGitApi>>;
  let mockGetItemContent: Mock<(...args: unknown[]) => Promise<Readable>>;
  let mockGetItems: Mock<(...args: unknown[]) => Promise<unknown[]>>;
  const mockRepositoryId = 'test-repo';
  const mockProjectId = 'test-project';
  const mockFilePath = '/path/to/file.txt';
  const mockFileContent = 'Test file content';
  const mockItem = {
    objectId: '123456',
    path: mockFilePath,
    url: 'https://dev.azure.com/org/project/_apis/git/repositories/repo/items/path/to/file.txt',
    gitObjectType: 'blob',
  };

  // Helper function to create a readable stream from a string or buffer
  function createReadableStream(content: string | Buffer): Readable {
    const stream = new Readable({
      read() {},
    });
    if (content.length > 0) {
      stream.push(content);
    }
    stream.push(null); // Signals the end of the stream
    return stream;
  }

  function createHttpStream(
    content: string | Buffer,
    options: {
      statusCode?: number;
      statusMessage?: string;
      headers?: Record<string, string | string[] | undefined>;
    },
  ): MockHttpStream {
    const stream = createReadableStream(content) as MockHttpStream;
    stream.statusCode = options.statusCode;
    stream.statusMessage = options.statusMessage;
    stream.headers = options.headers;
    return stream;
  }

  beforeEach(() => {
    mockGetItemContent = mock.fn((..._args: unknown[]) =>
      Promise.resolve(createReadableStream(mockFileContent)),
    );
    mockGetItems = mock.fn((..._args: unknown[]) =>
      Promise.resolve([mockItem]),
    );
    mockGitApi = {
      getItemContent: mockGetItemContent,
      getItems: mockGetItems,
    } as unknown as IGitApi;

    mockGetGitApi = mock.fn(() => Promise.resolve(mockGitApi));
    mockConnection = {
      getGitApi: mockGetGitApi,
    } as unknown as WebApi;
  });

  void it('should get file content for a file in the default branch in a single API call', async () => {
    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      mockFilePath,
    );

    assert.strictEqual(mockGetGitApi.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.deepStrictEqual(mockGetItemContent.mock.calls[0]?.arguments, [
      mockRepositoryId,
      mockFilePath,
      mockProjectId,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      true,
    ]);

    assert.deepStrictEqual(result, {
      content: mockFileContent,
      isDirectory: false,
    });
  });

  void it('should get file content for a file in a specific branch in a single API call', async () => {
    const branchName = 'test-branch';
    const versionDescriptor = {
      versionType: GitVersionType.Branch,
      version: branchName,
      versionOptions: undefined,
    };

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      mockFilePath,
      {
        versionType: GitVersionType.Branch,
        version: branchName,
      },
    );

    assert.strictEqual(mockGetGitApi.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.deepStrictEqual(mockGetItemContent.mock.calls[0]?.arguments, [
      mockRepositoryId,
      mockFilePath,
      mockProjectId,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      versionDescriptor,
      true,
    ]);

    assert.deepStrictEqual(result, {
      content: mockFileContent,
      isDirectory: false,
    });
  });

  void it('should throw AzureDevOpsResourceNotFoundError without calling getItems if the file is not found', async () => {
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.reject(new Error('Item not found')),
    );

    await assert.rejects(
      () =>
        getFileContent(
          mockConnection,
          mockProjectId,
          mockRepositoryId,
          '/invalid/path',
        ),
      AzureDevOpsResourceNotFoundError,
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
  });

  void it('should handle HTTP 404 stream response without calling getItems and preserve upstream JSON error body', async () => {
    const responseStream = createHttpStream(
      JSON.stringify({
        message: "TF401174: The item '/missing/file.ts' could not be found.",
      }),
      {
        statusCode: 404,
        statusMessage: 'Not Found',
        headers: { 'content-type': 'application/json' },
      },
    );
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(responseStream),
    );

    const rejectedError = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/missing/file.ts',
    ).catch((error: unknown) => error);

    assert.ok(rejectedError instanceof AzureDevOpsResourceNotFoundError);
    assert.ok(
      rejectedError.message.includes(
        "TF401174: The item '/missing/file.ts' could not be found.",
      ),
    );
    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
    assert.strictEqual(responseStream.readableEnded, true);
  });

  void it('should fast-path root directory "/" directly to getItems without calling getItemContent', async () => {
    const mockRootItems = [
      { path: '/README.md', gitObjectType: 'blob', isFolder: false },
      { path: '/src', gitObjectType: 'tree', isFolder: true },
    ];
    mockGetItems.mock.mockImplementation(() => Promise.resolve(mockRootItems));

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/',
    );

    assert.strictEqual(mockGetGitApi.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.strictEqual(mockGetItemContent.mock.callCount(), 0);
    assert.deepStrictEqual(mockGetItems.mock.calls[0]?.arguments, [
      mockRepositoryId,
      mockProjectId,
      '/',
      VersionControlRecursionType.OneLevel,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    assert.deepStrictEqual(result, {
      content: JSON.stringify(mockRootItems, null, 2),
      isDirectory: true,
    });
  });

  void it('should handle a directory path with trailing slash in a single getItems call', async () => {
    const dirPath = '/path/to/dir/';
    const mockDirectoryItems = [
      {
        path: `${dirPath}file1.txt`,
        gitObjectType: 'blob',
        isFolder: false,
      },
    ];

    // Even with one item, it should be treated as a directory due to trailing slash
    mockGetItems.mock.mockImplementation(() =>
      Promise.resolve(mockDirectoryItems),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      dirPath,
    );

    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.strictEqual(mockGetItemContent.mock.callCount(), 0);
    assert.strictEqual(
      mockGetItems.mock.calls[0]?.arguments[2],
      '/path/to/dir',
    );
    assert.strictEqual(result.isDirectory, true);
    assert.strictEqual(
      result.content,
      JSON.stringify(mockDirectoryItems, null, 2),
    );
  });

  void it('preserves directory listing hint for backslash-terminated paths in a single getItems call', async () => {
    const mockDirectoryItems = [
      { path: '/src/index.ts', gitObjectType: 'blob', isFolder: false },
    ];
    mockGetItems.mock.mockImplementation(() =>
      Promise.resolve(mockDirectoryItems),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      'src\\',
    );

    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.strictEqual(mockGetItemContent.mock.callCount(), 0);
    assert.strictEqual(mockGetItems.mock.calls[0]?.arguments[2], '/src');
    assert.strictEqual(result.isDirectory, true);
  });

  void it('normalizes backslashes, duplicate slashes, and refs/heads/ branch version descriptors', async () => {
    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      'path\\to\\\\file.txt',
      {
        versionType: GitVersionType.Branch,
        version: '  refs/heads/test-branch  ',
      },
    );

    assert.strictEqual(mockGetItems.mock.callCount(), 0);
    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(
      mockGetItemContent.mock.calls[0]?.arguments[1],
      '/path/to/file.txt',
    );
    assert.deepStrictEqual(mockGetItemContent.mock.calls[0]?.arguments[8], {
      version: 'test-branch',
      versionType: GitVersionType.Branch,
      versionOptions: undefined,
    });
    assert.deepStrictEqual(result, {
      content: mockFileContent,
      isDirectory: false,
    });
  });

  void it('falls back to getItems when an ambiguous directory path returns HTTP 400', async () => {
    const dirPath = '/path/to/dir';
    const mockDirectoryItems = [
      { path: `${dirPath}/file1.txt`, gitObjectType: 'blob', isFolder: false },
      { path: `${dirPath}/subdir`, gitObjectType: 'tree', isFolder: true },
    ];
    const responseStream = createHttpStream('Bad Request', {
      statusCode: 400,
      statusMessage: 'Bad Request',
    });

    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(responseStream),
    );
    mockGetItems.mock.mockImplementation(() =>
      Promise.resolve(mockDirectoryItems),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      dirPath,
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(responseStream.readableEnded, true);
    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.deepStrictEqual(mockGetItems.mock.calls[0]?.arguments, [
      mockRepositoryId,
      mockProjectId,
      dirPath,
      VersionControlRecursionType.OneLevel,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    assert.deepStrictEqual(result, {
      content: JSON.stringify(mockDirectoryItems, null, 2),
      isDirectory: true,
    });
  });

  void it('falls back to getItems for a trailing-slashless single-file directory (e.g. offline mock /src)', async () => {
    const dirPath = '/src';
    const mockDirectoryItems = [
      { path: '/src/app.ts', gitObjectType: 'blob', isFolder: false },
    ];
    const responseStream = createHttpStream(
      JSON.stringify({
        message:
          "The requested item '/src' is a folder and cannot be downloaded.",
      }),
      {
        statusCode: 400,
        statusMessage: 'Bad Request',
        headers: { 'content-type': 'application/json' },
      },
    );

    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(responseStream),
    );
    mockGetItems.mock.mockImplementation(() =>
      Promise.resolve(mockDirectoryItems),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      dirPath,
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.deepStrictEqual(result, {
      content: JSON.stringify(mockDirectoryItems, null, 2),
      isDirectory: true,
    });
  });

  void it('falls back to getItems when an ambiguous directory path returns HTTP 406', async () => {
    const dirPath = '/path/to/dir';
    const mockDirectoryItems = [
      { path: dirPath, gitObjectType: GitObjectType.Tree, isFolder: true },
    ];
    const responseStream = createHttpStream('Not Acceptable', {
      statusCode: 406,
      statusMessage: 'Not Acceptable',
    });

    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(responseStream),
    );
    mockGetItems.mock.mockImplementation(() =>
      Promise.resolve(mockDirectoryItems),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      dirPath,
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(responseStream.readableEnded, true);
    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.deepStrictEqual(result, {
      content: JSON.stringify(mockDirectoryItems, null, 2),
      isDirectory: true,
    });
  });

  void it('falls back to getItems when HTTP 200 application/json returns a folder GitItem', async () => {
    const dirPath = '/path/to/dir';
    const mockDirectoryItems = [
      { path: `${dirPath}/file1.txt`, gitObjectType: 'blob', isFolder: false },
      { path: `${dirPath}/file2.md`, gitObjectType: 'blob', isFolder: false },
    ];

    for (const folderMetadata of [
      { path: dirPath, isFolder: true },
      { path: dirPath, gitObjectType: 'tree' },
      { path: dirPath, gitObjectType: GitObjectType.Tree },
    ]) {
      mockGetItemContent.mock.resetCalls();
      mockGetItems.mock.resetCalls();
      mockGetItemContent.mock.mockImplementation(() =>
        Promise.resolve(
          createHttpStream(JSON.stringify(folderMetadata), {
            statusCode: 200,
            headers: {
              'content-type':
                'application/json; charset=utf-8; api-version=7.2-preview.1',
            },
          }),
        ),
      );
      mockGetItems.mock.mockImplementation(() =>
        Promise.resolve(mockDirectoryItems),
      );

      const result = await getFileContent(
        mockConnection,
        mockProjectId,
        mockRepositoryId,
        dirPath,
      );

      assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
      assert.strictEqual(mockGetItems.mock.callCount(), 1);
      assert.deepStrictEqual(result, {
        content: JSON.stringify(mockDirectoryItems, null, 2),
        isDirectory: true,
      });
    }
  });

  void it('falls back to getItems when getItemContent rejects with a folder-related error', async () => {
    const dirPath = '/path/to/dir';
    const mockDirectoryItems = [
      { path: `${dirPath}/file1.txt`, gitObjectType: 'blob', isFolder: false },
      { path: `${dirPath}/file2.txt`, gitObjectType: 'blob', isFolder: false },
    ];

    mockGetItemContent.mock.mockImplementation(() =>
      Promise.reject(
        new Error('The requested item is a folder and cannot be downloaded'),
      ),
    );
    mockGetItems.mock.mockImplementation(() =>
      Promise.resolve(mockDirectoryItems),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      dirPath,
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.deepStrictEqual(result, {
      content: JSON.stringify(mockDirectoryItems, null, 2),
      isDirectory: true,
    });
  });

  void it('throws AzureDevOpsValidationError (not 404) for HTTP 400 invalid-branch errors without calling getItems', async () => {
    const upstreamBody = {
      message:
        'TF401175: The version descriptor <Branch: nonexistent-branch > could not be resolved to a version in the repository test-repo.',
    };
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(
        createHttpStream(JSON.stringify(upstreamBody), {
          statusCode: 400,
          statusMessage: 'Bad Request',
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    const rejectedError = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/src/app.ts',
      {
        versionType: GitVersionType.Branch,
        version: 'nonexistent-branch',
      },
    ).catch((error: unknown) => error);

    assert.ok(rejectedError instanceof AzureDevOpsValidationError);
    assert.ok(!(rejectedError instanceof AzureDevOpsResourceNotFoundError));
    assert.ok(rejectedError.message.includes('TF401175'));
    assert.deepStrictEqual(rejectedError.response, upstreamBody);
    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
  });

  void it('throws AzureDevOpsValidationError (not 404) when HTTP 400 directory fallback returns no directory items', async () => {
    const upstreamBody = {
      message: 'Invalid argument value.',
    };
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(
        createHttpStream(JSON.stringify(upstreamBody), {
          statusCode: 400,
          statusMessage: 'Bad Request',
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    mockGetItems.mock.mockImplementation(() => Promise.resolve([]));

    const rejectedError = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/ambiguous/path',
    ).catch((error: unknown) => error);

    assert.ok(rejectedError instanceof AzureDevOpsValidationError);
    assert.ok(!(rejectedError instanceof AzureDevOpsResourceNotFoundError));
    assert.ok(rejectedError.message.includes('Invalid argument value.'));
    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 1);
  });

  void it('returns raw JSON file content unchanged when served as application/octet-stream', async () => {
    const rawJson = JSON.stringify({ isFolder: true, gitObjectType: 'tree' });
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(
        createHttpStream(rawJson, {
          statusCode: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
      ),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/config/sample.json',
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
    assert.deepStrictEqual(result, {
      content: rawJson,
      isDirectory: false,
    });
  });

  void it('does not misclassify real .json files containing isFolder or gitObjectType as folders when served as application/json', async () => {
    for (const payload of [
      { isFolder: true },
      { gitObjectType: 'tree' },
      { isFolder: true, gitObjectType: 'tree' },
    ]) {
      mockGetItemContent.mock.resetCalls();
      mockGetItems.mock.resetCalls();
      const rawJson = JSON.stringify(payload);
      mockGetItemContent.mock.mockImplementation(() =>
        Promise.resolve(
          createHttpStream(rawJson, {
            statusCode: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' },
          }),
        ),
      );

      const result = await getFileContent(
        mockConnection,
        mockProjectId,
        mockRepositoryId,
        '/fixtures/sample.json',
      );

      assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
      assert.strictEqual(mockGetItems.mock.callCount(), 0);
      assert.deepStrictEqual(result, {
        content: rawJson,
        isDirectory: false,
      });
    }
  });

  void it('preserves real .json file content instead of throwing 404 when JSON matches folder metadata path but getItems returns a blob', async () => {
    const filePath = '/fixtures/folder-fixture.json';
    const rawJson = JSON.stringify({
      path: filePath,
      isFolder: true,
      gitObjectType: 'tree',
    });
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(
        createHttpStream(rawJson, {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    mockGetItems.mock.mockImplementation(() =>
      Promise.resolve([
        { path: filePath, gitObjectType: 'blob', isFolder: false },
      ]),
    );

    const result = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      filePath,
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 1);
    assert.deepStrictEqual(result, {
      content: rawJson,
      isDirectory: false,
    });
  });

  void it('propagates non-404 HTTP errors (401, 403, 500) with upstream JSON error bodies without calling getItems', async () => {
    const cases = [
      {
        statusCode: 401,
        statusMessage: 'Unauthorized',
        upstreamMessage: 'TF400813: The user is not authorized.',
        expectedError: AzureDevOpsAuthenticationError,
        expectedName: 'AzureDevOpsAuthenticationError',
      },
      {
        statusCode: 403,
        statusMessage: 'Forbidden',
        upstreamMessage: 'TF401019: Permission denied on repository.',
        expectedError: AzureDevOpsPermissionError,
        expectedName: 'AzureDevOpsPermissionError',
      },
      {
        statusCode: 500,
        statusMessage: 'Internal Server Error',
        upstreamMessage: 'VS403463: Internal server failure.',
        expectedError: AzureDevOpsError,
        expectedName: 'AzureDevOpsError',
      },
    ];

    for (const testCase of cases) {
      mockGetItemContent.mock.resetCalls();
      mockGetItems.mock.resetCalls();

      const responseStream = createHttpStream(
        JSON.stringify({ message: testCase.upstreamMessage }),
        {
          statusCode: testCase.statusCode,
          statusMessage: testCase.statusMessage,
          headers: { 'content-type': 'application/json' },
        },
      );
      mockGetItemContent.mock.mockImplementation(() =>
        Promise.resolve(responseStream),
      );

      const rejectedError = await getFileContent(
        mockConnection,
        mockProjectId,
        mockRepositoryId,
        '/path/to/file.txt',
      ).catch((error: unknown) => error);

      assert.throws(() => {
        throw rejectedError;
      }, testCase.expectedError);
      assert.ok(rejectedError instanceof Error);
      assert.strictEqual(rejectedError.name, testCase.expectedName);
      assert.ok(rejectedError.message.includes(testCase.upstreamMessage));
      if (testCase.statusCode === 500) {
        assert.ok(!(rejectedError instanceof AzureDevOpsResourceNotFoundError));
      }

      assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
      assert.strictEqual(mockGetItems.mock.callCount(), 0);
      assert.strictEqual(responseStream.readableEnded, true);
    }
  });

  void it('destroys oversized HTTP error streams instead of buffering unbounded payloads', async () => {
    const oversizedBody = 'x'.repeat(70 * 1024);
    const responseStream = createHttpStream(oversizedBody, {
      statusCode: 500,
      statusMessage: 'Internal Server Error',
      headers: { 'content-type': 'text/plain' },
    });
    const destroySpy = mock.method(responseStream, 'destroy');
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(responseStream),
    );

    const rejectedError = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/path/to/file.txt',
    ).catch((error: unknown) => error);

    assert.ok(rejectedError instanceof AzureDevOpsError);
    assert.ok(rejectedError.message.includes('HTTP 500 Internal Server Error'));
    assert.ok(destroySpy.mock.callCount() >= 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
  });

  void it('handles binary and empty file streams in a single getItemContent call', async () => {
    const binaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(
        createHttpStream(binaryBytes, {
          statusCode: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
      ),
    );

    const binaryResult = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/assets/logo.png',
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
    assert.deepStrictEqual(binaryResult, {
      content: binaryBytes.toString('utf8'),
      isDirectory: false,
    });

    mockGetItemContent.mock.resetCalls();
    mockGetItems.mock.resetCalls();
    mockGetItemContent.mock.mockImplementation(() =>
      Promise.resolve(
        createHttpStream('', {
          statusCode: 200,
          headers: { 'content-type': 'application/octet-stream' },
        }),
      ),
    );

    const emptyResult = await getFileContent(
      mockConnection,
      mockProjectId,
      mockRepositoryId,
      '/empty.txt',
    );

    assert.strictEqual(mockGetItemContent.mock.callCount(), 1);
    assert.strictEqual(mockGetItems.mock.callCount(), 0);
    assert.deepStrictEqual(emptyResult, {
      content: '',
      isDirectory: false,
    });
  });
});
