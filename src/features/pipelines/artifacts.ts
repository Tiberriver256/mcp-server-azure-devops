import type { WebApi } from 'azure-devops-node-api';
import { GetArtifactExpandOptions } from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import { createHttpClient } from '../../shared/http/http-client.ts';
import type { HttpClient } from '../../shared/http/http-client.ts';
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
): Promise<{ items?: PipelineArtifactItem[]; truncated?: boolean }> {
  if (typeof artifact.containerId !== 'number') {
    return {};
  }

  const fileContainerApi =
    typeof connection.getFileContainerApi === 'function'
      ? await connection.getFileContainerApi()
      : null;

  if (!fileContainerApi || typeof fileContainerApi.getItems !== 'function') {
    return {};
  }

  const containerId = artifact.containerId;
  const scopeCandidates = [projectId, undefined].filter(
    (scope, index, array) => array.indexOf(scope) === index,
  );

  const itemPathCandidates: Array<string | undefined> = [];
  for (const candidate of [artifact.rootPath, artifact.name]) {
    if (
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      !itemPathCandidates.includes(candidate)
    ) {
      itemPathCandidates.push(candidate);
    }
  }
  itemPathCandidates.push(undefined);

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
        // Swallow and try next combination.
        return null;
      }
    },
    { concurrency: CONTAINER_LIST_PROBE_CONCURRENCY },
  );

  return matched ?? {};
}

async function listPipelineArtifactItems(
  artifact: PipelineRunArtifact,
  httpClient: HttpClient,
  serverUrl?: string,
  ctx?: ToolContext,
): Promise<{ items?: PipelineArtifactItem[]; truncated?: boolean }> {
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
      headers.Authorization = await ctx.getAuthHeader();
    }

    const response = await httpClient.get<ArrayBuffer>(downloadUrl, {
      headers,
      responseType: 'arraybuffer',
      maxResponseBytes: MAX_ARTIFACT_ZIP_BYTES,
    });

    const zip = readZipArchive(response.data);
    return mapZipArtifactEntries(zip.entries, artifact);
  } catch {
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
    const buildApi = await connection.getBuildApi();
    if (!buildApi || typeof buildApi.getArtifacts !== 'function') {
      return [];
    }

    const artifacts = await buildApi.getArtifacts(projectId, runId);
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
        await mapWithConcurrency(
          pipelineArtifactSummaries,
          ARTIFACT_ENRICH_CONCURRENCY,
          async (summary) => {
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
              // Ignore failures fetching signed content; best-effort enrichment.
            }
          },
        );
      }
    }

    const enriched = await mapWithConcurrency(
      summaries,
      ARTIFACT_ENRICH_CONCURRENCY,
      async (artifact) => {
        const collectors: Array<
          Promise<{ items?: PipelineArtifactItem[]; truncated?: boolean }>
        > = [];

        const artifactType = artifact.type?.toLowerCase();

        if (
          artifactType === 'container' ||
          typeof artifact.containerId === 'number'
        ) {
          collectors.push(listContainerItems(connection, projectId, artifact));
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
            // Continue to next collector
          }
        }

        return mergeArtifactItemResults(artifact, batches);
      },
    );

    return enriched;
  } catch {
    return [];
  }
}
