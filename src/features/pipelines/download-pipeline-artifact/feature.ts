import type { WebApi } from 'azure-devops-node-api';
import type { BuildArtifact } from 'azure-devops-node-api/interfaces/BuildInterfaces.js';
import { GetArtifactExpandOptions } from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import {
  AzureDevOpsAuthenticationError,
  AzureDevOpsResourceNotFoundError,
} from '../../../shared/errors/index.ts';
import { createHttpClient } from '../../../shared/http/http-client.ts';
import { throwIfAborted } from '../../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../../shared/session/azure-devops-session.ts';
import { probeFirstWithConcurrency } from '../../../shared/utils/concurrency.ts';
import { streamToBuffer } from '../../../shared/utils/stream.ts';
import { readZipArchive } from '../../../shared/utils/zip-reader.ts';
import { readZipEntryTextAsync } from '../../../shared/utils/zip-reader-async.ts';
import {
  buildContainerPathCandidates,
  extractContainerInfo,
  normalizeArtifactPath,
  selectZipEntry,
} from '../artifact-mapping.ts';
import { MAX_ARTIFACT_ZIP_BYTES } from '../artifacts.ts';
import { mapPipelineError } from '../errors.ts';
import {
  isSameOrigin,
  resolvePipelineId,
  resolvePipelineProjectId,
} from '../helpers.ts';
import type {
  DownloadPipelineArtifactOptions,
  PipelineArtifactContent,
} from '../types.ts';

export { buildContainerPathCandidates, normalizeArtifactPath, selectZipEntry };

const CONTAINER_PROBE_CONCURRENCY = 3;

function isDestroyableStream(value: unknown): value is { destroy: () => void } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'destroy' in value &&
    typeof value.destroy === 'function'
  );
}

function discardReadableStream(stream: NodeJS.ReadableStream): void {
  if (isDestroyableStream(stream)) {
    stream.destroy();
    return;
  }
  if (typeof stream.resume === 'function') {
    stream.resume();
  }
}

async function getContainerItemStream(
  connection: WebApi,
  containerId: number,
  projectId: string,
  candidatePaths: string[],
  signal?: AbortSignal,
): Promise<{ stream: NodeJS.ReadableStream; path: string } | null> {
  throwIfAborted(signal);
  if (typeof connection.getFileContainerApi !== 'function') {
    return null;
  }

  const fileContainerApi = await connection.getFileContainerApi();
  throwIfAborted(signal);
  if (!fileContainerApi || typeof fileContainerApi.getItem !== 'function') {
    return null;
  }

  const scopeCandidates = [projectId, undefined].filter(
    (scope, index, array) => array.indexOf(scope) === index,
  );

  const probeTargets: Array<{ scope: string | undefined; path: string }> = [];
  for (const candidatePath of candidatePaths) {
    for (const scope of scopeCandidates) {
      probeTargets.push({ scope, path: candidatePath });
    }
  }

  const resolved = await probeFirstWithConcurrency(
    probeTargets,
    async ({ scope, path }) => {
      throwIfAborted(signal);
      try {
        const response = await fileContainerApi.getItem(
          containerId,
          scope,
          path,
        );

        if (response.statusCode === 404) {
          if (response.result) {
            discardReadableStream(response.result);
          }
          return null;
        }

        if (response.result) {
          return { stream: response.result, path };
        }
        return null;
      } catch (error) {
        if (signal?.aborted) {
          throwIfAborted(signal);
        }
        const message = error instanceof Error ? error.message : String(error);
        if (/\b403\b|forbidden|access/i.test(message)) {
          throw new AzureDevOpsAuthenticationError(
            `Failed to access container ${containerId}: ${message}`,
          );
        }
        // Ignore other errors and try the next variation; the container API
        // returns 400 for invalid paths, which we treat as a miss.
        return null;
      }
    },
    {
      concurrency: CONTAINER_PROBE_CONCURRENCY,
      onDiscard: ({ stream }) => discardReadableStream(stream),
    },
  );
  if (signal?.aborted) {
    if (resolved) {
      discardReadableStream(resolved.stream);
    }
    throwIfAborted(signal);
  }
  return resolved;
}

async function downloadFromContainer(
  connection: WebApi,
  projectId: string,
  artifactName: string,
  artifact: BuildArtifact,
  relativePath: string,
  signal?: AbortSignal,
): Promise<PipelineArtifactContent | null> {
  const { containerId, rootPath } = extractContainerInfo(artifact.resource);
  if (typeof containerId !== 'number') {
    return null;
  }
  const pathCandidates = buildContainerPathCandidates(
    artifactName,
    rootPath,
    relativePath,
  );

  const resolved = await getContainerItemStream(
    connection,
    containerId,
    projectId,
    pathCandidates,
    signal,
  );

  if (!resolved) {
    throw new AzureDevOpsResourceNotFoundError(
      `File ${relativePath} not found in artifact ${artifactName}.`,
    );
  }

  if (signal?.aborted) {
    discardReadableStream(resolved.stream);
    throwIfAborted(signal);
  }
  const buffer = await streamToBuffer(resolved.stream, MAX_ARTIFACT_ZIP_BYTES);
  throwIfAborted(signal);
  return {
    artifact: artifactName,
    path: resolved.path,
    content: buffer.toString('utf8'),
  };
}

async function downloadFromPipelineArtifact(
  connection: WebApi,
  projectId: string,
  runId: number,
  artifactName: string,
  artifact: BuildArtifact,
  relativePath: string,
  pipelineId?: number,
  ctx?: ToolContext,
): Promise<PipelineArtifactContent> {
  throwIfAborted(ctx?.signal);
  const resolvedPipelineId = await resolvePipelineId(
    connection,
    projectId,
    runId,
    pipelineId,
  );
  throwIfAborted(ctx?.signal);

  if (typeof resolvedPipelineId !== 'number') {
    throw new AzureDevOpsResourceNotFoundError(
      `Unable to resolve pipeline identifier for artifact ${artifactName}.`,
    );
  }

  const pipelinesApi = await connection.getPipelinesApi();
  throwIfAborted(ctx?.signal);
  const artifactDetails = await pipelinesApi.getArtifact(
    projectId,
    resolvedPipelineId,
    runId,
    artifactName,
    GetArtifactExpandOptions.SignedContent,
  );
  throwIfAborted(ctx?.signal);

  const signedContentUrl = artifactDetails?.signedContent?.url;
  const downloadUrl =
    signedContentUrl || artifact.resource?.downloadUrl || artifactDetails?.url;

  if (!downloadUrl) {
    throw new AzureDevOpsResourceNotFoundError(
      `Artifact ${artifactName} does not expose downloadable content.`,
    );
  }

  const httpClient = ctx?.http ?? createHttpClient();
  const headers: Record<string, string> = {};
  if (
    ctx &&
    !signedContentUrl &&
    isSameOrigin(downloadUrl, connection.serverUrl)
  ) {
    headers['Authorization'] = await ctx.getAuthHeader();
    throwIfAborted(ctx?.signal);
  }

  const response = await httpClient.get<ArrayBuffer>(downloadUrl, {
    headers,
    responseType: 'arraybuffer',
    maxResponseBytes: MAX_ARTIFACT_ZIP_BYTES,
    ...(ctx?.signal !== undefined ? { signal: ctx.signal } : {}),
  });
  throwIfAborted(ctx?.signal);

  const zip = readZipArchive(response.data);
  const file = selectZipEntry(
    zip,
    relativePath,
    artifactName,
    extractContainerInfo(artifact.resource).rootPath,
  );

  if (!file) {
    throw new AzureDevOpsResourceNotFoundError(
      `File ${relativePath} not found in artifact ${artifactName}.`,
    );
  }

  const content = await readZipEntryTextAsync(
    response.data,
    file,
    MAX_ARTIFACT_ZIP_BYTES,
  );
  return {
    artifact: artifactName,
    path: file.name,
    content,
  };
}

export async function downloadPipelineArtifact(
  connection: WebApi,
  options: DownloadPipelineArtifactOptions,
  ctx?: ToolContext,
): Promise<PipelineArtifactContent> {
  try {
    throwIfAborted(ctx?.signal);
    const projectId = ctx
      ? ctx.resolveProjectId(options.projectId)
      : resolvePipelineProjectId(options.projectId);
    const runId = options.runId;
    const { artifactName, relativePath } = normalizeArtifactPath(
      options.artifactPath,
    );

    const buildApi = await connection.getBuildApi();
    throwIfAborted(ctx?.signal);

    let artifacts: BuildArtifact[];
    try {
      artifacts = await buildApi.getArtifacts(projectId, runId);
    } catch (error) {
      if (ctx?.signal?.aborted) {
        throwIfAborted(ctx.signal);
      }
      throw new AzureDevOpsResourceNotFoundError(
        `Pipeline run ${runId} not found in project ${projectId}: ${String(error)}`,
      );
    }
    throwIfAborted(ctx?.signal);

    const artifact = artifacts.find((item) => item.name === artifactName);
    if (!artifact) {
      throw new AzureDevOpsResourceNotFoundError(
        `Artifact ${artifactName} not found for run ${runId} in project ${projectId}.`,
      );
    }

    const containerResult = await downloadFromContainer(
      connection,
      projectId,
      artifactName,
      artifact,
      relativePath,
      ctx?.signal,
    );

    if (containerResult) {
      return containerResult;
    }

    return await downloadFromPipelineArtifact(
      connection,
      projectId,
      runId,
      artifactName,
      artifact,
      relativePath,
      options.pipelineId,
      ctx,
    );
  } catch (error) {
    mapPipelineError(error, {
      httpErrorContext: 'downloading pipeline artifact',
      notFoundPrefix: 'Pipeline artifact or project not found',
      fallbackPrefix: 'Failed to download pipeline artifact',
    });
  }
}
