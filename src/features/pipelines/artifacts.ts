import type { WebApi } from 'azure-devops-node-api';
import { GetArtifactExpandOptions } from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import { createHttpClient } from '../../shared/http/http-client.ts';
import type { HttpClient } from '../../shared/http/http-client.ts';
import { throwIfAborted } from '../../shared/session/azure-devops-session.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import {
  mapWithConcurrency,
  probeFirstWithConcurrency,
} from '../../shared/utils/concurrency.ts';
import { readZipArchive } from '../../shared/utils/zip-reader.ts';
import {
  MAX_ITEMS_PER_ARTIFACT,
  extractContainerInfo,
  makeRelativePath,
  mapBuildArtifact,
  mapContainerItems,
  mapZipArtifactEntries,
  mergeArtifactItemResults,
} from './artifact-mapping.ts';
import type {
  ArtifactContainerInfo,
  ArtifactItemsBatch,
} from './artifact-mapping.ts';
import { isSameOrigin } from './helpers.ts';
import type { PipelineArtifactItem, PipelineRunArtifact } from './types.ts';

export {
  MAX_ITEMS_PER_ARTIFACT,
  extractContainerInfo,
  makeRelativePath,
  mapBuildArtifact,
  mapContainerItems,
  mapZipArtifactEntries,
  mergeArtifactItemResults,
};
export type { ArtifactContainerInfo };

export const MAX_ARTIFACT_ZIP_BYTES = 25 * 1024 * 1024; // 25 MiB cap to prevent OOM on large artifacts
const ARTIFACT_ENRICH_CONCURRENCY = 4;
const CONTAINER_LIST_PROBE_CONCURRENCY = 3;

async function listContainerItems(
  connection: WebApi,
  projectId: string,
  artifact: PipelineRunArtifact,
  signal?: AbortSignal,
): Promise<{ items?: PipelineArtifactItem[]; truncated?: boolean }> {
  throwIfAborted(signal);
  if (typeof artifact.containerId !== 'number') {
    return {};
  }

  const fileContainerApi =
    typeof connection.getFileContainerApi === 'function'
      ? await connection.getFileContainerApi()
      : null;
  throwIfAborted(signal);

  if (!fileContainerApi || typeof fileContainerApi.getItems !== 'function') {
    return {};
  }

  const containerId = artifact.containerId;
  const scopeCandidates = [projectId, undefined].filter(
    (scope, index, array) => array.indexOf(scope) === index,
  );

  const itemPathCandidateSet = new Set<string | undefined>();
  for (const candidate of [artifact.rootPath, artifact.name]) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      itemPathCandidateSet.add(candidate);
    }
  }
  itemPathCandidateSet.add(undefined);
  const itemPathCandidates = [...itemPathCandidateSet];

  const probeTargets: Array<{
    scope: string | undefined;
    itemPath: string | undefined;
  }> = [];
  for (const scope of scopeCandidates) {
    for (const itemPath of itemPathCandidates) {
      probeTargets.push({ scope, itemPath });
    }
  }

  const matched = await probeFirstWithConcurrency(
    probeTargets,
    async ({ scope, itemPath }) => {
      throwIfAborted(signal);
      try {
        const items = await fileContainerApi.getItems(
          containerId,
          scope,
          itemPath,
        );

        if (!Array.isArray(items) || items.length === 0) {
          return null;
        }

        const { items: mapped, truncated } = mapContainerItems(items, artifact);
        if (mapped.length === 0) {
          return null;
        }

        return {
          items: mapped,
          truncated,
        };
      } catch {
        if (signal?.aborted) {
          throwIfAborted(signal);
        }
        // Swallow and try next combination.
        return null;
      }
    },
    { concurrency: CONTAINER_LIST_PROBE_CONCURRENCY },
  );
  throwIfAborted(signal);

  return matched ?? {};
}

async function listPipelineArtifactItems(
  artifact: PipelineRunArtifact,
  httpClient: HttpClient,
  serverUrl?: string,
  ctx?: ToolContext,
): Promise<{ items?: PipelineArtifactItem[]; truncated?: boolean }> {
  throwIfAborted(ctx?.signal);
  const downloadUrl =
    artifact.signedContentUrl || artifact.downloadUrl || artifact.resourceUrl;

  if (!downloadUrl) {
    return {};
  }

  try {
    const headers: Record<string, string> = {};
    if (
      ctx &&
      !artifact.signedContentUrl &&
      isSameOrigin(downloadUrl, serverUrl)
    ) {
      headers['Authorization'] = await ctx.getAuthHeader();
      throwIfAborted(ctx.signal);
    }

    const response = await httpClient.get<ArrayBuffer>(downloadUrl, {
      headers,
      responseType: 'arraybuffer',
      maxResponseBytes: MAX_ARTIFACT_ZIP_BYTES,
      ...(ctx?.signal !== undefined ? { signal: ctx.signal } : {}),
    });
    throwIfAborted(ctx?.signal);

    const zip = readZipArchive(response.data);
    return mapZipArtifactEntries(zip.entries, artifact);
  } catch {
    if (ctx?.signal?.aborted) {
      throwIfAborted(ctx.signal);
    }
    return {};
  }
}

export interface FetchRunArtifactsOptions {
  includeItems?: boolean;
}

export async function fetchRunArtifacts(
  connection: WebApi,
  projectId: string,
  runId: number,
  pipelineId?: number,
  ctx?: ToolContext,
  options?: FetchRunArtifactsOptions,
): Promise<PipelineRunArtifact[]> {
  try {
    throwIfAborted(ctx?.signal);
    const buildApi = await connection.getBuildApi();
    throwIfAborted(ctx?.signal);
    if (!buildApi || typeof buildApi.getArtifacts !== 'function') {
      return [];
    }

    const artifacts = await buildApi.getArtifacts(projectId, runId);
    throwIfAborted(ctx?.signal);
    if (!artifacts || artifacts.length === 0) {
      return [];
    }

    const summaries = artifacts.map(mapBuildArtifact);
    const includeItems = options?.includeItems ?? true;

    if (!includeItems) {
      return summaries;
    }

    const httpClient = ctx?.http ?? createHttpClient();

    if (typeof pipelineId === 'number') {
      const pipelineArtifactSummaries = summaries.filter((summary) =>
        summary.type?.toLowerCase().includes('pipelineartifact'),
      );
      if (pipelineArtifactSummaries.length > 0) {
        const pipelinesApi = await connection.getPipelinesApi();
        throwIfAborted(ctx?.signal);
        await mapWithConcurrency(
          pipelineArtifactSummaries,
          ARTIFACT_ENRICH_CONCURRENCY,
          async (summary) => {
            throwIfAborted(ctx?.signal);
            try {
              const artifactDetails = await pipelinesApi.getArtifact(
                projectId,
                pipelineId,
                runId,
                summary.name,
                GetArtifactExpandOptions.SignedContent,
              );

              const signedContentUrl = artifactDetails?.signedContent?.url;
              if (signedContentUrl) {
                summary.signedContentUrl = signedContentUrl;
              }
            } catch {
              if (ctx?.signal?.aborted) {
                throwIfAborted(ctx.signal);
              }
              // Ignore failures fetching signed content; best-effort enrichment.
            }
          },
        );
        throwIfAborted(ctx?.signal);
      }
    }

    const enriched = await mapWithConcurrency(
      summaries,
      ARTIFACT_ENRICH_CONCURRENCY,
      async (artifact) => {
        throwIfAborted(ctx?.signal);
        const collectors: Array<
          Promise<{ items?: PipelineArtifactItem[]; truncated?: boolean }>
        > = [];

        const artifactType = artifact.type?.toLowerCase();

        if (
          artifactType === 'container' ||
          typeof artifact.containerId === 'number'
        ) {
          collectors.push(
            listContainerItems(connection, projectId, artifact, ctx?.signal),
          );
        }

        if (artifactType?.includes('pipelineartifact')) {
          collectors.push(
            listPipelineArtifactItems(
              artifact,
              httpClient,
              connection.serverUrl,
              ctx,
            ),
          );
        }

        if (collectors.length === 0) {
          return artifact;
        }

        const batches: ArtifactItemsBatch[] = [];
        for (const collector of collectors) {
          try {
            batches.push(await collector);
          } catch {
            if (ctx?.signal?.aborted) {
              throwIfAborted(ctx.signal);
            }
            // Continue to next collector
          }
        }
        throwIfAborted(ctx?.signal);

        return mergeArtifactItemResults(artifact, batches);
      },
    );
    throwIfAborted(ctx?.signal);

    return enriched;
  } catch {
    if (ctx?.signal?.aborted) {
      throwIfAborted(ctx.signal);
    }
    return [];
  }
}
