import type { WebApi } from 'azure-devops-node-api';
import { GetArtifactExpandOptions } from 'azure-devops-node-api/interfaces/PipelinesInterfaces.js';
import { createHttpClient } from '../../shared/http/http-client.ts';
import type { HttpClient } from '../../shared/http/http-client.ts';
import type { ToolContext } from '../../shared/session/azure-devops-session.ts';
import { mapWithConcurrency } from '../../shared/utils/concurrency.ts';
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

  const scopeCandidates = [projectId, undefined].filter(
    (scope, index, array) => array.indexOf(scope) === index,
  );

  const itemPathCandidates = [
    artifact.rootPath,
    artifact.name,
    undefined,
  ].filter((value, index, arr) => arr.indexOf(value) === index);

  for (const scope of scopeCandidates) {
    for (const itemPath of itemPathCandidates) {
      try {
        const items = await fileContainerApi.getItems(
          artifact.containerId,
          scope,
          typeof itemPath === 'string' && itemPath.length > 0
            ? itemPath
            : undefined,
        );

        if (!Array.isArray(items) || items.length === 0) {
          continue;
        }

        const { items: mapped, truncated } = mapContainerItems(items, artifact);
        if (mapped.length === 0) {
          continue;
        }

        return {
          items: mapped,
          truncated,
        };
      } catch {
        // Swallow and try next combination.
      }
    }
  }

  return {};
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

export async function fetchRunArtifacts(
  connection: WebApi,
  projectId: string,
  runId: number,
  pipelineId?: number,
  ctx?: ToolContext,
  includeArtifactFiles = false,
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
    if (!includeArtifactFiles) {
      return summaries;
    }

    const httpClient = ctx?.http ?? createHttpClient();

    if (typeof pipelineId === 'number') {
      const pipelineArtifactSummaries = summaries.filter((summary) => {
        const artifactType = summary.type?.toLowerCase();
        return (
          artifactType !== 'container' &&
          typeof summary.containerId !== 'number' &&
          Boolean(artifactType?.includes('pipelineartifact'))
        );
      });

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
